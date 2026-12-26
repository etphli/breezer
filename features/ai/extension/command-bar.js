import { WorkspaceStore, addEntry, defaultStore, entriesOf, STORE_KEY, MEMBERS_KEY } from './workspace-store.js';
import { canOpenProfileChooser, canSwitchProfile, openProfileChooser, switchProfile } from './profile-chooser.js';
import { cleanLink } from './link-actions.js';
import { customRows, emailDomain, matching, pathCompletion, siteKey, siteQuery, suggestionEndpoint, suggestionTitles, tabIndex, validSite, webUrl } from './command-bar-model.js';

const PREF = 'commandBar.v1', SITES = 'commandSites.v1';
const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php?action=opensearch&limit=4&format=json&search={q}';
const cleanSites = value => Array.isArray(value) ? value.filter(site => site && validSite(site)).slice(0, 24) : [];

export function installCommandBar({ api, root, input, listen, subscribe, say, refresh, active, askable, popup }) {
  const get = id => root.getElementById(id);
  const dialog = get('command-settings');
  if (!dialog?.showModal || !api.storage?.local || !api.tabs?.query || api.extension?.inIncognitoContext) return null;
  const local = api.storage.local, sync = api.storage.sync || local;
  const workspace = new WorkspaceStore({ storage: api.storage });
  const bridge = api.breezerPrivate;
  // A popup is outside the tab strip. Its host supplies the current window.
  const currentTab = () => popup
    ? api.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab)
    : api.tabs.getCurrent?.();
  const enabled = get('command-enabled'), pins = get('command-pins'), first = get('command-first');
  const remote = get('command-remote'), form = get('command-site'), error = get('command-error');
  const keyword = get('command-keyword'), template = get('command-template');
  const named = get('command-name'), endpoint = get('command-endpoint');
  const controls = [enabled, pins, first, remote];
  let sites = [], tabs = [], folders = [], saved = [], current, folder, index, pending, timer;
  let disposed = false, ready = false, remoteAllowed = false;

  // Lazily build reusable row data for this exact tab/workspace snapshot.
  // The query text belongs to an individual request, including streaming replies.
  let search = {};
  let pluginKeys, pluginQuery;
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
  function resetIndex(resume = false) {
    clearTimeout(index?.timer);
    if (index) index.allTabs = index.current = index.state = undefined;
    index = null;
    tabs = [];
    folders = [];
    saved = [];
    current = undefined;
    search = {};
    if (!disposed && root.documentElement.dataset.commands === 'on' && !root.hidden) {
      index = { tabsDirty: true, storeDirty: true, resume };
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
    let retryTabs = false, retryStore = false, finished = false;
    session.tabsDirty = session.storeDirty = false;
    // Keep completed reads in the session so hiding can release them while
    // another browser or storage request is still pending.
    const collect = async (key, read) => {
      const value = await read();
      if (!finished && session === index && !root.hidden) session[key] = value;
    };
    try {
      await Promise.all([
        tabsDirty ? collect('allTabs', () => api.tabs.query({})) : undefined,
        tabsDirty ? collect('current', currentTab) : undefined,
        storeDirty ? collect('state', () => workspace.read().catch(() => {
          // Keep the last good workspace and retry on the next event.
          retryStore = true;
          return session.state;
        })) : undefined,
      ]);
      if (session !== index || root.hidden) return;
      if (session.tabsDirty || session.storeDirty) return;
      const workspaceState = session.state ?? { store: defaultStore(), members: { tabs: {} } };
      search = {};
      current = session.current;
      tabs = tabIndex(session.allTabs, current?.id, workspaceState);
      const { store } = workspaceState;
      saved = [...store.favorites, ...store.spaces.flatMap(entriesOf)];
      folders = store.spaces.flatMap(space => space.pinned.filter(node => node.kind === 'folder')
        .map(node => ({ ...node, spaceId: space.id, space: space.name })));
      if (folder && session.state) {
        const target = folders.find(item => item.id === folder.id);
        folder = target ? { id: target.id, name: target.name } : null;
      }
      const restore = session.resume;
      session.resume &&= !session.state;
      if (restore || !input.value) redraw();
    } catch {
      if (session !== index) return;
      retryTabs = true;
      retryStore = storeDirty;
      if (!session.tabsDirty && !session.storeDirty) say('Couldn’t load open tabs.', 'error');
    } finally {
      finished = true;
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
      pluginKeys = [plugins.pluginKey, plugins.safeModeKey];
      const actions = await plugins.getPluginActions({
        staleMessage: 'Plugin changed or disabled. Search again.',
        api, createTab: popup?.createTab ?? (tab => api.tabs.create(tab)), showToast: message => say(message, 'error'),
      });
      if (session !== index || session.links !== links) return;
      for (const action of actions) {
        const description = `Plugin · ${action.pluginName} · ${new URL(action.url).host}`;
        links.push({ ...action, contents: action.title, description, aliases: description + ' ' + action.pluginId });
      }
      if (pluginQuery !== undefined && matching(links, pluginQuery).length) redraw();
    } catch { /* Optional plugin links must not block built-in commands. */ }
  }

  // Options pages of other extensions, when the browser grants the management
  // API. Read once per visible session, on the first typed search.
  async function loadExtensions(session, rows) {
    try {
      if (!await api.permissions?.contains?.({ permissions: ['management'] }) || session !== index || session.extensions !== rows) return;
      const all = await api.management.getAll();
      if (session !== index || session.extensions !== rows) return;
      for (const item of all) {
        if (!item?.enabled || item.type !== 'extension' || item.id === api.runtime?.id || !item.optionsUrl) continue;
        if (typeof item.name !== 'string' || !/^[a-p]{32}$/.test(item.id)) continue;
        rows.push({ id: 'options-' + item.id, contents: item.name.slice(0, 80) + ' options', extensionId: item.id });
      }
      if (pluginQuery !== undefined && matching(rows, pluginQuery).length) redraw();
    } catch { /* Extension options are optional. */ }
  }
  const extensionPermission = { permissions: ['management'] };
  const extensionToggle = get('command-extensions');
  const extensionsChanged = () => {
    if (!index) return;
    index.extensions = undefined;
    if (pluginQuery !== undefined) redraw();
  };
  if (extensionToggle && api.permissions?.request && api.permissions.remove) {
    const allowed = async () => {
      try { return await api.permissions.contains(extensionPermission); }
      catch { return false; }
    };
    const showAccess = async () => {
      extensionToggle.disabled = true;
      extensionToggle.checked = await allowed();
      extensionToggle.disabled = false;
    };
    get('command-extensions-label').hidden = false;
    listen(extensionToggle, 'change', async () => {
      extensionToggle.disabled = true;
      try {
        if (extensionToggle.checked) await api.permissions.request(extensionPermission);
        else await api.permissions.remove(extensionPermission);
      } catch { error.textContent = 'Couldn’t change extension access.'; }
      await showAccess();
      extensionsChanged();
    });
    listen(dialog, 'toggle', () => { if (dialog.open) void showAccess(); });
    for (const event of [api.permissions.onAdded, api.permissions.onRemoved]) subscribe(event, change => {
      if (!change.permissions?.includes('management')) return;
      if (dialog.open) void showAccess();
      extensionsChanged();
    });
  }
  for (const event of ['onInstalled', 'onUninstalled', 'onEnabled', 'onDisabled']) subscribe(api.management?.[event], extensionsChanged);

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
      folder = null;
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
      const label = [site.keyword, site.name].filter(Boolean).join(' · ');
      remove.setAttribute('aria-label', 'Remove ' + (site.keyword || site.name));
      remove.addEventListener('click', async () => {
        if (await saveSites(sites.filter(item => siteKey(item) !== siteKey(site)))) keyword.focus();
      });
      const source = site.wikipedia ? ' · Wikipedia suggestions' : site.endpoint ? ' · Suggestions from ' + new URL(suggestionEndpoint(site.endpoint)).host : '';
      row.append(label + ' · ' + new URL(site.template).host + source, remove);
      return row;
    }));
  }
  listen(form, 'submit', async event => {
    event.preventDefault();
    const site = { template: template.value.trim() };
    const word = keyword.value.trim().toLowerCase(), title = named.value.trim(), source = endpoint.value.trim();
    if (word) site.keyword = word;
    if (title) site.name = title;
    if (!word && !title) { error.textContent = 'Add a keyword, a name or both.'; return; }
    if (get('command-wiki').checked) site.wikipedia = true;
    if (source) site.endpoint = source;
    if ((site.wikipedia || source) && (!word || !site.template.includes('{q}'))) {
      error.textContent = 'Suggestions need a keyword and a search address containing {q}.';
      return;
    }
    if (site.wikipedia && source) { error.textContent = 'Choose Wikipedia or a suggestion address, not both.'; return; }
    if (source && !suggestionEndpoint(source)) { error.textContent = 'Use an HTTPS suggestion address with {q} after the site name.'; return; }
    if (source && !allowedService(source)) {
      error.textContent = 'Use a suggestion address on search.brave.com or en.wikipedia.org.';
      return;
    }
    if (source && !await granted(source)) {
      error.textContent = 'Breezer can only ask services it already has access to. Grant access to ' + new URL(source.replaceAll('{q}', '')).host + ' in site settings first.';
      return;
    }
    if (!validSite(site)) { error.textContent = 'Use a short keyword or a name and an HTTPS URL. Put {q} after the site name.'; return; }
    if (await saveSites([...sites.filter(item => siteKey(item) !== siteKey(site)), site])) form.reset();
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
    if (index && area === 'local' && pluginKeys?.some(key => changes[key])) {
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
  listen(root, 'visibilitychange', () => {
    resetIndex(true);
    if (root.hidden) {
      cancel();
      if (enabled.checked) refresh();
    }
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

  // Suggestion services must already be reachable. The command bar never asks
  // for a new site grant, and a revoked grant stops later requests.
  // Keep typed queries inside the search providers allowed by the shipped
  // extension CSP. A reading or filtering grant does not expand that list.
  function allowedService(address) {
    return ['https://search.brave.com', 'https://en.wikipedia.org'].includes(suggestionEndpoint(address));
  }
  async function granted(address) {
    const origin = suggestionEndpoint(address);
    if (!origin || !allowedService(address)) return false;
    if (address === WIKIPEDIA) return true;
    try { return await api.permissions?.contains?.({ origins: [origin + '/*'] }) === true; } catch { return false; }
  }

  function suggestions(query, address) {
    const controller = pending = new AbortController();
    return new Promise(resolve => {
      controller.signal.addEventListener('abort', () => resolve([]), { once: true });
      timer = setTimeout(async () => {
        try {
          if (!await granted(address) || controller.signal.aborted) { resolve([]); return; }
          const response = await fetch(address.replaceAll('{q}', encodeURIComponent(query)), {
            credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
          });
          resolve(suggestionTitles(response.ok && await response.json()));
        } catch { resolve([]); }
      }, 250);
    });
  }

  const navigate = url => popup ? popup.createTab({ url })
    : current ? api.tabs.update(current.id, { url }) : api.tabs.update({ url });
  async function switchTo(tab) {
    const windowId = current?.windowId;
    await api.tabs.update(tab.id, { active: true });
    if (tab.windowId !== windowId) await api.windows.update(tab.windowId, { focused: true });
  }

  // Cached callbacks close over the tab or destination only. Bind the
  // current text after ranking so the index never retains a typed query.
  const command = (id, contents, description, run, url, symbol = '›', aliases = '') =>
    ({ id, contents, description, run, url, symbol, aliases, kind: 'command' });
  const tabRow = tab => command('tab-' + tab.id, tab.label, 'Switch to tab', () => switchTo(tab),
    webUrl(tab.url), '⇥', tab.title);
  const entryRow = entry => command(entry.url, entry.customTitle || entry.title || entry.url, 'Saved',
    () => navigate(entry.url), entry.url, '↗');
  const splitRow = tab => command('split-' + tab.id,
    (tab.splitViewId >= 0 ? 'Exit split view for ' : 'Split view with ') + tab.label,
    'Split view', () => bridge.toggleSplitView(tab.id), null, '◫');

  function results(text, preventInline) {
    const query = text.trim(), site = !folder && siteQuery(text.trimStart(), sites);
    if (site) input.dataset.keyword = site.keyword;
    else delete input.dataset.keyword;
    const forInput = item => ({ ...item, fillIntoEdit: text });
    const row = (...args) => forInput(command(...args));
    const link = (url, label, detail) => row(url, label, detail, () => navigate(url), url, '↗');
    const local = (rows, extra) => ({ extra, merge: (more = []) => ({ matches: [...rows, ...more], limit: 100 }) });
    if (site) {
      const custom = sites.find(item => item.keyword === site.keyword);
      const address = !custom ? site.keyword === 'w' && WIKIPEDIA
        : custom.template.includes('{q}') && (custom.wikipedia === true ? WIKIPEDIA : custom.endpoint);
      const approved = remoteAllowed && address && !root.hidden && current && !current.incognito
        && site.query.length >= 2 && site.query.length <= 200;
      const from = address && address !== WIKIPEDIA ? new URL(suggestionEndpoint(address)).host : 'Wikipedia';
      const extra = approved ? suggestions(site.query, address).then(titles => titles.map(title => {
        const url = custom ? custom.template.replaceAll('{q}', encodeURIComponent(title.toWellFormed()))
          : 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.toWellFormed());
        return link(url, title, from);
      })) : null;
      return local([link(site.url, site.query || site.keyword, new URL(site.url).host)], extra);
    }
    const findTabs = (needle, limit) => matching(search.tabs ??= tabs.map(tabRow), needle, limit).map(forInput);
    if (folder) {
      const target = folders.find(item => item.id === folder.id);
      if (!target) return local([]);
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
    const folderRow = item => row('folder-' + item.id, item.name, 'Folder in ' + item.space, () => {
      folder = { id: item.id, name: item.name };
      input.value = '';
      redraw(false);
    }, null, '›', 'folder save file ' + item.space);
    if (!query) {
      const recent = [];
      for (const tab of tabs) {
        if (pins.checked || !tab.pinned) recent.push(forInput(tabRow(tab)));
        if (recent.length === 5) break;
      }
      return local([...recent, ...folders.slice(0, 1).map(folderRow), ...actions.slice(0, 2)]);
    }
    if (query.startsWith('@')) return local(findTabs(query.slice(1), 100));
    const folderRows = folders.map(folderRow);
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
    if (askable?.() && api.sidePanel?.open && current) actions.push(row('panel', 'Open Breezer side panel', 'Ask Breezer', () => api.sidePanel.open({ windowId: current.windowId }), null, '›', 'assistant'));
    if (bridge?.setAppearance) for (const layout of ['sidebar', 'top']) actions.push(row(layout,
      layout === 'top' ? 'Use top tabs' : 'Use sidebar tabs', 'Tab layout', () => bridge.setAppearance({ layout }), null, '›', 'switch layout ' + (layout === 'top' ? 'horizontal' : 'vertical')));
    if (bridge?.toggleSplitView) {
      search.split ??= tabs.filter(item => item.windowId === current?.windowId).map(splitRow);
      for (const item of search.split) actions.push(item);
    }
    // Keep potentially destructive actions out of ordinary searches. Recheck
    // the target because results can outlive a navigation or window change.
    const destination = current?.windowId;
    const verb = /^>\s*(close|move|bring)\b/i.exec(query)?.[1].toLowerCase();
    if (current && verb && api.tabs.get) for (const tab of tabs) {
      const closing = verb === 'close';
      if (closing ? !api.tabs.remove : !api.tabs.move || tab.windowId === current.windowId ||
          tab.groupId >= 0 || tab.splitViewId >= 0 || tab.pinned) continue;
      const run = async () => {
        const here = await currentTab();
        const live = await api.tabs.get(tab.id).catch(() => null);
        if (!live || live.incognito || live.pendingUrl || live.url !== tab.url ||
            live.windowId !== tab.windowId || !here || here.windowId !== destination ||
            (!closing && (live.groupId >= 0 || live.splitViewId >= 0 || live.pinned))) {
          return say('Tab changed. Search again.', 'error');
        }
        if (closing) {
          await api.tabs.remove(tab.id);
        } else {
          await api.tabs.move(tab.id, { windowId: here.windowId, index: -1 });
          await api.tabs.update(tab.id, { active: true });
        }
      };
      actions.push(closing
        ? row('close-' + tab.id, 'Close ' + tab.label, 'Close tab', run, null, '×', 'close tab ' + (tab.title || ''))
        : row('move-' + tab.id, 'Move ' + tab.label + ' here', 'Bring tab to this window', run, null, '⇤', 'bring move tab window ' + (tab.title || '')));
    }
    const commandsOnly = query.startsWith('>');
    pluginQuery = commandsOnly ? query.slice(1) : query;
    if (index && api.management?.getAll) {
      if (!index.extensions) {
        index.extensions = [];
        void loadExtensions(index, index.extensions);
      }
      for (const item of index.extensions) {
        actions.push(row(item.id, item.contents, 'Extension options',
          () => index?.extensions?.includes(item) && navigate('chrome://extensions/?options=' + item.extensionId), null, '›', 'extension settings preferences'));
      }
    }
    if (index && api.tabs.create) {
      if (!index.links) {
        index.links = [];
        void loadLinks(index, index.links);
      }
      for (const item of index.links) {
        actions.push(row(item.id, item.contents, item.description, item.run, item.url, '↗', item.aliases));
      }
    }
    if (commandsOnly) return local(matching([...folderRows, ...actions], pluginQuery, 100).map(forInput));

    const domain = emailDomain(query);
    const found = findTabs(query, 4);
    const custom = customRows(query, sites);
    const fixedRows = custom.fixed.map(item => link(item.url, item.site.name, new URL(item.url).host));
    const templateRows = custom.templates.map(item => link(item.url, item.site.name + ': ' + query, new URL(item.url).host));
    search.saved ??= saved.filter(entry => webUrl(entry.url)).map(entryRow);
    const others = [...fixedRows, ...matching([...folderRows, ...actions, ...search.saved], query, 4).map(forInput)];
    const completion = !preventInline && text.includes('/') &&
      pathCompletion(text, search.urls ??= [...tabs, ...saved].map(item => item.url));
    const path = completion && link(completion.url, text + completion.suffix, 'Complete path');
    if (path) Object.assign(path, { inlineAutocompletion: completion.suffix, isDefault: true, segment: true });
    const priority = domain ? link(domain, new URL(domain).host, 'Open domain') : path || (first.checked && found.shift());
    const keywordReady = /^[\w-]+$/.test(text) && siteQuery(text + ' ', sites);
    // A bare keyword keeps web search first and offers keyword mode next.
    const hint = keywordReady && row('keyword-' + keywordReady.keyword, 'Search ' + new URL(keywordReady.url).host,
      'Press Tab or Space · ' + keywordReady.keyword, () => {
        input.focus();
        input.value = text + ' ';
        redraw(false);
      }, null, '⇥', 'keyword');
    // Native opens use the original revision and index even when local rows
    // move a browser result down. Streaming updates reuse the same priority.
    return { native: true, preventInline: !!keywordReady, merge(native) {
      const browser = native.map((item, nativeIndex) => ({ ...item, nativeIndex }));
      const search = browser.shift() || { kind: 'search', contents: query, description: 'Search or open', fillIntoEdit: text };
      return { matches: [priority, search, hint, ...found.slice(0, 3), ...others.slice(0, 4), ...templateRows, ...browser].filter(Boolean), limit: 10 };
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

      // Backspace on an empty folder query goes back to all results.
      if (event.key === 'Backspace' && folder && !input.value) {
        folder = null;
        redraw(false);
        return true;
      }
      // Tab takes a shown path segment and asks for the next one, as typing would.
      const { selectionStart: start, selectionEnd: end, value } = input;
      if (event.key === 'Tab' && selected?.segment && start < end && end === value.length
          && value.slice(start) === selected.inlineAutocompletion) {
        input.setSelectionRange(end, end);
        input.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
        return true;
      }
      if (!folder && event.key === 'Tab' && /^(?:!?[\w-]+)$/.test(input.value) && siteQuery(input.value + ' ', sites)) {
        input.value += ' ';
        redraw(false);
        return true;
      }
      return false;
    },
    dispose() { disposed = true; folder = null; resetIndex(); cancel(); },
  };
}
