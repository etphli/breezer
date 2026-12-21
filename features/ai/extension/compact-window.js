// Route and menu actions share one writer for compact window return positions.
export const COMPACT_WINDOW = Object.freeze({ type: 'popup', width: 620, height: 720, focused: true });
export const ORIGINS_KEY = 'compactTabOrigins';
const MAX_ORIGINS = 64;
const web = value => typeof value === 'string' && /^https?:\/\/[^/]/i.test(value);
let pending = Promise.resolve();

// Serialize this module's read/modify/write of the session records.
function serial(task) {
  const run = pending.then(task);
  pending = run.catch(() => {});
  return run;
}

async function readOrigins(api) {
  const saved = await api.storage?.session?.get(ORIGINS_KEY).catch(() => null);
  return Array.isArray(saved?.[ORIGINS_KEY]) ? saved[ORIGINS_KEY] : [];
}

const regular = win => win?.type === 'normal' && win.incognito === false;

// Routed links follow their live source. A detached tab, or a link whose
// source closed, uses the original window and insertion point instead.
export async function compactHome(api, tab) {
  if (!Number.isInteger(tab?.id) || !Number.isInteger(tab.windowId)) return null;
  const origin = (await readOrigins(api)).find(entry => entry.tabId === tab.id && entry.popupId === tab.windowId);
  return resolveHome(api, origin);
}

async function resolveHome(api, origin) {
  if (!origin) return null;
  const { sourceId, windowId } = origin;
  const getWindow = id => api.windows.get(id, { populate: true }).catch(() => null);
  if (Number.isInteger(sourceId)) {
    const source = await api.tabs.get(sourceId).catch(() => null);
    if (source?.id === sourceId && source.incognito === false && source.windowId !== windowId) {
      const moved = await getWindow(source.windowId);
      const index = regular(moved) ? moved.tabs?.findIndex(tab => tab.id === sourceId) : -1;
      if (index >= 0) return { window: moved, index: index + 1, sourceId };
    }
  }
  const home = await getWindow(windowId);
  if (!regular(home)) return null;
  const index = Number.isInteger(sourceId) ? home.tabs?.findIndex(tab => tab.id === sourceId) : -1;
  return { window: home, index: index >= 0 ? index + 1 : origin.index, sourceId };
}

// Both link commands inherit the original regular window when a compact
// page opens another link. Never use the popup itself as a return address.
export async function linkHome(api, tab) {
  const win = await api.windows.get(tab.windowId).catch(() => null);
  if (!win || win.id !== tab.windowId || win.incognito !== false) return null;
  if (regular(win)) return { windowId: win.id, index: tab.index + 1, sourceId: tab.id };
  if (win.type !== 'popup') return null;
  const home = await compactHome(api, tab);
  return home && { windowId: home.window.id, index: home.index, sourceId: home.sourceId };
}

// Open a web link in a compact window. `returnTo` names the regular window
// and index that promotion should use, normally beside the tab where the link
// was clicked. Without one, promotion opens a new full window.
export function openCompact(api, url, returnTo) {
  if (!web(url)) return Promise.resolve(null);
  return serial(async () => {
    const popup = await api.windows.create({ ...COMPACT_WINDOW, url });
    const tabId = popup?.tabs?.[0]?.id;
    const home = Number.isInteger(returnTo?.windowId) && Number.isInteger(returnTo.index)
      && await api.windows.get(returnTo.windowId).catch(() => null);
    if (!Number.isInteger(popup?.id) || !Number.isInteger(tabId) || !regular(home) || !api.storage?.session) return popup;
    const origins = (await readOrigins(api)).filter(entry => entry.tabId !== tabId);
    const origin = { tabId, popupId: popup.id, windowId: home.id, index: Math.max(0, returnTo.index) };
    if (Number.isInteger(returnTo.sourceId)) origin.sourceId = returnTo.sourceId;
    origins.push(origin);
    await api.storage.session.set({ [ORIGINS_KEY]: origins.slice(-MAX_ORIGINS) });
    return popup;
  });
}

// Promote the compact page to a full window by moving its WebContents, so
// history, form state and an in-flight navigation survive. Identity rests
// on the tab and its popup, not the URL, which changes while a page loads.
export function promoteCompact(api, tab) {
  return transfer(api, tab, false);
}

export function toggleCompact(api, tab) {
  return transfer(api, tab, true);
}

function transfer(api, tab, allowCompact) {
  return serial(async () => {
    if (!Number.isInteger(tab?.id) || tab.incognito !== false) return null;
    const live = await api.tabs.get(tab.id).catch(() => null);
    if (!live || live.incognito !== false || live.windowId !== tab.windowId || !live.active
      || !(web(live.url) || web(live.pendingUrl))) return null;
    const popup = await api.windows.get(live.windowId).catch(() => null);
    if (allowCompact && regular(popup)) {
      if (!web(tab.url) || live.url !== tab.url) return null;
      const created = await api.windows.create({ tabId: live.id, ...COMPACT_WINDOW });
      if (!Number.isInteger(created?.id) || !api.storage?.session) return null;
      const saved = (await readOrigins(api)).filter(entry => entry.tabId !== live.id);
      saved.push({ tabId: live.id, popupId: created.id, windowId: popup.id, index: live.index });
      await api.storage.session.set({ [ORIGINS_KEY]: saved.slice(-MAX_ORIGINS) });
      return { windowId: created.id, index: 0 };
    }
    if (popup?.type !== 'popup' || popup.incognito !== false) return null;
    const origins = await readOrigins(api);
    const origin = origins.find(entry => entry.tabId === live.id && entry.popupId === popup.id);
    const destination = await resolveHome(api, origin);
    const home = destination?.window;
    let result = null;
    if (regular(home)) {
      const tabs = home.tabs || [];
      let index = Math.min(Math.max(0, destination.index), tabs.length);
      // Never split a tab group that now spans the recorded position.
      while (tabs[index]?.groupId >= 0 && tabs[index - 1]?.groupId === tabs[index].groupId) index++;
      try {
        const moved = await api.tabs.move(live.id, { windowId: home.id, index });
        await api.tabs.update(live.id, { active: true });
        await api.windows.update(home.id, { focused: true });
        result = { windowId: home.id, index: moved?.index ?? index };
      } catch {
        // The origin closed mid-move. Fall through only if the tab stayed put.
        const current = await api.tabs.get(live.id).catch(() => null);
        if (current?.windowId !== popup.id) return null;
      }
    }
    if (!result) {
      const created = await api.windows.create({ tabId: live.id, type: 'normal', focused: true });
      result = { windowId: created?.id, index: 0 };
    }
    if (origin && api.storage?.session) {
      await api.storage.session.set({ [ORIGINS_KEY]: origins.filter(entry => entry.tabId !== live.id) });
    }
    return result;
  });
}
