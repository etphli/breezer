import { ASSISTANT_BUILD } from './assistant-build.js';
import { COMPONENT_KEY } from './assistant-component.js';
import { cleanLink } from './link-actions.js';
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

// The toolbar's buttons, for a sidebar that replaces it.
function mountPageControls(api, sidebar) {
  const { windowId } = parseRoute(location.hash);
  const bridge = api.breezerPrivate;
  const assistant = sidebar.querySelector('#sidebar-assistant');
  const onClick = (id, action) => sidebar.querySelector(id).addEventListener('click', event => {
    // A closing window, or a page without that history entry, needs no message.
    void (async () => action(event))().catch(() => {});
  });
  const withTab = action => async event => {
    const [tab] = await api.tabs.query(windowId === null ? { active: true, currentWindow: true } : { active: true, windowId });
    if (tab) await action(tab, event);
  };
  onClick('#sidebar-back', withTab(tab => api.tabs.goBack(tab.id)));
  onClick('#sidebar-forward', withTab(tab => api.tabs.goForward(tab.id)));
  onClick('#sidebar-reload', withTab((tab, event) => api.tabs.reload(tab.id, { bypassCache: event.shiftKey })));
  onClick('#sidebar-assistant', withTab(tab => api.runtime.sendMessage({ type: 'toggle-assistant', tab })));
  onClick('#sidebar-toggle', async () => {
    const { frameless, alwaysShowSidebar, sidebarMode } = await bridge.getAppearance();
    await bridge.setAppearance(frameless
      ? { alwaysShowSidebar: !alwaysShowSidebar }
      : { sidebarMode: sidebarMode === 'expanded' ? 'autoHide' : 'expanded' });
  });

  const showAssistant = async () => {
    // A source build has the assistant without installing it.
    assistant.hidden = Boolean(ASSISTANT_BUILD) && !await api.runtime.sendMessage({ type: 'assistant-ready' }).catch(() => false);
  };
  const onStored = changes => { if (changes[COMPONENT_KEY]) void showAssistant(); };
  api.storage.local.onChanged?.addListener(onStored);
  addEventListener('pagehide', () => api.storage.local.onChanged?.removeListener(onStored), { once: true });
  void showAssistant();
}

function mountExperiments(api, sidebar) {
  if (!api.storage?.local) return;
  const top = sidebar.querySelector('#sidebar-top');
  const row = sidebar.querySelector('#sidebar-address-row');
  const bridge = api.breezerPrivate;
  const canEdit = typeof bridge?.queryOmnibox === 'function' && typeof bridge?.openOmnibox === 'function';
  let followAddress, addressEnabled, controlsMounted;
  const render = experiments => {
    addressEnabled = canEdit && experiments.sidebarSearch;
    top.hidden = !addressEnabled;
    if (addressEnabled && !controlsMounted) {
      controlsMounted = true;
      mountPageControls(api, sidebar);
    }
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

// Sample only while the user can see progress. Keep short event bursts from
// resetting the baseline between the one-second refreshes.
export function downloadSpeed(samples, item, now) {
  const { id, bytesReceived: bytes } = item;
  if (item.paused || item.state !== 'in_progress' || !Number.isFinite(bytes) || bytes < 0) {
    samples.delete(id);
    return '';
  }
  const last = samples.get(id);
  if (!last || bytes < last.bytes || now - last.now > 5000) {
    samples.set(id, { bytes, now, label: '' });
    return '';
  }
  const elapsed = now - last.now;
  if (elapsed < 500) return last.label;
  const rate = (bytes - last.bytes) * 1000 / elapsed;
  const label = rate >= 1024 * 1024 ? (rate / 1024 / 1024).toFixed(1) + ' MB/s'
    : rate >= 1024 ? Math.round(rate / 1024) + ' KB/s' : Math.round(rate) + ' B/s';
  samples.set(id, { bytes, now, label });
  return label;
}

function downloadSource(item) {
  try {
    const url = new URL(item.url || item.finalUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    return cleanLink(url.href);
  } catch {
    return '';
  }
}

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
  // Interrupted downloads can lack endTime, even when resumable. Remember
  // only recent event IDs and resolve them against the browser's live state.
  const interruptions = new Map();
  const eligible = new Set();
  const recentKey = 'breezer.sidebar.interrupted.v1';
  try {
    const cached = JSON.parse(sessionStorage.getItem(recentKey) || '[]');
    const now = Date.now();
    for (const [id, time] of cached.slice(-32)) {
      if (Number.isInteger(id) && Number.isFinite(time) && time <= now && time > now - RECENT_DOWNLOAD_MS) {
        interruptions.set(id, time);
        // These were previously verified. Preserve them if another reload
        // interrupts validation. Rendering still requires a fresh lookup.
        eligible.add(id);
      }
    }
  } catch { /* Session storage may be unavailable. */ }
  function changed(delta) {
    if (delta?.state) eligible.delete(delta.id);
    if (delta?.state?.current === 'interrupted') {
      interruptions.set(delta.id, Date.now());
      if (interruptions.size > 32) interruptions.delete(interruptions.keys().next().value);
    } else if (delta?.state) interruptions.delete(delta.id);
    void refresh();
  }
  function erased(id) {
    interruptions.delete(id);
    void refresh();
  }
  const events = [[downloads.onCreated, refresh], [downloads.onChanged, changed], [downloads.onErased, erased]];
  const rows = new Map();
  const samples = new Map();
  let timer, openedAt, stopped, refreshing, queued;

  const all = sidebar.querySelector('#sidebar-download-all');
  if (typeof downloads.showDefaultFolder === 'function') {
    const folder = document.createElement('button');
    folder.type = 'button';
    folder.className = 'download-all';
    folder.textContent = 'Open downloads folder';
    folder.addEventListener('click', () => void runAction(() => downloads.showDefaultFolder()));
    all.before(folder);
  }

  const copied = document.createElement('p');
  copied.setAttribute('role', 'status');
  copied.className = 'download-copied';
  error.before(copied);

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
      if (navigator.clipboard?.writeText) {
        for (const [action, label] of [['source', 'Copy source URL'], ['location', 'Copy file path']]) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.action = action;
          button.textContent = label;
          button.setAttribute('aria-describedby', nameId);
          row.querySelector('.download-actions').append(button);
        }
      }
      rows.set(id, row);
    }
    const name = row.querySelector('.download-name');
    const filename = item.filename.split(/[\\/]/).pop() || 'Download';
    if (name.textContent !== filename) name.textContent = filename;
    name.title = filename;

    const running = item.state === 'in_progress';
    const interrupted = item.state === 'interrupted';
    const ready = Boolean(item.filename) && READY_DOWNLOADS.has(item.danger);
    const speed = ready ? downloadSpeed(samples, item, performance.now()) : '';
    if (!ready) samples.delete(id);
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
      if (speed) status += ` · ${speed}`;
    } else if (interrupted && ready) {
      status = 'Interrupted';
    } else if (!item.filename) {
      status = 'Waiting to start';
    } else if (ready && !item.exists) {
      status = 'File missing';
    }
    const detail = row.querySelector('.download-status');
    if (detail.textContent !== status) detail.textContent = status;
    const transfer = row.querySelector('[data-action="transfer"]');
    const action = item.paused || interrupted ? 'Resume' : 'Pause';
    if (transfer.textContent !== action) transfer.textContent = action;
    transfer.hidden = !ready || (!running && !interrupted) || (action === 'Resume' && !item.canResume);
    const available = item.state === 'complete' && ready && item.exists;
    row.querySelector('[data-action="open"]').hidden = !available || !downloads.open;
    const show = row.querySelector('[data-action="show"]');
    show.hidden = !available || !downloads.show;
    const reveal = /\.(zip|7z|rar|tar|tgz|tbz2?|txz|gz|bz2|xz|zst)$/i.test(filename)
      ? 'Reveal archive' : 'Show in folder';
    if (show.textContent !== reveal) show.textContent = reveal;

    // Rows survive refreshes. Keep the current values out of DOM attributes.
    for (const button of row.querySelectorAll('[data-action="source"], [data-action="location"]')) {
      const source = button.dataset.action === 'source';
      const value = available && (source ? downloadSource(item) : item.filename);
      button.hidden = !value;
      button.onclick = value ? () => void runAction(async () => {
        await navigator.clipboard.writeText(value);
        copied.textContent = source ? 'Source URL copied' : 'File path copied';
      }) : null;
    }
  }

  async function runAction(action) {
    copied.textContent = '';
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
        const cutoff = (openedAt ?? Date.now()) - RECENT_DOWNLOAD_MS;
        for (const [id, time] of interruptions) if (time <= cutoff) interruptions.delete(id);
        const [active, completed, ...paused] = await Promise.all([
          downloads.search({ state: 'in_progress' }),
          downloads.search({ state: 'complete', endedAfter: new Date(cutoff).toISOString() }),
          // Chromium can omit resumable items from a state-filtered query.
          ...Array.from(interruptions.keys(), id => downloads.search({ id })),
        ]);
        if (queued || stopped || document.hidden) continue;
        const items = new Map();
        for (const item of [...active, ...completed]) if (!item.incognito) items.set(item.id, item);
        eligible.clear();
        for (const [item] of paused) {
          if (item && !item.incognito && item.state === 'interrupted' && item.error !== 'USER_CANCELED') {
            eligible.add(item.id);
            items.set(item.id, item);
          }
        }
        const open = panel.matches(':popover-open');
        for (const [id, row] of rows) {
          if (!items.has(id)) { row.remove(); rows.delete(id); samples.delete(id); }
        }
        let count = 0;
        for (const item of items.values()) if (item.state === 'in_progress') count++;
        label.textContent = count ? `${count} ${count === 1 ? 'download' : 'downloads'}` : 'Downloads';
        trigger.setAttribute('aria-label', count ? `Downloads (${count} active)` : 'Downloads');
        trigger.hidden = !items.size && !open;
        empty.hidden = Boolean(items.size);
        if (open) {
          const newest = [...items.values()].sort((a, b) =>
            (Date.parse(b.startTime) - Date.parse(a.startTime)) || b.id - a.id);
          let next = list.firstElementChild;
          for (const item of newest) {
            paintRow(item);
            const row = rows.get(item.id);
            if (row !== next) list.insertBefore(row, next);
            next = row.nextElementSibling;
          }
          // Chromium's onChanged skips byte counts.
          if (active.some(item => !item.incognito && !item.paused)) timer = setTimeout(refresh, 1000);
        } else if (items.size > count) {
          const lastEnd = Math.max(...[...items.values()].filter(item => item.state !== 'in_progress')
            .map(item => interruptions.get(item.id) ?? Date.parse(item.endTime)));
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
  all.addEventListener('click', openDownloads);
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
    samples.clear();
    copied.textContent = '';
    error.hidden = true;
    void refresh();
  });
  panel.addEventListener('wheel', event => event.stopPropagation());
  for (const [event, listener] of events) event.addListener(listener);
  document.addEventListener('visibilitychange', refresh);
  addEventListener('pagehide', () => {
    stopped = true;
    // Keep only IDs of eligible regular transfers through a sidebar reload.
    const recent = [...interruptions].filter(([id, time]) =>
      eligible.has(id) && time > Date.now() - RECENT_DOWNLOAD_MS);
    if (recent.length) {
      try { sessionStorage.setItem(recentKey, JSON.stringify(recent)); } catch {}
    } else {
      try { sessionStorage.removeItem(recentKey); } catch {}
    }
    clearTimeout(timer);
    for (const [event, listener] of events) event.removeListener(listener);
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
