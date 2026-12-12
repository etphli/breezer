import { HAS_APP_UPDATER, PLATFORM } from './platform.js';
import { RELEASE_VERSION } from './release-info.js';
import { parseRoute } from './workspace-store.js';
import { readExperiments, watchExperiments } from './experiment-preferences.js';

const GITHUB_RELEASES = 'https://github.com/etphli/breezer/releases';
const INSTALLER = 'Breezer-Windows-x64-Setup.exe';

function parts(version) {
  return typeof version === 'string' && /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version)
    ? version.split('.').map(Number)
    : null;
}

export function windowsUpdate(release, installedVersion = RELEASE_VERSION) {
  if (release?.draft !== false || release?.prerelease !== false) return null;
  const version = typeof release.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : '';
  const next = parts(version), current = parts(installedVersion);
  if (!next || !current) return null;
  const difference = next.map((value, index) => value - current[index]).find(value => value !== 0);
  if (!difference || difference < 0 || !Array.isArray(release.assets)) return null;
  const download = `${GITHUB_RELEASES}/download/v${version}/${INSTALLER}`;
  const asset = (name, url) => release.assets.find(item => item?.name === name
    && item.state === 'uploaded' && Number.isSafeInteger(item.size) && item.size > 0
    && item.browser_download_url === url);
  const installer = asset(INSTALLER, download);
  const checksum = asset(`${INSTALLER}.sha256`, `${download}.sha256`);
  return installer && typeof installer.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(installer.digest) && checksum
    ? { version, download }
    : null;
}

// Show the committed address. On focus, expose the full URL for editing.
export function sidebarAddress(tab, ownOrigin = '') {
  let url;
  try { url = new URL(tab?.url); } catch { return null; }
  if (/^(about:blank|chrome:\/\/(newtab|new-tab-page))(\/|$)/.test(url.href) ||
      (url.href.startsWith(`${ownOrigin}/`) && url.pathname === '/newtab.html')) return null;
  url.username = '';
  url.password = '';
  const value = url.href;
  if (url.href.startsWith(`${ownOrigin}/`)) {
    const settings = url.pathname === '/workspace.html' && url.hash.startsWith('#/settings');
    return { value, label: settings ? 'Breezer Settings' : tab.title || 'Breezer' };
  }
  const originOnly = url.pathname === '/' && !url.search && !url.hash;
  return { value, label: (originOnly ? value.slice(0, -1) : value).replace(/^https:\/\//, '') };
}

function mountAddress(api, sidebar, installAddressSuggestions) {
  const form = sidebar.querySelector('#sidebar-address-form');
  const input = form.querySelector('input');
  const display = form.querySelector('.sidebar-address-display');
  const list = form.querySelector('#sidebar-address-suggestions');
  const error = form.querySelector('#sidebar-address-error');
  const own = api.runtime.getURL('').replace(/\/$/, '');
  const { windowId } = parseRoute(location.hash);
  let on = false, version = 0, selectedId, address;

  const reset = () => {
    input.value = address?.value ?? '';
    input.setSelectionRange(0, 0);
    display.textContent = address?.label ?? '';
    form.title = address?.label ?? '';
    error.hidden = true;
  };
  const paint = tab => {
    const changedTab = tab?.id !== selectedId;
    selectedId = tab?.id;
    address = sidebarAddress(tab, own);
    if (changedTab) suggestions.close();
    if (changedTab || document.activeElement !== input) reset();
  };
  const refresh = async () => {
    const current = ++version;
    try {
      const [tab] = await api.tabs.query(windowId === null ? { active: true, currentWindow: true } : { active: true, windowId });
      if (on && current === version) paint(tab);
    } catch {
      // The window is closing.
    }
  };
  const here = id => windowId === null || id === windowId;
  const onActivated = info => {
    if (!here(info.windowId)) return;
    paint(undefined);
    void refresh();
  };
  const onUpdated = (_id, change, tab) => {
    if (!tab?.active || !here(tab.windowId) || !('url' in change || 'title' in change)) return;
    ++version;
    paint(tab);
  };
  const onReplaced = (_addedId, removedId) => {
    if (removedId !== selectedId) return;
    paint(undefined);
    void refresh();
  };

  async function open() {
    if (!input.value.trim() || selectedId === undefined) return;
    try {
      await suggestions.open({ tabId: selectedId });
      input.blur();
    } catch {
      if (on && document.activeElement === input) error.hidden = false;
    }
  }
  const suggestions = installAddressSuggestions({
    api, root: document, input, list,
    isActive: () => on && document.activeElement === input,
    onOpen: () => void open(),
    onCount: count => input.setAttribute('aria-expanded', String(Boolean(count))),
  });
  form.addEventListener('submit', event => { event.preventDefault(); void open(); });
  input.addEventListener('focus', () => { reset(); input.select(); });
  input.addEventListener('blur', () => { suggestions.close(); reset(); });
  input.addEventListener('input', () => { error.hidden = true; });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (suggestions.key(event.key)) event.preventDefault();
    else if (event.key === 'Escape') {
      event.preventDefault();
      input.blur();
    }
  });
  document.addEventListener('breezer-focus-sidebar-address', () => {
    if (on && input.getClientRects().length) {
      input.focus();
      input.select();
    }
  });

  return show => {
    if (show === on) return;
    on = show;
    const call = on ? 'addListener' : 'removeListener';
    api.tabs.onActivated[call](onActivated);
    api.tabs.onUpdated[call](onUpdated);
    api.tabs.onReplaced?.[call]?.(onReplaced);
    if (on) void refresh();
    else {
      ++version;
      input.blur();
    }
  };
}

function mountExperiments(api, sidebar) {
  if (!api.storage?.local) return;
  const row = sidebar.querySelector('#sidebar-address-row');
  const bridge = api.breezerPrivate;
  const canEdit = typeof bridge?.queryOmnibox === 'function' && typeof bridge?.openOmnibox === 'function';
  let followAddress, addressEnabled;
  const render = experiments => {
    addressEnabled = canEdit && experiments.sidebarSearch;
    if (addressEnabled && !followAddress) {
      void import('./address-suggestions.js').then(({ installAddressSuggestions }) => {
        followAddress ??= mountAddress(api, sidebar, installAddressSuggestions);
        row.dataset.address = addressEnabled ? 'on' : 'off';
        followAddress(addressEnabled);
      });
    } else {
      followAddress?.(addressEnabled);
      row.dataset.address = addressEnabled ? 'on' : 'off';
    }
    sidebar.dataset.spaceDock = experiments.spaceDock ? 'alternate' : 'default';
    sidebar.toggleAttribute('data-glass', experiments.glass);
    sidebar.style.setProperty('--glass-opacity', `${experiments.glassOpacity}%`);
  };
  let changed = false;
  const stop = watchExperiments(api, next => {
    changed = true;
    render(next);
  });
  void readExperiments(api).then(initial => { if (!changed) render(initial); });
  const openExtensionsPage = () => void Promise.resolve(api.tabs.create({ url: 'chrome://extensions/' })).catch(() => {});
  sidebar.querySelector('#sidebar-extensions').addEventListener('click', () => {
    if (typeof api.breezerPrivate.showExtensionsMenu !== 'function') { openExtensionsPage(); return; }
    // The menu is unavailable while its toolbar button is turned off.
    api.breezerPrivate.showExtensionsMenu(() => { if (api.runtime.lastError) openExtensionsPage(); });
  });
  addEventListener('pagehide', stop, { once: true });
}

// FULL_CHAT_PATH in experiments.js, which the sidebar does not load.
const CHAT_PATH = 'panel.html?view=chat';

// Breezer AI and Split View, beside the sidebar address.
function mountQuickActions(api, sidebar) {
  const ai = sidebar.querySelector('#sidebar-ai');
  const split = sidebar.querySelector('#sidebar-split');
  const routeWindow = parseRoute(location.hash).windowId;
  let windowId = routeWindow, activeTab;
  if (windowId === null) void Promise.resolve(api.windows?.getCurrent?.()).then(win => { windowId ??= win?.id ?? null; }).catch(() => {});

  // A compact chat window when the side panel cannot open here.
  const openCompact = async () => {
    const url = api.runtime.getURL(CHAT_PATH);
    try {
      if (api.windows?.create) return await api.windows.create({ url, type: 'popup', width: 420, height: 640, focused: true });
    } catch { /* A blocked popup can still open as a tab. */ }
    await api.tabs.create({ url }).catch(() => {});
  };
  ai.addEventListener('click', () => {
    // sidePanel.open needs this click's gesture, so call it before awaiting anything.
    let opening;
    try {
      opening = Number.isInteger(windowId) && typeof api.sidePanel?.open === 'function'
        ? api.sidePanel.open({ windowId }) : null;
    } catch { opening = null; }
    if (!opening) { void openCompact(); return; }
    void Promise.resolve(opening).catch(openCompact);
  });

  if (typeof api.breezerPrivate?.toggleSplitView !== 'function' || !api.tabs?.query) return;
  const here = id => windowId === null || id === windowId;
  const paint = tab => {
    activeTab = tab;
    const splitOn = Number.isInteger(tab?.splitViewId) && tab.splitViewId >= 0;
    const label = splitOn ? 'Exit Split View' : 'Split View';
    split.hidden = !tab;
    split.setAttribute('aria-pressed', String(splitOn));
    split.setAttribute('aria-label', label);
    split.title = label;
  };
  const refresh = async () => {
    try {
      const [tab] = await api.tabs.query(routeWindow === null ? { active: true, currentWindow: true } : { active: true, windowId: routeWindow });
      paint(tab);
    } catch {
      // The window is closing.
    }
  };
  const onActivated = info => { if (here(info.windowId)) void refresh(); };
  const onUpdated = (id, _change, tab) => { if (tab?.active && here(tab.windowId)) paint(tab); };
  split.addEventListener('click', () => {
    if (!activeTab) return;
    // Exits an existing split, or opens Chromium's tab chooser for a new one.
    api.breezerPrivate.toggleSplitView(activeTab.id, () => { void api.runtime.lastError; void refresh(); });
  });
  api.tabs.onActivated?.addListener(onActivated);
  api.tabs.onUpdated?.addListener(onUpdated);
  addEventListener('pagehide', () => {
    api.tabs.onActivated?.removeListener(onActivated);
    api.tabs.onUpdated?.removeListener(onUpdated);
  }, { once: true });
  void refresh();
}

async function checkWindowsUpdate(container) {
  try {
    const response = await fetch('https://api.github.com/repos/etphli/breezer/releases/latest', {
      credentials: 'omit', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return;
    const update = windowsUpdate(await response.json());
    if (!update) return;
    const status = container.querySelector('#sidebar-update-status');
    const link = container.querySelector('#sidebar-update-download');
    status.textContent = 'Update available';
    link.href = update.download;
    link.setAttribute('aria-label', `Download Breezer ${update.version}`);
    link.hidden = false;
    container.hidden = false;
  } catch {
    // The release page remains accessible without a background update check.
  }
}

const RECENT_DOWNLOAD_MS = 15000;
const READY_DOWNLOADS = new Set(['safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe']);

function mountDownloads(api, sidebar) {
  const downloads = api.downloads;
  if (!downloads?.search) return;
  const trigger = sidebar.querySelector('#sidebar-downloads');
  const label = sidebar.querySelector('#sidebar-download-label');
  const panel = sidebar.querySelector('#sidebar-download-panel');
  const list = sidebar.querySelector('#sidebar-download-list');
  const template = sidebar.querySelector('#sidebar-download-row');
  const empty = sidebar.querySelector('#sidebar-download-empty');
  const error = sidebar.querySelector('#sidebar-download-error');
  const events = [downloads.onCreated, downloads.onChanged, downloads.onErased];
  const rows = new Map();
  let timer, openedAt, stopped, refreshing, queued;

  function paintRow(item) {
    const { id } = item;
    let row = rows.get(id);
    if (!row) {
      row = template.content.firstElementChild.cloneNode(true);
      const nameId = `sidebar-download-name-${id}`;
      row.querySelector('.download-name').id = nameId;
      row.querySelector('progress').setAttribute('aria-labelledby', nameId);
      for (const button of row.querySelectorAll('button')) {
        button.setAttribute('aria-describedby', nameId);
        button.addEventListener('click', () => {
          const action = button.dataset.action === 'transfer'
            ? (button.textContent === 'Pause' ? 'pause' : 'resume')
            : button.dataset.action;
          // Call directly from the click so Chromium receives the user gesture.
          void runAction(() => downloads[action](id));
        });
      }
      rows.set(id, row);
      list.prepend(row);
    }
    const name = row.querySelector('.download-name');
    const filename = item.filename.split(/[\\/]/).pop() || 'Download';
    if (name.textContent !== filename) name.textContent = filename;
    name.title = filename;

    const running = item.state === 'in_progress';
    const ready = Boolean(item.filename) && READY_DOWNLOADS.has(item.danger);
    const progress = row.querySelector('progress');
    const percent = item.totalBytes > 0 ? Math.min(100, Math.floor(item.bytesReceived / item.totalBytes * 100)) : null;
    progress.hidden = !running || !ready || (item.paused && percent === null);
    if (percent === null) progress.removeAttribute('value');
    else progress.value = percent;
    let status = ready ? 'Complete' : 'Check Downloads';
    if (running && ready) {
      status = item.paused ? 'Paused' : 'Downloading';
      if (percent !== null) status += ` · ${percent}%`;
      else if (item.bytesReceived >= 1024) status += ` · ${Math.floor(item.bytesReceived / 1024).toLocaleString()} KB`;
      else if (item.bytesReceived > 0) status += ` · ${item.bytesReceived} B`;
    } else if (!item.filename) {
      status = 'Waiting to start';
    } else if (ready && !item.exists) {
      status = 'File missing';
    }
    const detail = row.querySelector('.download-status');
    if (detail.textContent !== status) detail.textContent = status;
    const transfer = row.querySelector('[data-action="transfer"]');
    const action = item.paused ? 'Resume' : 'Pause';
    if (transfer.textContent !== action) transfer.textContent = action;
    transfer.hidden = !running || !ready || (item.paused && !item.canResume);
    row.querySelector('[data-action="open"]').hidden = running || !ready || !item.exists || !downloads.open;
    row.querySelector('[data-action="show"]').hidden = running || !ready || !item.exists || !downloads.show;
  }

  async function runAction(action) {
    error.hidden = true;
    try { await action(); } catch { error.hidden = false; }
    void refresh();
  }

  async function refresh() {
    clearTimeout(timer);
    if (stopped || document.hidden) return;
    queued = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (queued && !stopped && !document.hidden) {
        queued = false;
        const endedAfter = new Date((openedAt ?? Date.now()) - RECENT_DOWNLOAD_MS).toISOString();
        const [active, completed] = await Promise.all([
          downloads.search({ state: 'in_progress' }),
          downloads.search({ state: 'complete', endedAfter }),
        ]);
        if (queued || stopped || document.hidden) continue;
        const items = new Map();
        for (const item of [...active, ...completed]) {
          if (!item.incognito) items.set(item.id, item);
        }
        for (const [id, row] of rows) {
          if (!items.has(id)) { row.remove(); rows.delete(id); }
        }
        for (const item of items.values()) paintRow(item);
        const count = [...items.values()].filter(item => item.state === 'in_progress').length;
        label.textContent = count ? `${count} ${count === 1 ? 'download' : 'downloads'}` : 'Downloads';
        trigger.setAttribute('aria-label', count ? `Downloads (${count} active)` : 'Downloads');
        const open = panel.matches(':popover-open');
        trigger.hidden = !items.size && !open;
        empty.hidden = Boolean(items.size);
        if (open) {
          // Chromium's onChanged skips byte counts.
          if (active.some(item => !item.incognito && !item.paused)) timer = setTimeout(refresh, 1000);
        } else if (items.size > count) {
          const lastEnd = Math.max(...[...items.values()].filter(item => item.state === 'complete')
            .map(item => Date.parse(item.endTime)));
          timer = setTimeout(refresh, Math.max(1, lastEnd + RECENT_DOWNLOAD_MS - Date.now() + 1));
        }
      }
    } catch {
      // The browser can tear down the extension context while a query is pending.
    } finally {
      refreshing = false;
    }
  }

  const openDownloads = () => {
    panel.hidePopover();
    void runAction(() => api.tabs.create({ url: 'chrome://downloads/' }));
  };
  sidebar.querySelector('#sidebar-download-all').addEventListener('click', openDownloads);
  trigger.addEventListener('click', event => {
    if (sidebar.clientWidth > 150) return;
    event.preventDefault();
    openDownloads();
  });
  addEventListener('resize', () => {
    if (sidebar.clientWidth <= 150 && panel.matches(':popover-open')) panel.hidePopover();
  });
  panel.addEventListener('toggle', () => {
    openedAt = panel.matches(':popover-open') ? Date.now() : undefined;
    error.hidden = true;
    void refresh();
  });
  panel.addEventListener('wheel', event => event.stopPropagation());
  for (const event of events) event.addListener(refresh);
  document.addEventListener('visibilitychange', refresh);
  addEventListener('pagehide', () => {
    stopped = true;
    clearTimeout(timer);
    for (const event of events) event.removeListener(refresh);
    document.removeEventListener('visibilitychange', refresh);
  }, { once: true });
  void refresh();
}

function mountSidebarChrome() {
  const api = globalThis.chrome;
  if (!api?.runtime || api.extension?.inIncognitoContext || location.hash.startsWith('#/welcome')
      || parseRoute(location.hash).view !== 'sidebar') return;
  const sidebar = document.getElementById('sidebar');
  const update = sidebar.querySelector('#sidebar-update');
  mountQuickActions(api, sidebar);
  mountExperiments(api, sidebar);
  mountDownloads(api, sidebar);

  let started = false;
  const check = async () => {
    if (started || sidebar.hidden || document.visibilityState === 'hidden') return;
    started = true;
    ready.disconnect();
    document.removeEventListener('visibilitychange', check);
    if (HAS_APP_UPDATER && typeof api.runtime.connect === 'function') {
      const { mountUpdates } = await import('./settings-controls.js');
      mountUpdates(api, { sidebar: true });
    } else if (PLATFORM === 'windows') {
      await checkWindowsUpdate(update);
    }
  };
  const ready = new MutationObserver(() => void check());
  ready.observe(sidebar, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', check);
  addEventListener('pagehide', () => {
    ready.disconnect();
    document.removeEventListener('visibilitychange', check);
  }, { once: true });
  void check();
}

if (typeof document !== 'undefined') mountSidebarChrome();
