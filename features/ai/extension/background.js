const createDashboardCache = (() => {
const HOUR = 60 * 60 * 1000;
const encoder = new TextEncoder();
const authFailure = error => error?.status === 401 || error?.status === 403;
const temporaryFailure = error => error?.code === 'NETWORK_ERROR' || (error?.status >= 500 && error.status <= 599);
function cacheable(value, maximumBytes) {
  if (!value || !Array.isArray(value.items) || value.items.length > 2000 || typeof value.truncated !== 'boolean') return false;
  if (!value.items.every(item => item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.id === 'string' && typeof item.title === 'string'
    && ['work','todo'].includes(item.kind))) return false;
  try {
    const text = JSON.stringify(value);
    return text.length <= maximumBytes && (text.length * 3 <= maximumBytes || encoder.encode(text).byteLength <= maximumBytes);
  } catch { return false; }
}
function changed() {
  const error = new Error('Organato changed while the dashboard was loading. Try again.');
  error.code = 'DASHBOARD_CHANGED';
  return error;
}

// One worker owns this memory entry. Saved helper progress is admitted only
// through the current fingerprint and epoch, and never replaces a live entry.
function createDashboardCache({ now = Date.now, maximumBytes = 1024 * 1024 } = {}) {
  let epoch = 0, blocked = 0, entry = null, pending = null, identity = null;
  const invalidate = () => { epoch++; entry = null; pending?.listeners.clear(); pending = null; };
  const hold = () => {
    blocked++; invalidate(); let released = false;
    return () => { if (!released) { released = true; blocked--; invalidate(); } };
  };
  const load = async ({ fingerprint, refresh = false, fetch, onCached, active = () => true, signal }) => {
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
      invalidate(); identity = null;
      return { value: await fetch(), cached: false };
    }
    if (identity !== fingerprint) { invalidate(); identity = fingerprint; }
    const at = now();
    if (entry && at < entry.updatedAt) invalidate();
    if (!blocked && !refresh && entry && at - entry.updatedAt < HOUR) {
      return { value: entry.value, cached: true, updatedAt: entry.updatedAt };
    }
    const listener = { onCached, active };
    const attach = operation => {
      if (signal?.aborted) return;
      operation.listeners.add(listener);
      const remove = () => operation.listeners.delete(listener);
      signal?.addEventListener('abort', remove, { once: true });
      listener.cleanup = () => signal?.removeEventListener('abort', remove);
    };
    if (!blocked && !refresh && pending) {
      attach(pending);
      if (pending.saved && active()) onCached?.(pending.saved);
      return pending.promise;
    }
    if (refresh) { epoch++; pending?.listeners.clear(); pending = null; }
    const version = epoch, fallback = entry, mayCache = blocked === 0;
    const operation = { listeners: new Set(), saved: null };
    attach(operation);
    const progress = value => {
      if (version !== epoch || identity !== fingerprint || blocked || !mayCache || fallback || !cacheable(value, maximumBytes) || value.fingerprint !== fingerprint) return;
      operation.saved = value;
      for (const reader of operation.listeners) if (reader.active()) reader.onCached?.(value);
    };
    operation.promise = Promise.resolve().then(async () => {
      try {
        const value = await fetch(progress);
        if (version !== epoch || identity !== fingerprint) throw changed();
        const updatedAt = now();
        if (mayCache && !blocked && cacheable(value, maximumBytes)) entry = { value, updatedAt };
        else entry = null;
        return { value, cached: false, updatedAt };
      } catch (error) {
        if (version !== epoch || identity !== fingerprint) throw changed();
        if (authFailure(error)) { invalidate(); throw error; }
        if (mayCache && !blocked && temporaryFailure(error) && !fallback && operation.saved) {
          return { value: operation.saved, cached: true, saved: true, stale: true, error: error.message };
        }
        if (mayCache && !blocked && temporaryFailure(error) && fallback && now() >= fallback.updatedAt) {
          return { value: fallback.value, cached: true, stale: true, updatedAt: fallback.updatedAt, error: error.message };
        }
        throw error;
      } finally {
        for (const reader of operation.listeners) reader.cleanup?.();
        operation.listeners.clear();
        if (pending === operation) pending = null;
      }
    });
    if (mayCache) pending = operation;
    return operation.promise;
  };
  return { load, invalidate, hold, fence: () => { const version = epoch; return () => version === epoch; } };
}

return createDashboardCache;
})();
import { modelProviders } from './model-catalog.js';
import { prepareResearch, researchSelection } from './research-policy.js';
import { automaticQuery, publicSearchQuery, SEARCH_KEY, searchPublicWeb, sourceExcerpt, validGeneratedImage, validSearchKey } from './assistant-search.js';
import { installReleaseNotes } from './release-notes.js';
import { installWorkspaceSync } from './workspace-sync.js';
import { installUsage } from './usage.js';
import { installAgentControl } from './agent-control.js';
import { BrowserTools, CONTROL_DISABLED, CONTROL_ENABLED_KEY, isWebURL } from './browser-tools.js';
import { applyPersonality, CHAT_ID_PREFIX, FULL_CHAT_PATH, FULL_CHAT_PREFIX, installNativeAddressExperiments, installSavedChats, PENDING_REPLY_PREFIX, readExperiments, saveChatTurn, validChatId } from './experiments.js';
import { readBrowserStats } from './browser-stats.js';
import { themeReferenceImages } from './theme-references.js';
import { installContextBackground } from './context-background.js';
import { installTranslation } from './translation-background.js';
import { registerPageCapture } from './page-capture.js';
import { registerReadingTools } from './reading-tools.js';
import { installTabCostMonitor } from './tab-cost.js';
import { registerPrFolders } from './pr-folders.js';
import { registerSiteControls } from './site-controls.js';
import { registerMeetingCalendar } from './meeting-calendar.js';
import { registerMouseGestures } from './mouse-gestures.js';
import { registerMediaTools } from './media-tools.js';
import { registerLinkRouting } from './link-routing.js';
import { registerLinkActions } from './link-actions.js';
import { HAS_APP_UPDATER, HAS_NATIVE_HELPER, NATIVE_HOST } from './platform.js';
import { readDashboardPreference } from './dashboard-preference.js';

export { NATIVE_HOST };
// Extension-local copy of the helper's Organato switches. The helper's file stays
// the source of truth; this copy lets new tabs honour "off" without starting it
// and lets open new tabs follow a change made in Settings or setup.
export const ORGANATO_SWITCHES_KEY = 'organato.switches.v1';

export async function loadOrganatoSwitches(api) {
  try {
    const value = (await api.storage.local.get(ORGANATO_SWITCHES_KEY))?.[ORGANATO_SWITCHES_KEY];
    return value && typeof value.enabled === 'boolean' && typeof value.dashboardEnabled === 'boolean' ? { enabled: value.enabled, dashboardEnabled: value.dashboardEnabled } : null;
  } catch { return null; }
}

export async function saveOrganatoSwitches(api, { enabled, dashboardEnabled }) {
  if (typeof enabled !== 'boolean' || typeof dashboardEnabled !== 'boolean') return;
  try { await api.storage.local.set({ [ORGANATO_SWITCHES_KEY]: { enabled, dashboardEnabled } }); } catch { /* the helper still answers */ }
}

// The last Organato panel the helper confirmed for a New Tab. A New Tab paints it
// at once as a pending view while the helper confirms it again, so the panel no
// longer waits for a helper process to start. It lives in session storage: kept
// in memory, never written to disk, and cleared when the browser quits. Settings
// changes and failed answers remove it. A connected panel follows the dashboard
// cache's one-hour freshness; a panel without an account holds no items.
export const NEWTAB_VIEW_KEY = 'newtab.organato.view.v1';
export const NEWTAB_VIEW_MAX_AGE_MS = 60 * 60 * 1000;
export async function readNewTabView(api, now = Date.now()) {
  try {
    const saved = (await api.storage.session.get(NEWTAB_VIEW_KEY))?.[NEWTAB_VIEW_KEY];
    if (!saved || typeof saved.savedAt !== 'number' || !saved.organato || typeof saved.organato !== 'object') return null;
    if (saved.savedAt > now || (saved.organato.connected && now - saved.savedAt >= NEWTAB_VIEW_MAX_AGE_MS)) return null;
    return saved;
  } catch { return null; }
}
async function rememberNewTabView(api, { organato, dashboardEnabled }, savedAt = Date.now()) {
  if (!api.storage?.session) return;
  try {
    if (!organato || organato.error || organato.stale || organato.cached || organato.enabled === false || dashboardEnabled === false) await api.storage.session.remove(NEWTAB_VIEW_KEY);
    else await api.storage.session.set({ [NEWTAB_VIEW_KEY]: { organato, dashboardEnabled, savedAt } });
  } catch { /* The next New Tab asks the helper as before. */ }
}
const forgetNewTabView = api => api.storage?.session?.remove(NEWTAB_VIEW_KEY).catch(() => {});
// A minimal port event for the background's own startup request.
function event() {
  const listeners = [];
  return { addListener: listener => listeners.push(listener), emit: (...args) => listeners.forEach(listener => listener(...args)) };
}

function createOrganatoTransport(api) {
  const pending = new Map();
  let serial = 0, native = null, idleTimer;
  const release = () => {
    clearTimeout(idleTimer);
    const connection = native;
    native = null;
    connection?.disconnect();
  };
  const releaseWhenIdle = () => {
    clearTimeout(idleTimer);
    if (!pending.size) idleTimer = setTimeout(release, 250);
  };
  const connect = () => {
    clearTimeout(idleTimer);
    if (native) return native;
    const connection = api.runtime.connectNative(NATIVE_HOST);
    native = connection;
    connection.onMessage.addListener(message => {
      if (native !== connection) return;
      const request = pending.get(message?.id);
      if (!request) return;
      if (message.type === 'organato-cache') { request.progress?.(message.value); return; }
      if (message.type === 'organato-progress') { request.progress?.(message.stage); return; }
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.ok) request.resolve(message.value);
      else { const error = new Error(message.error); if (message.status !== undefined) error.status = message.status; if (message.code !== undefined) error.code = message.code; request.reject(error); }
      releaseWhenIdle();
    });
    connection.onDisconnect.addListener(() => {
      void api.runtime.lastError;
      if (native !== connection) return;
      native = null;
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('Organato helper disconnected.')); }
      pending.clear();
    });
    return connection;
  };
  const ask = (owner, type, values, progress, timeoutMs) => new Promise((resolve, reject) => {
    const id = `organato_${++serial}`;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Organato timed out. Try again.')); releaseWhenIdle(); }, timeoutMs);
    pending.set(id, { owner, resolve, reject, timer, progress });
    try { connect().postMessage({ type, id, ...values }); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); releaseWhenIdle(); }
  });
  const close = owner => {
    for (const [id, request] of pending) {
      if (request.owner !== owner) continue;
      clearTimeout(request.timer);
      pending.delete(id);
      request.reject(new Error('Closed'));
    }
    if (!pending.size) release();
  };
  return { ask, close };
}

// The host rejects a chat whose history has any entry over 100,000 characters.
// Keep the end of a long entry, where a reply's conclusion usually is.
// The page a Send shared, ignoring the in-page fragment.
const sameDocument = (shown, current) => {
  try { const a = new URL(shown), b = new URL(current); a.hash = b.hash = ''; return a.href === b.href; } catch { return false; }
};
// The extension page, without query or fragment, that a non-incognito port came from.
const ownPage = (api, port) => {
  if (!port.sender || port.sender.id !== api.runtime.id || port.sender.tab?.incognito) return undefined;
  try { const url = new URL(port.sender.url); url.hash = ''; url.search = ''; return url.href; } catch { return undefined; }
};
const pageIdentity = value => {
  try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return undefined; url.hash = ''; return url.href; } catch { return undefined; }
};
// Below newtab.js REQUEST_TIMEOUT_MS (65 s), leaving time to post the fallback view.
const NEWTAB_ORGANATO_BUDGET_MS = 60_000;
const HISTORY_ENTRY_LIMIT = 100_000;
const HISTORY_TRUNCATED = '[Earlier part of this message truncated.]\n';
export function capHistoryEntry(item) {
  if (typeof item?.content !== 'string' || item.content.length <= HISTORY_ENTRY_LIMIT) return item;
  return { ...item, content: HISTORY_TRUNCATED + item.content.slice(-(HISTORY_ENTRY_LIMIT - HISTORY_TRUNCATED.length)) };
}

export const WARM_LIFETIME_MS = 120_000;
export const WARM_HANDOFF_MS = 10_000;
export const WARM_RETRY_MS = 30_000;

// Starts one local helper and reads its model catalog while someone writes a New
// Tab question. Only the chat page that replaces one of those New Tabs can take it
// over. It holds no chat and no page data, and an unclaimed helper always exits.
function createAskWarmer(api) {
  let warm = null, retryAt = 0;
  const owners = new Map(); // Each New Tab that selected Ask, with its open port or null while it navigates.
  let handoffTimer;
  const release = () => {
    const helper = warm;
    warm = null;
    clearTimeout(handoffTimer);
    clearTimeout(helper?.timer);
    owners.clear();
    try { helper?.native.disconnect(); } catch { /* It already exited. */ }
  };
  const releaseAfterHandoff = () => {
    clearTimeout(handoffTimer);
    if (warm && ![...owners.values()].some(Boolean)) handoffTimer = setTimeout(release, WARM_HANDOFF_MS);
  };
  const start = () => {
    if (warm || Date.now() < retryAt) return;
    let native;
    try { native = api.runtime.connectNative(NATIVE_HOST); }
    catch { retryAt = Date.now() + WARM_RETRY_MS; return; }
    const helper = { native, status: null, timer: setTimeout(() => { if (warm === helper) release(); }, WARM_LIFETIME_MS) };
    warm = helper;
    const failed = () => {
      if (warm !== helper) return;
      retryAt = Date.now() + WARM_RETRY_MS;
      release();
    };
    native.onMessage.addListener(message => {
      if (warm !== helper) return;
      if (message?.type === 'status' && Array.isArray(message.providers)) helper.status = message;
      else if (message?.type === 'error') failed();
    });
    native.onDisconnect.addListener(() => {
      if (warm !== helper) return;
      void api.runtime.lastError;
      failed();
    });
    try { native.postMessage({ type: 'init' }); } catch { failed(); }
  };
  api.runtime.onConnect.addListener(port => {
    if (port.name !== 'breezer-ask') return;
    const { tab, frameId, documentLifecycle } = port.sender ?? {};
    if (frameId !== 0 || !Number.isInteger(tab?.id) || (documentLifecycle !== undefined && documentLifecycle !== 'active')
        || ownPage(api, port) !== api.runtime.getURL('newtab.html')) return;
    let open = true;
    port.onMessage.addListener(message => {
      void (async () => {
        if (message?.type !== 'prewarm' || !open) return;
        const [experiments, current] = await Promise.all([readExperiments(api), api.tabs.get(tab.id)]);
        if (!open || !experiments.newTabComposer || current?.active !== true || current.incognito) return;
        owners.set(tab.id, port);
        clearTimeout(handoffTimer);
        start();
        if (!warm) owners.delete(tab.id);
      })().catch(() => {});
    });
    port.onDisconnect.addListener(() => {
      open = false;
      if (owners.get(tab.id) !== port) return;
      owners.set(tab.id, null);
      releaseAfterHandoff();
    });
  });
  return {
    take(tabId) {
      if (!warm || !owners.has(tabId)) return null;
      const helper = warm;
      warm = null;
      clearTimeout(handoffTimer);
      clearTimeout(helper.timer);
      owners.clear();
      return helper;
    },
    tabClosed(tabId) {
      if (!owners.delete(tabId)) return;
      if (owners.size) releaseAfterHandoff(); else release();
    },
  };
}

function installCommands(api, toggleAssistant) {
  api.commands.onCommand.addListener((command, tab) => {
    if (command === 'toggle-breezer-ai') { toggleAssistant?.(tab); return; }
    const space = /^space-([1-4])$/.exec(command);
    if (!space && command !== 'switch-tabs' && command !== 'switch-tabs-reverse') return;
    void (async () => {
      const current = tab?.windowId !== undefined ? tab
        : (await api.tabs.query({ active: true, currentWindow: true }))[0];
      if (current?.windowId === undefined || current.incognito) return;
      await api.runtime.sendMessage(space ? {
        type: 'breezer.workspace.space', windowId: current.windowId, index: Number(space[1]) - 1,
      } : {
        type: 'breezer.workspace.switch-tabs', windowId: current.windowId, reverse: command === 'switch-tabs-reverse',
      });
    })().catch(() => {});
  });
}

export function installBackground(api) {
  installTranslation(api);
  if (api.contextMenus?.onClicked && api.runtime.onInstalled) {
    registerPageCapture(api);
    registerReadingTools(api);
    registerLinkActions(api);
    registerLinkRouting(api);
    registerMediaTools(api);
    registerMouseGestures(api);
    registerMeetingCalendar(api);
    registerPrFolders(api);
    registerSiteControls(api);
  }
  installTabCostMonitor(api);
  installWorkspaceSync(api);
  void installNativeAddressExperiments(api);
  installUsage(api);
  const organato = createOrganatoTransport(api);
  const dashboardCache = createDashboardCache();
  const cacheOwner = {};
  installReleaseNotes(api);
  if (HAS_APP_UPDATER) api.runtime.onConnect.addListener(port => {
    if (port.name !== 'breezer-updates' || ownPage(api, port) !== api.runtime.getURL('workspace.html')) return;
    const pending = new Map();
    let native = null, idleTimer, closed = false, candidate = false, installing = false;
    const release = () => {
      clearTimeout(idleTimer);
      const connection = native; native = null;
      try { connection?.disconnect(); } catch {}
    };
    const releaseWhenIdle = () => {
      clearTimeout(idleTimer);
      if (!pending.size && !candidate && !installing) idleTimer = setTimeout(release, 250);
    };
    const connect = () => {
      clearTimeout(idleTimer);
      if (native) return native;
      const connection = api.runtime.connectNative(NATIVE_HOST);
      native = connection;
      connection.onMessage.addListener(message => {
        if (closed || native !== connection || message?.type !== 'update-result' || !pending.has(message.id)) return;
        const type = pending.get(message.id); pending.delete(message.id);
        if (message.ok) {
          if (type === 'update-check') candidate = message.value?.available === true;
          if (type === 'update-install' && message.value?.installing === true) { candidate = false; installing = true; }
          if (type === 'update-status' && ['installed', 'failed'].includes(message.value?.phase)) installing = false;
        }
        try { port.postMessage(message); } catch {}
        releaseWhenIdle();
      });
      connection.onDisconnect.addListener(() => {
        void api.runtime.lastError;
        if (closed || native !== connection) return;
        native = null;
        try { port.disconnect(); } catch {}
      });
      return connection;
    };
    port.onMessage.addListener(message => {
      if (closed || !['update-check', 'update-install', 'update-status'].includes(message?.type)
          || typeof message.id !== 'string' || message.id.length >= 100 || pending.has(message.id)) return;
      pending.set(message.id, message.type);
      try { connect().postMessage({ type: message.type, id: message.id }); }
      catch { try { port.disconnect(); } catch {} }
    });
    port.onDisconnect.addListener(() => { closed = true; pending.clear(); release(); });
  });
  // Settings changes bump this, so an answer started before them is never saved.
  let newTabViewGeneration = 0;
  const serveOrganato = port => {
    if (!['breezer-newtab', 'breezer-organato-settings'].includes(port.name)) return;
    const settings = port.name === 'breezer-organato-settings';
    if (settings && !HAS_NATIVE_HELPER) return;
    if (ownPage(api, port) !== api.runtime.getURL(settings ? 'workspace.html' : 'newtab.html')) return;
    let closed = false, revision = 0, readerController;
    const ask = (type, values = {}, progress, timeoutMs = settings ? 90000 : 65000) => closed
      ? Promise.reject(new Error('Closed'))
      : organato.ask(port, type, values, progress, timeoutMs);
    const remember = value => { if (value && typeof value === 'object') void saveOrganatoSwitches(api, value); return value; };
    port.onMessage.addListener(message => {
      void (async () => {
        if (closed || typeof message?.id !== 'string' || message.id.length > 100) return;
        if (!settings) { readerController?.abort(); readerController = new AbortController(); }
        const readerSignal = readerController?.signal;
        const requestRevision = settings ? revision : ++revision;
        let value;
        if (settings) {
          if (!['view', 'configure'].includes(message.type)) throw new Error('Unknown settings action.');
          const release = message.type === 'configure' ? dashboardCache.hold() : null;
          // Storage calls run in order, so a New Tab opened after this cannot read the old panel.
          if (message.type === 'configure') { newTabViewGeneration++; void forgetNewTabView(api); }
          try { value = remember(await ask(message.type === 'view' ? 'organato-view' : 'organato-configure', { settings: message.settings }, stage => { if (!closed) port.postMessage({ type: 'progress', id: message.id, stage }); })); } finally { release?.(); }
        } else {
          if (!['view', 'refresh'].includes(message.type)) throw new Error('Unknown new-tab action.');
          // The New Tab page gives up after one 65 s deadline, so every Organato
          // stage shares one shorter budget and the fallback still reaches it.
          const deadline = Date.now() + NEWTAB_ORGANATO_BUDGET_MS;
          const remaining = () => Math.max(0, deadline - Date.now());
          // Top Sites and a shared cache read started by another tab are not bound
          // by this budget, so the response waits for them only until it runs out.
          const byDeadline = (promise, onTimeout) => {
            let timer;
            return Promise.race([promise, new Promise((resolve, reject) => {
              timer = setTimeout(() => { try { resolve(onTimeout()); } catch (error) { reject(error); } }, remaining());
            })]).finally(() => clearTimeout(timer));
          };
          // Saved master-off always skips the helper; dashboard-off does so except on refresh.
          // Settings and setup own the saved copy; a new tab only fills it in once
          // (profiles from before it existed), so a slow read never overwrites a newer choice.
          const sites = Promise.resolve().then(() => api.topSites.get()).then(raw => raw.slice(0, 32).filter(site => /^https?:\/\//.test(site.url)));
          // Observe an early failure while retaining the existing config-first error order.
          void sites.catch(() => {});
          const saved = HAS_NATIVE_HELPER ? await loadOrganatoSwitches(api)
            : { enabled: false, dashboardEnabled: await readDashboardPreference(api) };
          if (message.earlySites === true && saved?.dashboardEnabled !== false) {
            void sites.then(topSites => {
              if (!closed && revision === requestRevision) port.postMessage({ type: 'sites', id: message.id, topSites });
            }).catch(() => {});
          }
          let config, answered = false, provisional = false, listAt;
          const generation = newTabViewGeneration;
          const refresh = message.refresh === true || message.type === 'refresh';
          // Paint the last confirmed panel while the helper starts and confirms it.
          if (HAS_NATIVE_HELPER && api.storage?.session && !refresh && saved?.enabled !== false && saved?.dashboardEnabled !== false) {
            void readNewTabView(api).then(last => last && last.dashboardEnabled !== false && sites.then(topSites => {
              if (closed || answered || revision !== requestRevision || generation !== newTabViewGeneration) return;
              provisional = true;
              port.postMessage({ type: 'view', id: message.id, pending: true, topSites, organato: last.organato, dashboardEnabled: last.dashboardEnabled });
            })).catch(() => {});
          }
          const getConfig = () => saved?.enabled === false || (!refresh && saved?.dashboardEnabled === false)
            ? Promise.resolve(saved) : ask('organato-view', { dashboardCache: 1 }, undefined, remaining());
          try { config = await getConfig(); } catch (error) {
            dashboardCache.invalidate();
            answered = true;
            void forgetNewTabView(api);
            const topSites = await byDeadline(sites.catch(() => []), () => []);
            if (!closed) port.postMessage({ type: 'view', id: message.id, topSites, organato: { error: error.message } });
            return;
          }
          if (!saved) remember(config);
          let savedResult = null;
          let valid = () => true;
          const active = () => !closed && revision === requestRevision && valid();
          const applyList = (dashboard, result, cached = false) => {
            const items = result.items.map(item => ({ ...item, dueAt: item.dueAt || item.dueDateLocal, allDay: !item.dueAt && Boolean(item.dueDateLocal) })).filter(item => !['submitted', 'completed'].includes(item.workingStatus)).sort((a, b) => String(a.dueAt || a.dueDateLocal || '9999').localeCompare(String(b.dueAt || b.dueDateLocal || '9999')));
            dashboard.exams = items.filter(item => item.kind !== 'todo' && ['checkpoint', 'both'].includes(item.classification)).slice(0, 200);
            dashboard.assignments = items.filter(item => item.kind === 'work' && ['assignment', 'both'].includes(item.classification)).slice(0, 200);
            dashboard.todos = items.filter(item => item.kind === 'todo').slice(0, 200);
            dashboard.truncated = result.truncated;
            dashboard.syncedAt = result.syncedAt;
            dashboard.cached = cached;
          };
          const progress = result => {
            savedResult = result;
            const currentFence = valid;
            void sites.then(topSites => {
              // A confirmed panel already shown is newer than the helper's saved copy.
              if (provisional || answered || !currentFence() || !active() || savedResult !== result || result.fingerprint !== config.fingerprint) return;
              const dashboard = { ...config, exams: [], assignments: [], todos: [] };
              applyList(dashboard, result, true);
              port.postMessage({ type: 'view', id: message.id, pending: true, topSites, organato: dashboard, dashboardEnabled: config.dashboardEnabled });
            }).catch(() => {});
          };
          const loadList = async () => {
            for (let attempt = 0; ; attempt++) {
              const fingerprint = config.cacheCapability === 1 && /^[a-f0-9]{64}$/.test(config.fingerprint || '') ? config.fingerprint : null;
              if (!fingerprint) {
                dashboardCache.invalidate();
                return { value: await ask('organato-list', { refresh }, undefined, remaining()) };
              }
              try {
                const loading = dashboardCache.load({ fingerprint, refresh: refresh && attempt === 0, onCached: progress, active, signal: readerSignal, fetch: async onCached => {
                  const result = await organato.ask(cacheOwner, 'organato-list', { refresh, dashboardIdentity: fingerprint }, onCached, remaining());
                  if (result?.fingerprint !== fingerprint) { const error = new Error('Organato context changed.'); error.code = 'DASHBOARD_CHANGED'; throw error; }
                  return result;
                } });
                valid = dashboardCache.fence();
                return await loading;
              } catch (error) {
                if (error.code !== 'DASHBOARD_CHANGED' || attempt || closed) throw error;
                config = await getConfig();
                if (config.enabled === false || !config.connected || !config.dashboardEnabled) throw error;
              }
            }
          };
          const list = config.enabled !== false && config.connected && config.dashboardEnabled ? loadList() : null;
          valid = dashboardCache.fence();
          if (!list) { dashboardCache.invalidate(); valid = dashboardCache.fence(); }
          // Sites errors retain priority, even if the concurrent list fails first.
          void list?.catch(() => {});
          const topSites = await byDeadline(sites, () => []);
          // Off carries no account state or items, so nothing stale can be drawn.
          const dashboard = config.enabled === false ? { enabled: false } : { ...config, exams: [], assignments: [], todos: [] };
          if (list) {
            try {
              const loaded = await byDeadline(list, () => { throw new Error('Organato timed out. Try again.'); });
              const result = loaded.value;
              listAt = loaded.updatedAt;
              if (loaded.stale) { dashboard.stale = true; dashboard.updatedAt = loaded.updatedAt; dashboard.error = loaded.error; }
              if (!active()) throw Object.assign(new Error('Organato dashboard context changed.'), { code: 'DASHBOARD_CHANGED' });
              applyList(dashboard, result, loaded.saved === true);
            } catch (error) { savedResult = null; dashboard.error = error.message; dashboard.exams = []; dashboard.assignments = []; dashboard.todos = []; }
          }
          savedResult = null;
          value = { topSites, organato: config.enabled === false ? { enabled: false } : dashboard, dashboardEnabled: config.dashboardEnabled };
          answered = true;
          // A list from the worker's cache keeps its own age.
          if (HAS_NATIVE_HELPER && revision === requestRevision && generation === newTabViewGeneration) await rememberNewTabView(api, value, listAt);
        }
        if (!closed && revision === requestRevision) port.postMessage(settings ? { id: message.id, ok: true, value } : { type: 'view', id: message.id, ...value });
      })().catch(error => {
        if (!settings) void forgetNewTabView(api);
        if (!closed) { try { port.postMessage(settings ? { id: message.id, ok: false, error: error.message } : { type: 'view', id: message.id, topSites: [], organato: { error: error.message } }); } catch {} }
      });
    });
    port.onDisconnect.addListener(() => { closed = true; readerController?.abort(); organato.close(port); });
  };
  api.runtime.onConnect.addListener(serveOrganato);
  // Fill the saved panel when the browser starts, so the first New Tab need not
  // wait for the helper either. It runs the same request a New Tab makes.
  let warming = null;
  const warmNewTabView = () => warming ||= (async () => {
    if (!HAS_NATIVE_HELPER || !api.storage?.session || await readNewTabView(api)) return;
    const saved = await loadOrganatoSwitches(api);
    if (saved?.enabled === false || saved?.dashboardEnabled === false) return;
    await new Promise(resolve => {
      const messages = event(), disconnects = event();
      const port = { name: 'breezer-newtab', sender: { id: api.runtime.id, url: api.runtime.getURL('newtab.html') },
        onMessage: messages, onDisconnect: disconnects,
        postMessage: message => { if (message?.type === 'view' && !message.pending) { disconnects.emit(); resolve(); } } };
      serveOrganato(port);
      messages.emit({ type: 'view', id: 'startup' });
    });
  })().catch(() => {}).finally(() => { warming = null; });
  // New Tab formats today's date as soon as it opens. The first date formatter
  // in the extension process loads the locale data (about 20 ms on an M1), and
  // pages share that process, so doing it here keeps it off the first New Tab.
  const warmDateFormatting = () => {
    try { new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(Date.now()); } catch { /* New Tab formats it itself. */ }
  };
  api.runtime.onStartup?.addListener(() => { void warmNewTabView(); warmDateFormatting(); });
  if (!HAS_NATIVE_HELPER) {
    installCommands(api);
    return;
  }
  const askWarmer = createAskWarmer(api);
  const panels = new Set();
  const runs = new Map();
  const replyWrites = new Map();
  const post = (port, message) => { try { port.postMessage(message); } catch { /* The panel may close during a request. */ } };
  const fullChatKey = tabId => 'chat-tab-' + tabId;
  // A New Tab question has its own conversation, even when one tab asks several.
  const runKey = panel => !panel.fullChat ? panel.windowId
    : panel.conversation ? 'chat-' + panel.conversation : fullChatKey(panel.tabId);
  const runFor = panel => runs.get(runKey(panel));
  const controlRun = () => [...runs.values()].find(run => run.control);
  const current = run => runs.get(run.key) === run;
  const replyKey = windowId => PENDING_REPLY_PREFIX + windowId;
  const writeReply = (windowId, write) => {
    if (windowId === undefined || !api.storage.session) return;
    const pending = (replyWrites.get(windowId) || Promise.resolve()).then(() => write(replyKey(windowId))).catch(() => {});
    replyWrites.set(windowId, pending);
    void pending.then(() => { if (replyWrites.get(windowId) === pending) replyWrites.delete(windowId); });
    return pending;
  };
  const releaseNative = panel => {
    const native = panel.native;
    panel.native = null;
    try { native?.disconnect(); } catch {}
    panel.releaseCache?.();
    panel.releaseCache = null;
  };
  const turnState = run => ({
    type: 'turn-state', id: run.id, user: run.user, text: run.text,
    browserTask: run.browserTask, stats: run.statsSummary,
  });
  // Save the turn even when its page has closed. A page that opens the chat again
  // replaces an unread reply with the restored one, including its error details.
  const saveEndedRun = (run, terminal) => {
    if (!run.archive || !run.conversation) return;
    const { name, theme, colorMode, html } = terminal.themeProposal ?? {};
    const citations = terminal.citations ?? run.tabSources?.map(({ sourceId, title, url, status }) => ({ sourceId, title, url, status }));
    const reply = {
      id: `${run.id}-reply`, role: 'assistant', unread: true,
      ...(run.user.recallOSOnly ? { recallOSOnly: true } : {}),
      text: run.text || (terminal.type === 'error' ? 'The reply ended before it finished.' : terminal.cancelled ? 'Stopped.'
        : terminal.themeProposal ? 'Theme ready to preview.' : terminal.generatedImage ? 'Image created.'
          : run.statsSummary ? 'Browser stats measured.' : terminal.previews ? 'Source previews' : 'The provider returned no response.'),
      ...(run.statsSummary ? { stats: run.statsSummary } : {}),
      ...(terminal.previews ? { previews: terminal.previews } : {}),
      ...(citations ? { citations } : {}),
      ...(terminal.generatedImage ? { generatedImage: terminal.generatedImage } : {}),
      ...(terminal.themeProposal ? { themeProposal: { name, theme, colorMode, ...(html === undefined ? {} : { html }), ...(terminal.themeImage ? { image: terminal.themeImage } : {}) } } : {}),
    };
    return saveChatTurn(api, { id: run.conversation, epoch: run.epoch, user: run.user, reply }).catch(() => {});
  };
  const endRun = (run, terminal) => {
    runs.delete(run.key);
    clearTimeout(run.previewTimer);
    void run.agent?.stop();
    run.search?.controller.abort();
    let saved;
    if (!run.control) {
      // Keep a completed turn until the panel confirms its transcript was saved.
      const index = terminal.themeProposal?.imageAttachment;
      const value = { ...turnState(run), terminal };
      if (index) value.themeImage = run.themeImages[index - 1].image;
      saved = writeReply(run.key, key => api.storage.session.set({ [key]: value }));
      void saveEndedRun(run, { ...terminal, ...(value.themeImage ? { themeImage: value.themeImage } : {}) });
      if (index && run.reader !== run.panel) terminal = { ...terminal, themeImage: value.themeImage };
    }
    if (run.reader) post(run.reader.port, terminal);
    if (run.panel.closed) {
      if (saved) void saved.then(() => releaseNative(run.panel));
      else releaseNative(run.panel);
    }
  };
  // External agent connections own separate, explicitly granted tab sessions.
  const agents = installAgentControl(api, NATIVE_HOST);
  api.debugger.onEvent.addListener((...args) => agents.debuggerEvent(...args));
  api.debugger.onDetach.addListener(source => agents.detached(source));

  const tools = new BrowserTools(api, (id, reason) => {
    for (const panel of panels) post(panel.port, { type: 'activity', id, active: false, label: '' });
    const run = controlRun();
    if (run?.session?.id === id) void cancel(run, reason || 'Browser control stopped.', 'browser-control');
  }, undefined, true);
  installSavedChats(api, () => {
    // Pages showing a chat start over themselves. Replies no page is reading stop here.
    for (const run of [...runs.values()]) {
      if (run.reader || run.control) continue;
      const { key } = run;
      void cancel(run);
      void writeReply(key, storageKey => api.storage.session.remove(storageKey));
    }
  });
  const contextMemory = installContextBackground(api, {
    isPermitted(tab) {
      try { return tab?.incognito === false && tools.grants.get(tab.id) === new URL(tab.url).origin; }
      catch { return false; }
    },
  });
  const cancel = async (run, reason, source) => {
    if (!run || !current(run)) return;
    try { run.panel.native?.postMessage({ type: 'cancel', id: run.id }); } catch { /* Native host already exited. */ }
    endRun(run, reason
      ? { type: 'error', id: run.id, error: reason, ...(source ? { source } : {}) }
      : { type: 'complete', id: run.id, cancelled: true });
    await tools.stop(run.session);
  };
  api.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes[CONTROL_ENABLED_KEY]?.newValue === false) {
      void cancel(controlRun(), CONTROL_DISABLED, 'browser-control');
    }
  });
  const ensureActive = run => {
    if (!current(run)) throw new Error('Request stopped.');
  };
  // Serialize captures with input. Never send a frame to the native host,
  // the chat archive, or a different reader after cancellation.
  const preview = async run => {
    if (!current(run) || !run.reader?.visible || run.capturing) return;
    clearTimeout(run.previewTimer);
    run.capturing = true;
    let frame;
    try {
      if (run.agent) frame = await run.agent.preview();
      else {
        const session = run.session;
        const work = session.queue.then(() => tools.preview(session));
        session.queue = work.catch(() => {});
        frame = await work;
      }
    } catch { /* Hide an unsafe frame or a page in transition. */ }
    run.capturing = false;
    if (!current(run) || !run.reader?.visible) return;
    post(run.reader.port, { type: 'browser-preview', id: run.id, ...frame });
    run.previewTimer = setTimeout(() => void preview(run), 1000);
    run.previewTimer.unref?.();
  };
  const runSearch = async (run, kind, args) => {
    const search = run.search;
    if (!search || search.requests >= 3) throw new Error('Web search is off or has reached its three-search limit for this reply.');
    if (run.reader) post(run.reader.port, { type: 'activity', id: run.id, active: true, label: kind === 'image' ? 'Finding images' : 'Looking up sources' });
    const query = publicSearchQuery(args?.query);
    if (search.automatic) automaticQuery(search.automatic, query, search.results);
    search.requests++;
    const progress = label => {
      if (!current(run) || !run.reader) return;
      const sites = new Map();
      for (const item of search.results) {
        const site = (item.site || new URL(item.url).hostname).replace(/^www\./, '');
        if (!sites.has(site)) sites.set(site, { site, icon: item.icon });
      }
      const queries = [...search.lookups.values()].map(lookup => lookup.query);
      post(run.reader.port, { type: 'search-progress', id: run.id, query, queries, label, sites: [...sites.values()] });
    };
    const lookupKey = JSON.stringify([kind, query.toLowerCase(), args?.freshness ?? '']);
    let lookup = search.lookups.get(lookupKey);
    if (!lookup) {
      lookup = { kind, query, available: false, images: [] };
      search.lookups.set(lookupKey, lookup);
    }
    progress('Searching');
    let results;
    try {
      results = await searchPublicWeb({
        key: search.key, kind, query, freshness: args?.freshness, signal: search.controller.signal,
        onFallback: provider => progress('Searching ' + provider + '…'),
      });
    } finally {
      if (!results?.length) progress('No results');
      lookup.available ||= Boolean(results?.some(result => result.scope !== 'encyclopedia'));
    }
    ensureActive(run);
    const sources = results.map(result => {
      let source = search.results.find(item => item.url === result.url &&
        item.kind === result.kind && item.text === result.text && item.title === result.title);
      if (!source) {
        source = { ...result, sourceId: `W${search.results.length + 1}` };
        search.results.push(source);
      }
      return source;
    });
    if (sources.length) progress(sources.every(source => source.scope === 'encyclopedia') ? 'Wikipedia only' : 'Results');
    if (kind === 'image' && sources.length) lookup.images = sources;
    return { results: sources.map(({ image, icon, ...reference }) => reference) };
  };
  const stagePreview = (run, args) => {
    const source = (run.search?.results ?? run.tabSources)?.find(item => item.sourceId === args?.sourceId && typeof item.text === 'string');
    if (!source || source.kind === 'image') throw new Error('Use an available web result or selected tab ID from this request. Image results appear in the gallery.');
    run.previews ??= new Map();
    if (run.previews.size >= 3 && !run.previews.has(source.sourceId)) throw new Error('This reply already has three previews.');
    const { text } = sourceExcerpt(source.text, args.focus);
    run.previews.set(source.sourceId, { title: source.title, url: source.url, kind: source.kind ?? 'tab', text,
      ...(source.site ? { site: source.site } : {}) });
    return { staged: source.sourceId };
  };
  const publishMetadata = async (windowId, expectedTabId) => {
    for (const panel of panels) {
      if (panel.fullChat || panel.closed || !panel.visible || panel.windowId === undefined || (windowId !== undefined && panel.windowId !== windowId)) continue;
      const revision = ++panel.metadataRevision;
      const [tab] = await api.tabs.query({ active: true, windowId: panel.windowId });
      if (!tab || panel.closed || !panel.visible || panel.metadataRevision !== revision || (expectedTabId !== undefined && tab.id !== expectedTabId)) continue;
      post(panel.port, { type: 'context', context: { url: tab.url || '', title: tab.title || '', tabId: tab.id } });
    }
  };
  // Display names only, local to this worker. Never replay auth or tool permissions.
  let modelPreview = null;
  const publishCatalog = (panel, native, message) => {
    const labels = modelProviders(message.providers)
      .filter(provider => provider.available && provider.authenticated)
      .flatMap(provider => provider.models.map(model =>
        (typeof model.label === 'string' && model.label || model.id).slice(0, 100)))
      .slice(0, 24);
    modelPreview = labels.length ? { labels, created: Date.now() } : null;
    // Live status can auto-send a New Tab draft. Restore any existing turn first.
    const deliver = () => {
      if (!panel.closed && panel.native === native) post(panel.port, message);
    };
    if (panel.restoring) void panel.ready.then(deliver, () => {});
    else deliver();
  };
  const connectNative = (panel, warmed) => {
    if (panel.native) return panel.native;
    const release = dashboardCache.hold();
    let native;
    try { native = warmed ?? api.runtime.connectNative(NATIVE_HOST); } catch (error) { release(); throw error; }
    panel.releaseCache = release;
    panel.native = native;
    native.onMessage.addListener(message => {
      if (panel.native !== native || !message || typeof message !== 'object') return;
      if (message.type === 'status') { publishCatalog(panel, native, message); return; }
      const run = runFor(panel);
      const ownsRun = run?.panel === panel;
      if (message.type === 'error' && !message.id) {
        modelPreview = null;
        if (ownsRun) void cancel(run, message.error);
        else if (run?.reader !== panel) post(panel.port, message);
        return;
      }
      if (!ownsRun || message.id !== run.id) return;
      if (message.type === 'tool') {
        void (async () => {
          const response = { type: 'toolResult', id: run.id, requestId: message.requestId };
          try {
            ensureActive(run);
            if (typeof message.requestId !== 'string' || message.requestId.length > 200) throw new Error('Invalid browser tool request.');
            if (run.agent) {
              const labels = {
                agent_new_tab: 'Opening a tab', agent_navigate: 'Loading a page', agent_switch_tab: 'Switching tabs',
                agent_click: 'Clicking a control', agent_drag: 'Dragging', agent_type: 'Typing', agent_form_input: 'Filling a field',
                agent_scroll: 'Scrolling', agent_wait_for: 'Waiting for the page', agent_close_tab: 'Closing a tab',
              };
              post(panel.port, { type: 'activity', id: run.id, active: true, label: labels[message.name] || 'Reading the page' });
              response.result = await run.agent.execute(message.name, message.args || {});
              ensureActive(run);
              post(panel.port, { type: 'activity', id: run.id, active: true, label: 'Reviewing the page' });
              void preview(run);
            } else if (['web_search', 'news_search', 'image_search'].includes(message.name)) {
              response.result = await runSearch(run, message.name.split('_')[0], message.args);
            } else if (message.name === 'preview_source') {
              response.result = stagePreview(run, message.args);
            } else if (message.name === 'find_in_tabs') {
              const { phrase } = message.args || {};
              if (!run.tabSources || typeof phrase !== 'string' || !phrase.trim() || phrase.length > 120) throw new Error('Enter a phrase to search the selected tabs.');
              response.result = { matches: run.tabSources.flatMap(source => {
                if (source.status !== 'available') return [];
                const { text, match } = sourceExcerpt(source.text, phrase);
                return match ? [{ sourceId: source.sourceId, text }] : [];
              }) };
            } else if (message.name === 'browser_stats') {
              if (run.browserTask !== 'stats') throw new Error('Browser stats are off for this request.');
              response.result = run.stats;
            } else if (message.name === 'browser_propose_theme') {
              if (run.browserTask !== 'theme') throw new Error('Theme design is off for this request.');
              const { name, theme, colorMode, html, imageAttachment } = message.args || {};
              if (typeof name !== 'string' || !name.trim() || name.length > 48 || typeof theme !== 'string' ||
                  !/^#[0-9a-f]{6}$/i.test(theme) || !['system', 'light', 'dark'].includes(colorMode) ||
                  (html !== undefined && (typeof html !== 'string' || html.length > 40000))) {
                throw new Error('Provide a name, hex color, color mode, and optional HTML of up to 40,000 characters.');
              }
              if (imageAttachment !== undefined && (!Number.isInteger(imageAttachment) || imageAttachment < 1 || imageAttachment > run.themeImages.length)) {
                throw new Error('Choose an image from the latest image attachments.');
              }
              run.themeProposal = { name, theme, colorMode, ...(html === undefined ? {} : { html }), ...(imageAttachment === undefined ? {} : { imageAttachment }) };
              response.result = { staged: true, name, applied: false };
            } else if (message.name === 'browser_snapshot' && !run.control && run.includeContext && run.tab) response.result = await tools.snapshot(run.tab, null, true, () => current(run), run.origin);
            else {
              if (!run.session || !run.control) throw new Error('Browser control is off. Enable it before sending a request.');
              response.result = await tools.execute(run.session, message.name, message.args);
              void preview(run);
            }
            ensureActive(run);
          } catch (error) { response.error = error.message; }
          if (current(run)) { try { native.postMessage(response); } catch {} }
        })();
      } else if (message.type === 'delta' && typeof message.text === 'string') {
        if (!run.control) run.text += message.text;
        if (run.reader) post(run.reader.port, message);
      } else if (message.type === 'replace' && typeof message.text === 'string' && Number.isInteger(message.remove) && message.remove >= 0) {
        // The provider's final output differs from the text it streamed for this step.
        if (!run.control) run.text = run.text.slice(0, Math.max(0, run.text.length - message.remove)) + message.text;
        if (run.reader) post(run.reader.port, message);
      } else if (message.type === 'complete' || message.type === 'error') {
        let terminal = message;
        if (message.generatedImage !== undefined && (run.browserTask !== 'image' || !validGeneratedImage(message.generatedImage))) {
          const { generatedImage, ...ordinaryResponse } = message;
          terminal = ordinaryResponse;
        }
        if (message.type === 'complete' && !message.cancelled) {
          const previews = [...(run.previews?.values() ?? [])];
          if (run.search?.results.length) {
            terminal = { ...terminal, citations: run.search.results.map(({ sourceId, title, url, site, kind }) =>
              ({ sourceId, title, url, ...(site ? { site } : {}), ...(kind === 'image' ? { kind } : {}) })) };
          }
          if (run.search) {
            const gallery = new Map();
            const lookups = [...run.search.lookups.values()];
            // Take one image per query at each rank so every subject has room.
            for (let rank = 0; rank < 6; rank++) {
              for (const lookup of lookups) {
                const image = lookup.images[rank];
                if (image) gallery.set(image.url, image);
              }
            }
            previews.push(...[...gallery.values()].slice(0, 6));
            for (const { kind, query, available } of lookups) {
              if (kind !== 'image' && !available) previews.push({ kind: 'search-fallback', searchKind: kind, query });
            }
          }
          if (previews.length) terminal = { ...terminal, previews };
          if (run.themeProposal) terminal = { ...message, themeProposal: run.themeProposal };
          else if (run.browserTask === 'theme') terminal = { type: 'error', id: run.id, source: 'theme', error: 'The model did not create a theme preview. Try again or choose another model.' };
        }
        endRun(run, terminal);
        void tools.stop(run.session);
      }
    });
    native.onDisconnect.addListener(() => {
      if (panel.native !== native) return;
      panel.native = null;
      modelPreview = null;
      panel.releaseCache?.(); panel.releaseCache = null;
      const detail = api.runtime.lastError?.message;
      const error = `Breezer AI could not connect to its local helper. Restart Breezer and reopen the sidebar. If it still cannot connect, reinstall Breezer.${detail ? ` ${detail}` : ''}`;
      const run = runFor(panel);
      if (run?.panel === panel) void cancel(run, error);
      else if (run?.reader !== panel) post(panel.port, { type: 'error', error });
    });
    return native;
  };
  const sendChat = async (panel, message) => {
    if (typeof message.id !== 'string' || message.id.length > 200 || !['codex', 'claude'].includes(message.provider) || typeof message.message !== 'string' || !message.message.trim() || message.message.length > 50000 || typeof message.model !== 'string') throw new Error('Choose a provider and model, then enter a message.');
    if (panel.fullChat && !Number.isInteger(panel.windowId)) throw new Error('Open the chat tab before sending a message.');
    if (panel.fullChat && (message.control || message.includeContext || message.researchSources !== undefined || message.pdfView !== undefined)) {
      throw new Error('Page sharing and browser control are available from the sidebar.');
    }
    const browserTask = message.browserTask;
    if (message.recallOS !== undefined && (browserTask || message.includeContext || message.control
        || message.researchSources !== undefined || message.pdfView !== undefined)) {
      throw new Error('RecallOS profile messages require page sharing and tools to be off.');
    }
    const pdfView = message.pdfView;
    if (pdfView !== undefined && (typeof pdfView !== 'string' || pdfView.length > 2 * 1024 * 1024
        || !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(pdfView)
        || !Number.isInteger(message.tabId) || message.includeContext !== true || message.control === true
        || browserTask !== undefined || message.researchSources !== undefined)) {
      throw new Error('Invalid PDF viewport. Open the PDF and send again.');
    }
    if (browserTask !== undefined && (!['stats', 'theme', 'image', 'search', 'agent'].includes(browserTask) || message.control === true || message.includeContext === true || message.researchSources !== undefined)) throw new Error('This request requires page access and research to be off.');
    if (browserTask === 'search' && message.attachments?.length) throw new Error('Remove the attachments before searching the web.');
    if (browserTask === 'image' && (message.provider !== 'codex' || !/^gpt-/i.test(message.model)
        || message.message.length > 4_000 || message.attachments?.length || message.history?.length)) {
      throw new Error('Image generation requires a GPT model and a text prompt of up to 4,000 characters.');
    }
    if (runFor(panel)) await cancel(runFor(panel));
    const controlling = message.control === true || browserTask === 'agent';
    if (controlling && controlRun()) await cancel(controlRun(), 'Browser control moved to another tab.', 'browser-control');
    if (runFor(panel) || (controlling && controlRun())) throw new Error('A response is already running. Stop it before sending another message.');
    if (panel.closed || !panel.visible) throw new Error('The assistant closed. Reopen it and select sources again.');
    const run = {
      id: message.id, key: runKey(panel), panel, reader: panel, browserTask, control: controlling,
      conversation: panel.conversation, epoch: panel.chatEpoch, archive: panel.fullChat,
      includeContext: message.includeContext === true || message.control === true, session: null, tab: null, text: '',
      user: { id: message.id, role: 'user', text: message.message, attachments: message.attachments, contextTitle: message.contextTitle,
        ...(message.recallOS !== undefined ? { recallOSOnly: true } : {}) },
    };
    const history = Array.isArray(message.history) ? message.history.slice(-40).map(capHistoryEntry) : [];
    if (browserTask === 'theme') run.themeImages = themeReferenceImages(message.attachments, history);
    runs.set(run.key, run);
    try {
      if (run.control) {
        await tools.requireControl();
        ensureActive(run);
      }
      if (browserTask === 'agent') {
        if (!Number.isInteger(panel.windowId)) throw new Error('Open chat in a regular browser window.');
        const [tab] = await api.tabs.query({ active: true, windowId: panel.windowId });
        ensureActive(run);
        if (tab?.incognito !== false || tab.windowId !== panel.windowId ||
            (panel.fullChat && (tab.id !== panel.tabId || tab.url !== api.runtime.getURL(FULL_CHAT_PATH) || tab.pendingUrl))) {
          throw new Error('Start browser control from a visible chat in a regular window.');
        }
        run.agent = agents.startChat(panel.windowId, () => {
          if (current(run)) void cancel(run, 'Browser control stopped.', 'browser-control');
        });
      }
      let context, researchSources;
      const autoSearch = message.autoSearch === true && !browserTask && !run.includeContext &&
        !message.recallOS && !message.attachments?.length && !message.researchSources;
      if (browserTask === 'search' || autoSearch) {
        const key = (await api.storage.local.get(SEARCH_KEY))[SEARCH_KEY];
        ensureActive(run);
        run.search = { automatic: autoSearch ? message.message : undefined, key: validSearchKey(key) ? key : undefined, requests: 0, controller: new AbortController(), results: [], lookups: new Map() };
      }
      if (browserTask === 'stats') {
        let windowId = panel.windowId;
        if (panel.fullChat) {
          const tab = await api.tabs.get(panel.tabId);
          ensureActive(run);
          if (tab?.incognito || tab?.url !== api.runtime.getURL(FULL_CHAT_PATH) ||
              (tab.pendingUrl && tab.pendingUrl !== tab.url)) throw new Error('The chat tab is no longer open.');
          windowId = tab.windowId;
        }
        run.stats = await readBrowserStats(api, windowId);
        ensureActive(run);
        const { windowTabCount, totalTabCount, browserMemory, systemMemory } = run.stats;
        run.statsSummary = { windowTabCount, totalTabCount, browserMemory, systemMemory };
        if (run.reader) post(run.reader.port, { type: 'browser-stats', id: run.id, stats: run.statsSummary });
      }
      if (message.researchSources !== undefined) {
        if (message.control || message.includeContext) throw new Error('Research sources do not authorize browser control or active-page sharing.');
        const draft = panel.researchDraft;
        if (draft?.id !== run.id) throw new Error('Source selection expired. Select tabs and send again.');
        run.research = draft;
        researchSources = await prepareResearch(api, message.researchSources, draft, panel.windowId);
        ensureActive(run);
        if (draft.invalidated) throw new Error('A source changed during capture. Select sources and send again.');
        if (!researchSources.some(source => source.status === 'available' && source.text)) throw new Error('No source text is available. Select loaded tabs and try again.');
        run.tabSources = researchSources;
        run.user.sourceMetadata = researchSources.map(({ text, ...source }) => source);
      }
      if (pdfView) {
        const [active] = await api.tabs.query({ active: true, windowId: panel.windowId });
        ensureActive(run);
        if (active?.id !== message.tabId || active.incognito !== false) {
          throw new Error('The active PDF tab changed before sending.');
        }
        // The PDF must still be the document the page chip showed, local files included.
        if (!sameDocument(message.pageUrl, active.url)) throw new Error('The page changed before it could be shared. Send again from the page you want to share.');
        context = { kind: 'pdf-view', screenshot: pdfView };
      } else if (run.includeContext) {
        const query = { active: true, ...(panel.windowId === undefined ? { currentWindow: true } : { windowId: panel.windowId }) };
        const [selected] = await api.tabs.query(query);
        const hasChip = Number.isInteger(message.tabId);
        const expectedId = hasChip ? message.tabId : selected?.id;
        const shownPage = pageIdentity(hasChip ? message.pageUrl : selected?.url);
        const checkSelection = tab => {
          ensureActive(run);
          if (tab?.id !== expectedId) throw new Error('The active page changed before it could be shared. Send again from the page you want to share.');
          if (!shownPage || shownPage !== pageIdentity(tab?.url)) throw new Error('The page changed before it could be shared. Send again from the page you want to share.');
        };
        // A successful probe can come from another feature's site permission.
        // Commit the grant only for a still-active Send on the selected page.
        checkSelection(selected);
        if (!await tools.probeGrant(selected)) {
          tools.grants.delete(selected.id);
          throw new Error('Open Breezer AI with Cmd+K or its toolbar button on this web page to allow page access.');
        }
        const [tab] = await api.tabs.query(query);
        checkSelection(tab);
        run.tab = tab;
        run.origin = new URL(tab.url).origin;
        ensureActive(run);
        if (run.control) {
          run.session = await tools.start(run.id, tab, () => current(run) && !panel.closed, session => { run.session = session; }, tab);
          ensureActive(run);
          post(panel.port, { type: 'activity', id: run.id, active: true, label: 'Taking action' });
        }
        context = await tools.snapshot(tab, run.session, true, () => current(run), run.control ? undefined : run.origin, tab);
        if (pageIdentity(context.url) !== shownPage) throw new Error('The page changed before it could be shared. Send again from the page you want to share.');
        const [captured] = await api.tabs.query(query);
        checkSelection(captured);
        if (run.session) {
          tools.assertSession(run.session);
          delete run.session.initialUrl;
          delete run.session.initialLoader;
          void preview(run);
        }
        tools.authorize(captured);
        void contextMemory.observeGranted(captured);
      }
      const personal = await readExperiments(api);
      // Sidebar chats are kept only where Recent conversations can reopen them.
      run.archive ||= personal.newTabComposer && personal.newTabRecentChats;
      const profile = applyPersonality({
        name: String(message.profile?.name || '').slice(0, 100),
        context: String(message.profile?.context || '').slice(0, 20_000),
      }, personal);
      profile.context = profile.context.slice(0, 20_000);
      ensureActive(run);
      const native = connectNative(panel);
      native.postMessage({
        type: 'chat', id: run.id, provider: message.provider, model: message.model,
        ...(message.reasoning !== undefined ? { reasoning: message.reasoning } : {}),
        ...(message.provider === 'codex' && message.speed !== undefined ? { speed: message.speed } : {}),
        message: message.message,
        ...(browserTask === 'search' ? {} : { attachments: message.attachments, history, profile }),
        ...(autoSearch ? { autoSearch: true } : {}),
        ...(researchSources ? { researchSources } : {}),
        ...(browserTask ? { browserTask } : {}),
        ...(message.recallOS !== undefined ? { recallOS: message.recallOS } : {}),
        context, includeContext: run.includeContext, control: message.control === true,
      });
      run.submitted = true;
    } catch (error) {
      if (current(run)) {
        releaseNative(panel);
        await cancel(run, error.message, error.source);
      }
    }
  };
  const restoreTurn = async panel => {
    const attach = () => {
      const run = runFor(panel);
      if (!run || run.control) return false;
      run.reader = panel;
      post(panel.port, turnState(run));
      return true;
    };
    if (attach() || !api.storage.session) return;
    const key = replyKey(runKey(panel));
    await replyWrites.get(runKey(panel));
    const saved = (await api.storage.session.get(key).catch(() => ({})))[key];
    if (!panel.closed && !attach() && !runFor(panel) && saved) post(panel.port, saved);
  };
  const hidePanel = (panel, reason) => {
    panel.metadataRevision++;
    panel.visible = false;
    invalidateResearch(panel, undefined, reason);
    const run = runFor(panel);
    if (run?.reader !== panel || !run.control) return;
    if (run.agent && panel.fullChat && !panel.closed) {
      clearTimeout(run.previewTimer);
      post(panel.port, { type: 'browser-preview', id: run.id });
      return;
    }
    void cancel(run, 'Browser control stopped because the chat closed.', 'browser-control');
  };
  const requestModelCatalog = (panel, warm = null) => {
    if (panel.closed) return;
    const native = connectNative(panel, warm?.native);
    if (warm) {
      // Its first catalog request is finished or still on its way.
      if (warm.status) publishCatalog(panel, native, warm.status);
      return;
    }
    try { native.postMessage({ type: 'init' }); }
    catch (error) { releaseNative(panel); throw error; }
  };
  api.runtime.onConnect.addListener(port => {
    if (port.name !== 'breezer-panel') return;
    const sender = port.sender;
    if (sender?.id !== api.runtime.id || sender?.tab?.incognito) return;
    const fullChat = sender.url === api.runtime.getURL(FULL_CHAT_PATH)
      && Number.isInteger(sender.tab?.id) && Number.isInteger(sender.tab.windowId) && sender.frameId === 0;
    if (!fullChat && sender.url !== api.runtime.getURL('panel.html')) return;
    const panel = { port, fullChat, tabId: fullChat ? sender.tab.id : undefined, native: null, closed: false, visible: true, windowId: undefined, metadataRevision: 0, ready: Promise.resolve() };
    panels.add(panel);
    port.onMessage.addListener(message => {
      void (async () => {
        if (!message || typeof message !== 'object' || panel.closed) return;
        if (message.type === 'init') {
          const held = [...panels].some(other => other !== panel && !other.closed && other.conversation === message.conversation && other.tabId !== panel.tabId);
          if (validChatId(message.conversation) && !held) {
            panel.conversation = message.conversation;
            panel.chatEpoch = typeof message.epoch === 'string' ? message.epoch : undefined;
          }
          panel.restoring = true;
          panel.ready = (async () => {
            if (fullChat) {
              panel.windowId = sender.tab.windowId;
              await restoreTurn(panel);
              return;
            }
            const [tab] = await api.tabs.query({ active: true, ...(Number.isInteger(message.windowId) ? { windowId: message.windowId } : { currentWindow: true }) });
            if (panel.closed) return;
            panel.windowId = tab?.windowId ?? message.windowId;
            // Reconnection is not a user gesture. Other features can grant
            // persistent scripting access without authorizing the assistant.
            if (!panel.closed) await restoreTurn(panel);
          })();
          const warm = fullChat && !panel.native && !panel.closed ? askWarmer.take(panel.tabId) : null;
          if (!warm?.status && modelPreview) {
            const age = Date.now() - modelPreview.created;
            if (age >= 0 && age < WARM_LIFETIME_MS) post(port, { type: 'model-preview', labels: modelPreview.labels });
            else modelPreview = null;
          }
          // Overlap provider discovery with page permission checks and history reads.
          try { requestModelCatalog(panel, warm); }
          finally { await panel.ready; panel.restoring = false; }
        } else if (message.type === 'refresh-models') {
          await panel.ready;
          if (Number.isInteger(panel.windowId)) requestModelCatalog(panel);
        } else if (message.type === 'research-begin') {
          if (fullChat) return;
          await panel.ready;
          panel.researchDraft = { id: message.id, selection: researchSelection(message.sources), invalidated: false };
        } else if (message.type === 'recallos-preview') {
          if (!panel.visible || api.extension?.inIncognitoContext || (sender.frameId != null && sender.frameId !== 0)
              || typeof message.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(message.id)) return;
          const request = { type: 'recallos-preview', id: message.id };
          let reply;
          try { reply = await api.runtime.sendNativeMessage(NATIVE_HOST, request); } catch { /* The helper may be unavailable. */ }
          if (!panel.closed && panel.visible) {
            post(port, reply?.type === 'recallos-preview-result' && reply.id === request.id ? reply : {
              ...request, type: 'recallos-preview-result', ok: false, error: 'The Breezer native helper could not open the RecallOS connection.',
            });
          }
        } else if (message.type === 'chat') { await panel.ready; await sendChat(panel, message); }
        else if (message.type === 'visibility') {
          if (message.visible === true) {
            panel.metadataRevision++;
            panel.visible = true;
            const run = runFor(panel);
            if (run?.agent && run.reader === panel) void preview(run);
          }
          else hidePanel(panel, 'Panel closed. Select sources again.');
        }
        else if (message.type === 'cancel') {
          if (panel.researchDraft) panel.researchDraft.invalidated = true;
          const run = runFor(panel);
          if (run?.reader === panel && (!message.id || run.id === message.id)) await cancel(run);
        } else if (message.type === 'turn-saved' || message.type === 'clear-turn') {
          await panel.ready;
          const previous = runKey(panel);
          if (message.type === 'clear-turn' && validChatId(message.conversation)) {
            panel.conversation = message.conversation;
            panel.chatEpoch = typeof message.epoch === 'string' ? message.epoch : undefined;
          }
          await writeReply(previous, async key => {
            if (message.type === 'clear-turn' || (await api.storage.session.get(key))[key]?.id === message.id) await api.storage.session.remove(key);
          });
        } else if (message.type === 'context') {
          await panel.ready;
          await publishMetadata(panel.windowId);
        }
      })().catch(error => post(port, { type: 'error', ...(message?.id ? { id: message.id } : { request: String(message?.type) }), error: error.message }));
    });
    port.onDisconnect.addListener(() => {
      panel.closed = true;
      panels.delete(panel);
      hidePanel(panel, 'Panel closed. Select sources again.');
      const run = runFor(panel);
      if (run?.reader === panel) run.reader = null;
      if (run?.panel !== panel) releaseNative(panel);
    });
  });
  const toggle = tab => {
    if (!tab?.id) return;
    tools.authorize(tab);
    void contextMemory.observeGranted(tab);
    const panel = [...panels].find(item => !item.fullChat && item.windowId === tab.windowId && !item.closed && item.visible);
    if (panel && api.sidePanel.close) {
      const run = runFor(panel);
      if (run?.control) void cancel(run, 'Browser control stopped because the sidebar closed.', 'browser-control');
      void api.sidePanel.close({ windowId: tab.windowId }).catch(error => post(panel.port, { type: 'error', error: error.message }));
    } else {
      // Call open in the user gesture's event stack, before awaiting any work.
      void api.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
  };
  installCommands(api, toggle);
  api.action.onClicked.addListener(toggle);
  api.sidePanel.onClosed?.addListener(info => {
    for (const panel of panels) if (!panel.fullChat && panel.windowId === info.windowId) hidePanel(panel, 'Panel closed. Select source tabs again.');
  });
  api.sidePanel.onOpened?.addListener(info => {
    for (const panel of panels) if (!panel.fullChat && panel.windowId === info.windowId) panel.visible = true;
  });
  api.runtime.onMessage.addListener((message, sender) => {
    const run = controlRun();
    if (message?.type === 'stop-control' && run?.session?.id === message.sessionId && sender.tab?.id === run.session.tab.id) void cancel(run, 'Browser control stopped.');
  });
  const invalidateResearch = (panel, tabId, reason) => {
    if (tabId !== undefined && !panel.researchDraft?.selection.some(source => source.tabId === tabId)) {
      post(panel.port, { type: 'research-invalidated', tabId, reason }); return;
    }
    if (panel.researchDraft) panel.researchDraft.invalidated = true;
    post(panel.port, { type: 'research-invalidated', tabId, reason });
    const run = runFor(panel);
    if (run?.panel === panel && run.research && !run.submitted) void cancel(run, reason);
  };
  api.tabs.onActivated.addListener(info => {
    for (const panel of panels) if (panel.windowId === info.windowId) invalidateResearch(panel, undefined, 'Active tab changed. Select source tabs again.');
    const run = runs.get(info.windowId);
    if (run?.control && !run.agent && info.tabId !== run.tab?.id) void cancel(run, 'Browser control stopped because the active tab changed.', 'browser-control');
    void publishMetadata(info.windowId, info.tabId).catch(() => {});
  });
  api.tabs.onRemoved.addListener(tabId => {
    for (const panel of panels) invalidateResearch(panel, tabId, 'Source closed. Select source tabs again.');
    tools.grants.delete(tabId);
    const run = controlRun();
    if (run?.tab?.id === tabId) void cancel(run, 'Browser control stopped because the tab closed.');
    askWarmer.tabClosed(tabId);
    // Closing a tab ends every question it asked, unless another tab is reading the reply.
    for (const run of [...runs.values()]) {
      if (!run.panel.fullChat || (run.reader ?? run.panel).tabId !== tabId) continue;
      void cancel(run);
      void writeReply(run.key, storageKey => api.storage.session.remove(storageKey));
    }
    const key = fullChatKey(tabId);
    void writeReply(key, async storageKey => {
      const bindingKey = CHAT_ID_PREFIX + 'tab-' + tabId;
      const id = (await api.storage.session.get(bindingKey).catch(() => ({})))?.[bindingKey];
      const reading = [...panels].some(panel => !panel.closed && panel.tabId !== tabId && panel.conversation === id);
      await api.storage.session.remove([storageKey, FULL_CHAT_PREFIX + tabId, bindingKey,
        ...(validChatId(id) && !reading ? [replyKey('chat-' + id)] : [])]);
    });
  });
  api.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url || change.status === 'loading') for (const panel of panels) invalidateResearch(panel, tabId, 'Source navigated or is loading. Select source tabs again.');
    if (tab?.active !== false && (change.url || change.title || change.status === 'complete')) void publishMetadata(tab?.windowId, tabId).catch(() => {});
    if (change.url && tools.grants.has(tabId)) {
      try { if (tools.grants.get(tabId) !== new URL(change.url).origin) tools.grants.delete(tabId); } catch { tools.grants.delete(tabId); }
    }
    const run = controlRun();
    if (run?.session?.tab.id !== tabId) return;
    if (change.url && !isWebURL(change.url)) {
      void cancel(run, 'Browser control stopped because this is not an http or https page.');
    } else if (change.status === 'loading') tools.navigationStarted(run.session);
    else if (change.status === 'complete') void tools.navigationComplete(run.session);
  });
  api.tabs.onDetached?.addListener(tabId => {
    for (const panel of panels) invalidateResearch(panel, tabId, 'Source moved to another window. Select source tabs again.');
  });
  api.windows?.onFocusChanged?.addListener(windowId => {
    // WINDOW_ID_NONE means another app has focus. Input still goes only to the controlled
    // tab, so watching from another app does not end control; another Breezer window does.
    if (windowId === (api.windows.WINDOW_ID_NONE ?? -1)) return;
    for (const panel of panels) if (panel.windowId !== windowId) invalidateResearch(panel, undefined, 'Browser window changed. Select source tabs again.');
    const run = controlRun();
    if (run && run.panel.windowId !== windowId) void cancel(run, 'Browser control stopped because the active window changed.', 'browser-control');
  });
  api.windows?.onRemoved?.addListener(windowId => {
    void cancel(runs.get(windowId));
    void writeReply(windowId, storageKey => api.storage.session.remove(storageKey));
  });
  api.debugger.onDetach.addListener(source => {
    const run = controlRun();
    if (run?.session?.tab.id === source.tabId) void cancel(run, 'Browser control stopped because the debugger detached.');
  });
  api.debugger.onEvent.addListener((source, method, params) => tools.debuggerEvent(source, method, params));
  return { tools, panels, cancel: () => Promise.all([...runs.values()].map(run => cancel(run))) };
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onConnect) installBackground(chrome);
