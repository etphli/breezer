import { WorkspaceStore, addEntry, defaultStore, entriesOf, STORE_KEY, MEMBERS_KEY } from './workspace-store.js';
import { canOpenProfileChooser, canSwitchProfile, openProfileChooser, switchProfile } from './profile-chooser.js';
import { cleanLink } from './link-actions.js';
import { emailDomain, matching, pathCompletion, siteQuery, tabIndex, validSite, webUrl } from './command-bar-model.js';

const PREF = 'commandBar.v1', SITES = 'commandSites.v1';
const cleanSites = value => Array.isArray(value) ? value.filter(site => site && validSite(site)).slice(0, 24) : [];

export function installCommandBar({ api, root, input, listen, subscribe, say, refresh, active }) {
  const get = id => root.getElementById(id);
  const dialog = get('command-settings');
  if (!dialog?.showModal || !api.storage?.local || !api.tabs?.query || api.extension?.inIncognitoContext) return null;
  const local = api.storage.local, sync = api.storage.sync || local;
  const workspace = new WorkspaceStore({ storage: api.storage });
  const bridge = api.breezerPrivate;
  const enabled = get('command-enabled'), pins = get('command-pins'), first = get('command-first');
  const remote = get('command-remote'), form = get('command-site'), error = get('command-error');
  const keyword = get('command-keyword'), template = get('command-template');
  const controls = [enabled, pins, first, remote];
  let sites = [], tabs = [], folders = [], saved = [], current, folder, index, pending, timer;
  let disposed = false, ready = false, remoteAllowed = false;

  let pluginKey, pluginQuery;
  function cancel() {
    pluginQuery = undefined;
    clearTimeout(timer);
    pending?.abort();
    pending = null;
  }

  const redraw = (restore = true) => {
    if (!disposed && active() && root.activeElement === input) refresh(restore);
  };
  // One index per visible session. A fixed window batches notifications without
  // waiting for a quiet period, and an in-flight read gets at most one follow-up.
  function resetIndex() {
    clearTimeout(index?.timer);
    index = null;
    if (!disposed && root.documentElement.dataset.commands === 'on' && !root.hidden) {
      index = { tabsDirty: true, storeDirty: true };
      void load(index);
    }
  }

  function schedule() {
    if (!index || index.loading || index.timer != null) return;
    const session = index;
    session.timer = setTimeout(() => load(session), 32);
  }

  function tabsChanged() {
    if (!index) return;
    index.tabsDirty = true;
    schedule();
  }

  async function load(session) {
    session.timer = null;
    if (session !== index || root.hidden) return;
    session.loading = true;
    const { tabsDirty, storeDirty } = session;
    let retryTabs = false, retryStore = false;
    session.tabsDirty = session.storeDirty = false;
    try {
      const [snapshot, state] = await Promise.all([
        tabsDirty ? Promise.all([api.tabs.query({}), api.tabs.getCurrent?.()]) : session.snapshot,
        storeDirty ? workspace.read().catch(() => null) : session.state,
      ]);
      if (session !== index || root.hidden) return;
      session.snapshot = snapshot;
      // Keep the last good workspace on transient failures, retry on the next event.
      session.state = state ?? session.state;
      retryStore = !state;
      if (session.tabsDirty || session.storeDirty) return;
      const [all, here] = snapshot;
      const workspaceState = session.state ?? { store: defaultStore(), members: { tabs: {} } };
      current = here;
      tabs = tabIndex(all, here?.id, workspaceState);
      const { store } = workspaceState;
      saved = [...store.favorites, ...store.spaces.flatMap(entriesOf)];
      folders = store.spaces.flatMap(space => space.pinned.filter(node => node.kind === 'folder')
        .map(node => ({ ...node, spaceId: space.id, space: space.name })));
      folder = folders.find(item => item.id === folder?.id);
      if (!input.value) redraw();
    } catch {
      if (session !== index) return;
      retryTabs = true;
      retryStore = storeDirty;
      if (!session.tabsDirty && !session.storeDirty) say('Couldn’t load open tabs.', 'error');
    } finally {
      session.loading = false;
      const queued = session.tabsDirty || session.storeDirty;
      session.tabsDirty ||= retryTabs;
      session.storeDirty ||= retryStore;
      if (session === index && queued) schedule();
    }
  }

  // Defer both module loading and storage access until a search can show links.
  // The array identifies this read, even if consent changes during the await.
  async function loadLinks(session, links) {
    try {
      const plugins = await import('./sidebar-plugins.js');
      if (session !== index || session.links !== links) return;
      pluginKey = plugins.pluginKey;
      const actions = await plugins.getPluginActions({
        staleMessage: 'Plugin changed or disabled. Search again.',
        api, createTab: tab => api.tabs.create(tab), showToast: message => say(message, 'error'),
      });
      if (session !== index || session.links !== links) return;
      for (const action of actions) {
        const description = `Plugin · ${action.pluginName} · ${new URL(action.url).host}`;
        links.push({ ...action, contents: action.title, description, aliases: description + ' ' + action.pluginId });
      }
      if (pluginQuery !== undefined && matching(links, pluginQuery).length) redraw();
    } catch { /* Optional plugin links must not block built-in commands. */ }
  }

  function apply(value) {
    const wasEnabled = root.documentElement.dataset.commands === 'on';
    enabled.checked = value?.enabled === true;
    pins.checked = value?.pins !== false;
    first.checked = value?.first === true;
    remoteAllowed = remote.checked = value?.remote === true;
    if (enabled.checked) root.documentElement.dataset.commands = 'on';
    else {
      delete root.documentElement.dataset.commands;
      delete input.dataset.keyword;
      tabs = []; folders = []; saved = []; folder = null; current = undefined;
      cancel();
    }
    if (enabled.checked !== wasEnabled) resetIndex();
    if (enabled.checked || wasEnabled) refresh();
  }

  async function saveSites(next) {
    if (new TextEncoder().encode(JSON.stringify(next)).length > 8000 || next.length > 24) {
      error.textContent = 'Remove a keyword or shorten a URL to make room.';
      return false;
    }
    try {
      await sync.set({ [SITES]: next });
      showSites(next);
      error.textContent = '';
      return true;
    } catch { error.textContent = 'Couldn’t save keywords. Try again.'; return false; }
  }
  function showSites(value) {
    sites = cleanSites(value);
    get('command-sites').replaceChildren(...sites.map(site => {
      const row = root.createElement('li'), remove = root.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + site.keyword);
      remove.addEventListener('click', async () => {
        if (await saveSites(sites.filter(item => item.keyword !== site.keyword))) keyword.focus();
      });
      row.append(site.keyword + ' · ' + new URL(site.template).host + (site.wikipedia ? ' · Wikipedia' : ''), remove);
      return row;
    }));
  }
  listen(form, 'submit', async event => {
    event.preventDefault();
    const site = { keyword: keyword.value.trim().toLowerCase(), template: template.value.trim() };
    if (get('command-wiki').checked) {
      if (!site.template.includes('{q}')) { error.textContent = 'Wikipedia suggestions need a search address containing {q}.'; return; }
      site.wikipedia = true;
    }
    if (!validSite(site)) { error.textContent = 'Use a short keyword and an HTTPS URL. Put {q} after the site name.'; return; }
    if (await saveSites([...sites.filter(item => item.keyword !== site.keyword), site])) form.reset();
  });
  listen(get('command-options'), 'click', () => dialog.showModal());
  listen(get('command-done'), 'click', () => dialog.close());
  listen(dialog, 'close', () => input.focus());
  for (const control of controls) listen(control, 'change', async () => {
    const value = { enabled: enabled.checked, pins: pins.checked, first: first.checked, remote: remote.checked };
    try { await local.set({ [PREF]: value }); if (!api.storage.onChanged) apply(value); }
    catch { control.checked = !control.checked; error.textContent = 'Couldn’t save this setting.'; }
  });
  let startupPreferenceChange, startupSitesChange;
  subscribe(api.storage.onChanged, (changes, area) => {
    if (disposed) return;
    if (area === 'local' && changes[PREF]) {
      if (ready) apply(changes[PREF].newValue);
      else startupPreferenceChange = changes[PREF];
    }
    if (index && area === 'local' && pluginKey && changes[pluginKey]) {
      index.links = undefined;
      if (pluginQuery !== undefined) redraw();
    }
    if (index && area === 'local' && (changes[STORE_KEY] || changes[MEMBERS_KEY])) {
      index.storeDirty = true;
      schedule();
    }
    if (area === (api.storage.sync ? 'sync' : 'local') && changes[SITES]) {
      if (!ready) {
        startupSitesChange = changes[SITES];
        return;
      }
      showSites(changes[SITES].newValue);
      redraw();
    }
  });
  for (const event of [api.tabs.onCreated, api.tabs.onRemoved, api.tabs.onActivated]) subscribe(event, tabsChanged);
  subscribe(api.tabs.onUpdated, (_, change) => {
    if ('url' in change || 'title' in change || 'pinned' in change || 'splitViewId' in change) tabsChanged();
  });
  let resumeLinks = false;
  listen(root, 'visibilitychange', () => {
    if (root.hidden) {
      resumeLinks = pluginQuery !== undefined;
      cancel();
    }
    resetIndex();
    if (index && resumeLinks) redraw();
  });
  listen(input, 'focus', () => { if (enabled.checked) redraw(); });

  const preferences = local.get(sync === local ? [PREF, SITES] : [PREF]);
  const keywords = sync === local ? preferences : sync.get([SITES]).catch(() => ({}));
  void Promise.all([preferences, keywords]).then(([prefs, savedSites]) => {
    if (disposed) return;
    showSites(startupSitesChange ? startupSitesChange.newValue : savedSites[SITES]);
    ready = true;
    get('command-options').hidden = false;
    apply(startupPreferenceChange ? startupPreferenceChange.newValue : prefs[PREF]);
    startupPreferenceChange = startupSitesChange = undefined;
  }).catch(() => {});

  function suggestions(query) {
    const controller = pending = new AbortController();
    return new Promise(resolve => {
      controller.signal.addEventListener('abort', () => resolve([]), { once: true });
      timer = setTimeout(async () => {
        try {
          const endpoint = 'https://en.wikipedia.org/w/api.php?action=opensearch&limit=4&format=json&search=';
          const response = await fetch(endpoint + encodeURIComponent(query), {
            credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
          });
          const data = response.ok && await response.json();
          resolve(Array.isArray(data?.[1]) ? data[1].filter(title => typeof title === 'string' && title.length <= 200).slice(0, 4) : []);
        } catch { resolve([]); }
      }, 250);
    });
  }

  const navigate = url => current ? api.tabs.update(current.id, { url }) : api.tabs.update({ url });
  async function switchTo(tab) {
    await api.tabs.update(tab.id, { active: true });
    if (tab.windowId !== current?.windowId) await api.windows.update(tab.windowId, { focused: true });
  }

  function results(text, preventInline) {
    const query = text.trim(), site = !folder && siteQuery(text.trimStart(), sites);
    if (site) input.dataset.keyword = site.keyword;
    else delete input.dataset.keyword;
    const row = (id, contents, description, run, url, symbol = '›', aliases = '') =>
      ({ id, contents, description, run, url, symbol, aliases, kind: 'command', fillIntoEdit: text });
    const link = (url, label, detail) => row(url, label, detail, () => navigate(url), url, '↗');
    const local = (rows, extra) => ({ extra, merge: (more = []) => ({ matches: [...rows, ...more], limit: 100 }) });
    if (site) {
      const custom = sites.find(item => item.keyword === site.keyword);
      const wikipedia = custom ? custom.wikipedia === true && custom.template.includes('{q}') : site.keyword === 'w';
      const approved = remoteAllowed && wikipedia && !root.hidden && current && !current.incognito
        && site.query.length >= 2 && site.query.length <= 200;
      const extra = approved ? suggestions(site.query).then(titles => titles.map(title => {
        const url = custom ? custom.template.replaceAll('{q}', encodeURIComponent(title.toWellFormed()))
          : 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.toWellFormed());
        return link(url, title, 'Wikipedia');
      })) : null;
      return local([link(site.url, site.query || site.keyword, new URL(site.url).host)], extra);
    }
    const entryRow = entry => link(entry.url, entry.customTitle || entry.title || entry.url, 'Saved');
    const tabRows = tabs.map(tab => row('tab-' + tab.id, tab.label, 'Switch to tab', () => switchTo(tab),
      webUrl(tab.url), '⇥', tab.title));
    if (folder) {
      const target = folder;
      const existing = new Set(target.children.map(entry => entry.url));
      const file = tabs.filter(tab => webUrl(tab.url) && !existing.has(tab.url)).map(tab => row('save-' + tab.id, 'Save ' + tab.label,
        target.name, async () => {
          await workspace.update(store => addEntry(store, target.spaceId, { title: tab.label, url: tab.url }, { folderId: target.id }));
          say('Saved in ' + target.name + '.');
        }, tab.url, '+'));
      return local(matching([...target.children.filter(entry => webUrl(entry.url)).map(entryRow), ...file], query));
    }

    const actions = [
      row('settings', 'Command bar settings', 'Keywords and results', () => dialog.showModal(), null, '⚙', 'preferences'),
      row('profile', 'Profile settings', 'Manage your profile', () => navigate('chrome://settings/manageProfile'), null, '›', 'account'),
      row('extensions', 'Manage extensions', 'Options', () => navigate('chrome://extensions/'), null, '›', 'extension settings'),
    ];
    if (canOpenProfileChooser(api)) actions.push(row('chooser', 'Switch profile', 'Open profile chooser',
      () => openProfileChooser(api), null, '›', 'switch accounts'));
    if (canSwitchProfile(api) && /profile/i.test(query)) {
      // Offer numeric slots only when requested. Profile identities remain
      // inside the native picker, including any locked or hidden accounts.
      const slot = /\bprofile\s+([1-9])$/i.exec(query);
      const addProfile = (target, label) => actions.push(row('profile-' + target, label,
        'Unlocked profiles in picker order', () => switchProfile(target, api), null, '›'));
      if (slot) addProfile(Number(slot[1]), 'Switch to profile ' + slot[1]);
      addProfile(-1, 'Previous profile');
      addProfile(0, 'Next profile');
    }
    if (bridge?.showExtensionsMenu) actions.push(row('popups', 'Open extensions menu', 'Choose a popup',
      () => bridge.showExtensionsMenu().catch(() => navigate('chrome://extensions/')), null, '›', 'extension popups'));
    if (api.sidePanel?.open && current) actions.push(row('panel', 'Open Breezer side panel', 'Ask Breezer', () => api.sidePanel.open({ windowId: current.windowId }), null, '›', 'assistant'));
    if (bridge?.setAppearance) for (const layout of ['sidebar', 'top']) actions.push(row(layout,
      layout === 'top' ? 'Use top tabs' : 'Use sidebar tabs', 'Tab layout', () => bridge.setAppearance({ layout }), null, '›', 'switch layout ' + (layout === 'top' ? 'horizontal' : 'vertical')));
    if (bridge?.toggleSplitView) for (const tab of tabs.filter(item => item.windowId === current?.windowId)) {
      actions.push(row('split-' + tab.id, (tab.splitViewId >= 0 ? 'Exit split view for ' : 'Split view with ') + tab.label,
        'Split view', () => bridge.toggleSplitView(tab.id), null, '◫'));
    }
    const folderRows = folders.map(item => row('folder-' + item.id, item.name, 'Folder in ' + item.space, () => {
      folder = item;
      input.value = '';
      redraw(false);
    }, null, '›', 'folder save file ' + item.space));
    if (!query) return local([
      ...tabRows.filter((_, i) => pins.checked || !tabs[i].pinned).slice(0, 5),
      ...folderRows.slice(0, 1), ...actions.slice(0, 2),
    ]);
    if (query.startsWith('@')) return local(matching(tabRows, query.slice(1)));

    const commandsOnly = query.startsWith('>');
    pluginQuery = commandsOnly ? query.slice(1) : query;
    if (index && api.tabs.create) {
      if (!index.links) {
        index.links = [];
        void loadLinks(index, index.links);
      }
      for (const item of index.links) {
        actions.push(row(item.id, item.contents, item.description, item.run, item.url, '↗', item.aliases));
      }
    }
    if (commandsOnly) return local(matching([...folderRows, ...actions], pluginQuery));

    const domain = emailDomain(query);
    const found = matching(tabRows, query);
    const others = matching([...folderRows, ...actions, ...saved.filter(entry => webUrl(entry.url)).map(entryRow)], query);
    const completion = !preventInline && pathCompletion(text, [...tabs, ...saved].map(item => item.url));
    const path = completion && link(completion.url, text + completion.suffix, 'Complete path');
    if (path) Object.assign(path, { inlineAutocompletion: completion.suffix, isDefault: true });
    const priority = domain ? link(domain, new URL(domain).host, 'Open domain') : path || (first.checked && found.shift());
    const keywordReady = /^[\w-]+$/.test(text) && !!siteQuery(text + ' ', sites);
    // Native opens use the original revision and index even when local rows
    // move a browser result down. Streaming updates reuse the same priority.
    return { native: true, preventInline: keywordReady, merge(native) {
      const browser = native.map((item, nativeIndex) => ({ ...item, nativeIndex }));
      const search = browser.shift() || { kind: 'search', contents: query, description: 'Search or open', fillIntoEdit: text };
      return { matches: [priority, search, ...found.slice(0, 3), ...others.slice(0, 4), ...browser].filter(Boolean), limit: 10 };
    } };
  }

  return {
    get enabled() { return ready && enabled.checked; },
    get folder() { return folder?.name; },
    results, cancel,
    key(event, selected) {
      if (!this.enabled || !active()) return false;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && input.selectionStart === input.selectionEnd
          && event.key.toLowerCase() === 'c' && webUrl(selected?.url)) {
        void navigator.clipboard.writeText(cleanLink(selected.url)).then(() => say('Link copied.'), () => say('Couldn’t copy the link.', 'error'));
        return true;
      }
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
      if (event.key === 'Escape' && (input.dataset.keyword || folder)) {
        folder = null;
        input.value = '';
        redraw(false);
        return true;
      }

      if (!folder && event.key === 'Tab' && /^(?:!?[\w-]+)$/.test(input.value) && siteQuery(input.value + ' ', sites)) {
        input.value += ' ';
        redraw(false);
        return true;
      }
      return false;
    },
    dispose() { disposed = true; resetIndex(); cancel(); },
  };
}
