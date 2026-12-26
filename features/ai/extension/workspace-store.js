// Breezer workspace state: spaces, pinned entries, folders, favorites, and the
// per-tab space membership that has to survive a browser restart. No DOM code,
// so it runs under Node with a fake `chrome` in tests/ai/workspace*.test.mjs.

import { createWorkspaceRecovery, intact } from './workspace-recovery.js';

export const STORE_KEY = 'workspace.v1';
export const MEMBERS_KEY = 'workspace.members.v1';
export const SESSION_KEY = 'workspace.session';
export const APPEARANCE_REV_KEY = 'appearance.rev';
export const LOCK_NAME = 'breezer.workspace';
export const TONES = ['mint', 'tide', 'dusk', 'rose', 'pollen', 'graphite'];
export const TONE_NAMES = { mint: 'Mint', tide: 'Tide', dusk: 'Dusk', rose: 'Rose', pollen: 'Pollen', graphite: 'Graphite' };
export const MAX_FAVORITES = 12;
export const MAX_SPACES = 9;
export const SPACE_ICONS = ['space', 'briefcase', 'home', 'book', 'sparkle', 'code', 'leaf', 'globe'];
// Folder colors show as nothing, the folder icon, or a tint across the folder row.
export const FOLDER_COLOR_MODES = ['off', 'icon', 'row'];
export const DEFAULT_PREFS = Object.freeze({ newTabPosition: 'bottom', closeButton: 'hover', folderColors: 'off' });
export const DEFAULT_APPEARANCE = Object.freeze({
  layout: 'sidebar', sidebarMode: 'expanded', theme: 'mint', colorMode: 'system',
  showBookmarks: true, bookmarkBarMode: 'newTab', sidebarWidth: 240, sidebarFontSize: 15,
  floatingBar: false, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true,
  frameless: true, alwaysShowSidebar: false, alwaysShowTopBar: true,
});
export const SIDEBAR_WIDTH = Object.freeze({ min: 200, max: 360 });
export const SIDEBAR_FONT_SIZE = Object.freeze({ min: 12, max: 20 });

export const windowStateKey = (windowId) => `workspace.window.${windowId}`;

const APPEARANCE_FIELDS = {
  layout: (value) => value === 'sidebar' || value === 'top',
  sidebarMode: (value) => ['expanded', 'compact', 'autoHide'].includes(value),
  theme: (value) => TONES.includes(value) || (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)),
  colorMode: (value) => value === 'system' || value === 'light' || value === 'dark',
  showBookmarks: (value) => typeof value === 'boolean',
  bookmarkBarMode: (value) => ['newTab', 'always', 'hidden'].includes(value),
  sidebarFontSize: (value) => Number.isInteger(value) && value >= SIDEBAR_FONT_SIZE.min && value <= SIDEBAR_FONT_SIZE.max,
  floatingBar: (value) => typeof value === 'boolean',
  centeredAddressBar: (value) => typeof value === 'boolean',
  minimalUrl: (value) => typeof value === 'boolean',
  showLoadProgress: (value) => typeof value === 'boolean',
  frameless: (value) => typeof value === 'boolean',
  alwaysShowSidebar: (value) => typeof value === 'boolean',
  alwaysShowTopBar: (value) => typeof value === 'boolean',
  sidebarWidth: (value) => Number.isInteger(value) && value >= SIDEBAR_WIDTH.min && value <= SIDEBAR_WIDTH.max,
};

// Never cut a surrogate pair in half: native JSON parsing rejects lone surrogates.
const text = (value, max = 200) => {
  if (typeof value !== 'string') return '';
  return value.slice(0, max).replace(/[\ud800-\udbff]$/, '').toWellFormed();
};
const isTone = (value) => TONES.includes(value);

// A folder color is a space tone name or a custom #rrggbb, stored lowercase.
export function normalizeFolderColor(value) {
  if (isTone(value)) return value;
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : null;
}

// Short session-scoped tombstones keep a quarantined URL from falling through
// to a different path match when another window restores later. Hash collisions
// can only cause an extra conservative fallback.
function urlKeyToken(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16);
}

function cleanUrlKeyTokens(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter((item) => typeof item === 'string' && /^[\da-f]{1,8}$/.test(item)))]
    : [];
}

export function uid(prefix) {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random.replaceAll('-', '').slice(0, 12)}`;
}

// `#/sidebar?w=123` → { view: 'sidebar', windowId: 123 }. Anything unexpected
// falls back to the sidebar with no explicit window.
export function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const view = path === 'settings' || path.startsWith('settings/') ? 'settings' : 'sidebar';
  const w = new URLSearchParams(query).get('w');
  const windowId = w !== null && /^\d{1,10}$/.test(w) ? Number(w) : null;
  return { view, windowId };
}

// Only page URLs we can safely show or reopen. Everything else is treated as empty.
export function isOpenableUrl(url) {
  return typeof url === 'string' && /^(https?|chrome|chrome-extension|file|about):/i.test(url) && url.length <= 8192;
}

export function urlKeys(url) {
  try {
    const parsed = new URL(url);
    const origin = parsed.origin === 'null' ? `${parsed.protocol}//${parsed.host}` : parsed.origin;
    return { exact: `${origin}${parsed.pathname}${parsed.search}`, path: `${origin}${parsed.pathname}`, origin };
  } catch {
    return { exact: String(url || ''), path: String(url || ''), origin: String(url || '') };
  }
}

export function hostLabel(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') || url; } catch { return String(url || ''); }
}

// ---------------------------------------------------------------- appearance

export function normalizeAppearance(raw) {
  const result = { ...DEFAULT_APPEARANCE };
  if (raw && typeof raw === 'object') {
    for (const [key, valid] of Object.entries(APPEARANCE_FIELDS)) {
      let value = raw[key];
      if (key === 'sidebarWidth' && typeof value === 'number' && Number.isFinite(value)) {
        value = Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Math.round(value)));
      }
      if (valid(value)) result[key] = value;
    }
  }
  return result;
}

// Mirrors the native rule: any unknown key or invalid value rejects the whole patch.
export function validateAppearancePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Appearance changes must be an object.');
  const keys = Object.keys(patch);
  if (!keys.length) throw new Error('Appearance change is empty.');
  for (const key of keys) {
    if (!Object.hasOwn(APPEARANCE_FIELDS, key)) throw new Error(`Unknown appearance setting "${key}".`);
    if (!APPEARANCE_FIELDS[key](patch[key])) throw new Error(`Invalid value for ${key}.`);
  }
  return { ...patch };
}

// ---------------------------------------------------------------- store schema

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || !isOpenableUrl(raw.url)) return null;
  const entry = { kind: 'entry', id: text(raw.id, 64) || uid('e'), url: raw.url, title: text(raw.title) || hostLabel(raw.url) };
  const custom = text(raw.customTitle).trim();
  if (custom) entry.customTitle = custom;
  return entry;
}

function normalizeNode(raw) {
  if (raw?.kind === 'folder') {
    const folder = {
      kind: 'folder',
      id: text(raw.id, 64) || uid('f'),
      name: text(raw.name, 80).trim() || 'Folder',
      open: raw.open !== false,
      children: (Array.isArray(raw.children) ? raw.children : []).map(normalizeEntry).filter(Boolean),
    };
    const color = normalizeFolderColor(raw.color);
    if (color) folder.color = color;
    if (raw.section === 'today') folder.section = 'today';
    return folder;
  }
  return normalizeEntry(raw);
}

export function defaultStore() {
  return { version: 1, rev: 0, spaces: [{ id: 'space-default', name: 'Personal', tone: 'mint', pinned: [] }], favorites: [], prefs: { ...DEFAULT_PREFS } };
}

// A change notification has no lock. If it looks corrupt, re-read the
// latest value under the workspace lock instead of displaying fallback data.
export function validatedWorkspace(raw) {
  const store = normalizeStore(raw);
  return intact(raw, store) ? store : null;
}

export function normalizeStore(raw) {
  const store = defaultStore();
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return store;
  store.rev = Number.isSafeInteger(raw.rev) ? raw.rev : 0;
  const seen = new Set();
  const unique = (node) => {
    if (!node || seen.has(node.id)) return false;
    seen.add(node.id);
    if (node.kind === 'folder') node.children = node.children.filter(unique);
    return true;
  };
  const spaces = (Array.isArray(raw.spaces) ? raw.spaces : []).slice(0, MAX_SPACES).map((space) => ({
    id: text(space?.id, 64) || uid('s'),
    name: text(space?.name, 60).trim() || 'Space',
    tone: isTone(space?.tone) ? space.tone : 'mint',
    ...(SPACE_ICONS.includes(space?.icon) ? { icon: space.icon } : {}),
    pinned: (Array.isArray(space?.pinned) ? space.pinned : []).map(normalizeNode).filter(unique),
  })).filter((space) => (seen.has(space.id) ? false : seen.add(space.id)));
  if (spaces.length) store.spaces = spaces;
  store.favorites = (Array.isArray(raw.favorites) ? raw.favorites : []).map(normalizeEntry).filter(unique).slice(0, MAX_FAVORITES);
  const prefs = raw.prefs || {};
  store.prefs = {
    newTabPosition: prefs.newTabPosition === 'top' ? 'top' : 'bottom',
    // Keep the synced top/bottom field readable by earlier clients.
    ...(prefs.belowCurrent === true ? { belowCurrent: true } : {}),
    ...(['recent', 'above'].includes(prefs.closeSuccessor) ? { closeSuccessor: prefs.closeSuccessor } : {}),
    closeButton: prefs.closeButton === 'always' ? 'always' : 'hover',
    folderColors: FOLDER_COLOR_MODES.includes(prefs.folderColors) ? prefs.folderColors : 'off',
  };
  return store;
}

export function normalizeMembers(raw) {
  const members = { version: 1, session: '', prev: '', tabs: {}, quarantine: { session: '', exact: [], path: [] } };
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return members;
  members.session = text(raw.session, 64);
  members.prev = text(raw.prev, 64);
  const quarantine = raw.quarantine && typeof raw.quarantine === 'object' ? raw.quarantine : {};
  members.quarantine = {
    session: text(quarantine.session, 64),
    exact: cleanUrlKeyTokens(quarantine.exact),
    path: cleanUrlKeyTokens(quarantine.path),
  };
  for (const [id, record] of Object.entries(raw.tabs || {})) {
    if (!/^\d+$/.test(id) || !record || typeof record !== 'object') continue;
    const clean = { s: text(record.s, 64), u: text(record.u, 8192), k: text(record.k, 64) };
    if (record.e) clean.e = text(record.e, 64);
    members.tabs[id] = clean;
  }
  return members;
}

// ---------------------------------------------------------------- queries

export function spaceById(store, id) {
  return store.spaces.find((space) => space.id === id) || null;
}

export function resolveSpaceId(store, id) {
  return spaceById(store, id)?.id ?? store.spaces[0].id;
}

// Locates any node. For entries inside folders, `folder` is set and `list` is the folder's children.
export function findNode(store, id) {
  const favoriteIndex = store.favorites.findIndex((entry) => entry.id === id);
  if (favoriteIndex >= 0) return { node: store.favorites[favoriteIndex], space: null, folder: null, list: store.favorites, index: favoriteIndex, favorite: true };
  for (const space of store.spaces) {
    for (let i = 0; i < space.pinned.length; i += 1) {
      const node = space.pinned[i];
      if (node.id === id) return { node, space, folder: null, list: space.pinned, index: i, favorite: false };
      if (node.kind === 'folder') {
        const childIndex = node.children.findIndex((child) => child.id === id);
        if (childIndex >= 0) return { node: node.children[childIndex], space, folder: node, list: node.children, index: childIndex, favorite: false };
      }
    }
  }
  return null;
}

// Rebuilt for each operation so mutations never leave stale node references.
function indexNodes(store) {
  const nodes = new Map(store.favorites.map(node => [node.id, null]));
  for (const space of store.spaces) {
    for (const node of space.pinned) {
      nodes.set(node.id, space);
      if (node.kind === 'folder') for (const child of node.children) nodes.set(child.id, space);
    }
  }
  return nodes;
}

export function entriesOf(space) {
  return space.pinned.flatMap((node) => (node.kind === 'folder' ? node.children : [node]));
}

function buildEntryIndex(store) {
  const exact = new Map(), path = new Map();
  function add(entry, space) {
    const keys = urlKeys(entry.url);
    const match = { entry, space };
    for (const [index, key] of [[exact, keys.exact], [path, keys.path]]) {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(match);
    }
  }
  for (const entry of store.favorites) add(entry, null);
  for (const space of store.spaces) for (const entry of entriesOf(space)) add(entry, space);
  return { exact, path, add };
}

export function indexEntries(store) {
  const { exact, path, add } = buildEntryIndex(store);
  function match(keys, exclude) {
    const available = ({ entry }) => !exclude?.has(entry.id);
    const matches = exact.get(keys.exact)?.filter(available);
    return matches?.length ? matches : path.get(keys.path)?.filter(available) ?? [];
  }
  return { add, match };
}

// Restore only needs to distinguish absent, unique and ambiguous matches.
// Claims only grow within one reconciliation, so its private buckets can drop
// claimed entries permanently. Candidate order doesn't matter for uniqueness.
function restorePinLookup(store, claimed) {
  const { exact, path } = buildEntryIndex(store);
  function unique(bucket) {
    if (!bucket) return;
    let candidate;
    for (let i = 0; i < bucket.length;) {
      const match = bucket[i];
      if (claimed.has(match.entry.id)) {
        bucket[i] = bucket[bucket.length - 1];
        bucket.pop();
        continue;
      }
      if (candidate) return null; // Ambiguous, so don't try a weaker match.
      candidate = match;
      i++;
    }
    return candidate;
  }
  return keys => {
    const match = unique(exact.get(keys.exact));
    return match === undefined ? unique(path.get(keys.path)) : match;
  };
}

export function findEntriesByUrl(store, url, exclude = new Set()) {
  return indexEntries(store).match(urlKeys(url), exclude);
}

export const displayTitle = (entry, tab) => entry?.customTitle || tab?.title || entry?.title || hostLabel(entry?.url || tab?.url || '') || 'New tab';

// ---------------------------------------------------------------- store operations (mutate a draft)

function requireSpace(store, id) {
  const space = spaceById(store, id);
  if (!space) throw new Error('That space no longer exists.');
  return space;
}

export function addSpace(store, { name, tone, icon } = {}) {
  if (store.spaces.length >= MAX_SPACES) throw new Error(`You can have up to ${MAX_SPACES} spaces.`);
  const space = { id: uid('s'), name: text(name, 60).trim() || `Space ${store.spaces.length + 1}`, tone: isTone(tone) ? tone : 'mint', pinned: [] };
  if (SPACE_ICONS.includes(icon)) space.icon = icon;
  store.spaces.push(space);
  return space;
}

export function renameSpace(store, id, name) {
  const clean = text(name, 60).trim();
  if (!clean) throw new Error('Give the space a name.');
  requireSpace(store, id).name = clean;
}

export function setSpaceTone(store, id, tone) {
  if (!isTone(tone)) throw new Error('Unknown color.');
  requireSpace(store, id).tone = tone;
}

export function setSpaceIcon(store, id, icon) {
  if (!SPACE_ICONS.includes(icon)) throw new Error('Unknown space icon.');
  requireSpace(store, id).icon = icon;
}

export function moveSpace(store, id, delta) {
  const from = store.spaces.findIndex((space) => space.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= store.spaces.length) return false;
  const [space] = store.spaces.splice(from, 1);
  store.spaces.splice(to, 0, space);
  return true;
}

// Deleting a space keeps its pinned entries by moving them to the first remaining space.
// Its tabs follow automatically because unknown space ids resolve to the first space.
export function removeSpace(store, id) {
  if (store.spaces.length <= 1) throw new Error('Keep at least one space.');
  const index = store.spaces.findIndex((space) => space.id === id);
  if (index < 0) return null;
  const [removed] = store.spaces.splice(index, 1);
  store.spaces[0].pinned.push(...removed.pinned);
  return store.spaces[0].id;
}

export function addEntry(store, spaceId, { id, url, title, customTitle } = {}, { folderId = null, index } = {}) {
  const entry = normalizeEntry({ id, url, title, customTitle });
  if (!entry) throw new Error('This page can’t be pinned.');
  if (findNode(store, entry.id)) throw new Error('Already pinned.');
  const space = requireSpace(store, spaceId);
  let list = space.pinned;
  if (folderId) {
    const folder = space.pinned.find((node) => node.id === folderId && node.kind === 'folder');
    if (!folder) throw new Error('That folder no longer exists.');
    list = folder.children;
  }
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, entry);
  return entry;
}

export function addFolder(store, spaceId, name = 'New folder') {
  const folder = { kind: 'folder', id: uid('f'), name: text(name, 80).trim() || 'New folder', open: true, children: [] };
  requireSpace(store, spaceId).pinned.unshift(folder);
  return folder;
}

export function renameNode(store, id, name) {
  const found = findNode(store, id);
  if (!found) throw new Error('That item no longer exists.');
  const clean = text(name, 120).trim();
  if (found.node.kind === 'folder') found.node.name = clean || 'Folder';
  else if (clean) found.node.customTitle = clean;
  else delete found.node.customTitle;
}

// A null or empty color resets the folder to the uncolored default.
export function setFolderColor(store, id, color) {
  const found = findNode(store, id);
  if (found?.node.kind !== 'folder') throw new Error('That folder no longer exists.');
  if (color === null || color === undefined || color === '') { delete found.node.color; return null; }
  const clean = normalizeFolderColor(color);
  if (!clean) throw new Error('Unknown color.');
  found.node.color = clean;
  return clean;
}

export function setFolderOpen(store, id, open) {
  const found = findNode(store, id);
  if (found?.node.kind === 'folder') found.node.open = Boolean(open);
}

// Removing a folder keeps its entries in place.
export function removeNode(store, id) {
  const found = findNode(store, id);
  if (!found) return null;
  found.list.splice(found.index, 1);
  if (found.node.kind === 'folder') found.list.splice(found.index, 0, ...found.node.children);
  return found.node;
}

// Root folder moves may also select a local display section.
export function moveNode(store, id, target) {
  const found = findNode(store, id);
  if (!found) throw new Error('That item no longer exists.');
  if (found.node.kind === 'folder' && (target.favorites || target.folderId)) throw new Error('Folders can’t go inside other folders.');
  let list;
  if (target.favorites) {
    list = store.favorites;
    if (!found.favorite && list.length >= MAX_FAVORITES) throw new Error(`Favorites hold up to ${MAX_FAVORITES} pages.`);
  } else {
    const space = requireSpace(store, target.spaceId);
    list = space.pinned;
    if (target.folderId) {
      const folder = space.pinned.find((node) => node.id === target.folderId && node.kind === 'folder');
      if (!folder) throw new Error('That folder no longer exists.');
      list = folder.children;
    }
  }
  const changeSection = found.node.kind === 'folder' && (target.section === 'today' || target.section === 'pinned');
  let index = target.index ?? (changeSection && list === found.list ? found.index : list.length);
  if (list === found.list && found.index < index) index -= 1;
  found.list.splice(found.index, 1);
  list.splice(Math.max(0, Math.min(index, list.length)), 0, found.node);
  if (changeSection) {
    if (target.section === 'today') found.node.section = 'today';
    else delete found.node.section;
  }
  return found.node;
}

export function addFavorite(store, { id, url, title, customTitle } = {}) {
  const entry = normalizeEntry({ id, url, title, customTitle });
  if (!entry) throw new Error('This page can’t be added to favorites.');
  if (store.favorites.length >= MAX_FAVORITES) throw new Error(`Favorites hold up to ${MAX_FAVORITES} pages.`);
  if (findNode(store, entry.id)) throw new Error('Already saved.');
  store.favorites.push(entry);
  return entry;
}

// Undo of an unpin or favorite removal. Sync treats a removed id as deleted
// for good, so the entry returns under a fresh id that every device sees as a
// new item. Favorites may share a URL, so a same-URL favorite is no reason to skip it.
export function restoreRemovedEntry(store, { node, favorite, spaceId, folderId = null, index }) {
  const entry = { url: node.url, title: node.title, customTitle: node.customTitle };
  if (!favorite) return addEntry(store, resolveSpaceId(store, spaceId), entry, { folderId, index });
  const restored = addFavorite(store, entry);
  moveNode(store, restored.id, { favorites: true, index });
  return restored;
}

export function tabPreference(prefs, key) {
  if (key === 'newTabPosition' && prefs.belowCurrent) return 'below';
  if (key === 'closeSuccessor') return prefs.closeSuccessor ?? 'adjacent';
  return prefs[key];
}

export function setPrefs(store, patch) {
  if (patch.newTabPosition !== undefined) {
    if (patch.newTabPosition === 'below') store.prefs.belowCurrent = true;
    else {
      if (!['top', 'bottom'].includes(patch.newTabPosition)) throw new Error('Invalid new tab position.');
      delete store.prefs.belowCurrent;
      store.prefs.newTabPosition = patch.newTabPosition;
    }
  }
  if (patch.closeSuccessor !== undefined) {
    if (!['adjacent', 'above', 'recent'].includes(patch.closeSuccessor)) throw new Error('Invalid close successor.');
    if (patch.closeSuccessor !== 'adjacent') store.prefs.closeSuccessor = patch.closeSuccessor;
    else delete store.prefs.closeSuccessor;
  }
  if (patch.closeButton !== undefined) {
    if (!['hover', 'always'].includes(patch.closeButton)) throw new Error('Invalid close button setting.');
    store.prefs.closeButton = patch.closeButton;
  }
  if (patch.folderColors !== undefined) {
    if (!FOLDER_COLOR_MODES.includes(patch.folderColors)) throw new Error('Invalid folder color setting.');
    store.prefs.folderColors = patch.folderColors;
  }
}

// ---------------------------------------------------------------- membership

// Chromium tab ids don't survive a restart, and storage.session is wiped with it.
// Without durable per-tab metadata, prior-session membership can only be restored
// when URL candidates agree on the assignment. Ambiguous URLs use the fallback
// space. `hints` are optional per-tab membership values supplied by the caller.
export function reconcileWindowTabs({ members, store, tabs, session, fallbackSpaceId, hints = {} }) {
  const fallback = resolveSpaceId(store, fallbackSpaceId);
  const nodes = indexNodes(store);
  if (!members.quarantine || members.quarantine.session !== session) {
    members.quarantine = { session, exact: [], path: [] };
  }
  const exactQuarantine = new Set(members.quarantine.exact);
  const pathQuarantine = new Set(members.quarantine.path);
  const records = members.tabs;
  const assigned = {};
  const boundEntries = new Set();
  const orphanPinned = [];
  const urlOf = (tab) => tab.url || tab.pendingUrl || '';
  const pending = [];

  const accept = (tab, record) => {
    const clean = { s: resolveSpaceId(store, record.s), u: urlOf(tab), k: session };
    if (record.e && nodes.has(record.e) && !boundEntries.has(record.e)) {
      clean.e = record.e;
      boundEntries.add(record.e);
    }
    records[tab.id] = clean;
    assigned[tab.id] = clean;
  };

  // 1. Current-session records and explicit per-tab hints are authoritative.
  // Previous-session records are matched as a group below: a reused tab id alone
  // cannot disambiguate duplicate URLs restored across windows.
  for (const tab of tabs) {
    const record = records[tab.id];
    const hint = hints[tab.id];
    if (record?.k === session) accept(tab, record);
    else if (hint && typeof hint === 'object' && typeof hint.s === 'string') accept(tab, hint);
    else pending.push(tab);
  }

  if (!pending.length) return { assigned, orphanPinned };

  // 2. Previous-session records matched by URL across the stored membership set.
  const byExact = new Map(), byPath = new Map();
  const add = (index, key, item) => {
    let bucket = index.get(key);
    if (!bucket) index.set(key, bucket = { records: new Map(), assignments: new Map() });
    bucket.records.set(item.id, item);
    bucket.assignments.set(item.assignment, (bucket.assignments.get(item.assignment) || 0) + 1);
  };
  for (const [id, record] of Object.entries(records)) {
    if (record.k === session || id in assigned) continue;
    const keys = urlKeys(record.u);
    const item = { id, record, keys, assignment: JSON.stringify([
      resolveSpaceId(store, record.s), record.e && nodes.has(record.e) ? record.e : '',
    ]) };
    add(byExact, keys.exact, item);
    add(byPath, keys.path, item);
  }
  const remove = (index, key, item) => {
    const bucket = index.get(key);
    bucket.records.delete(item.id);
    const count = bucket.assignments.get(item.assignment) - 1;
    if (count) bucket.assignments.set(item.assignment, count);
    else bucket.assignments.delete(item.assignment);
  };
  const quarantine = (kind, key, tokens) => {
    const token = urlKeyToken(key);
    if (!tokens.has(token)) members.quarantine[kind].push(token);
    tokens.add(token);
  };
  function previousRecord(keys) {
    if (exactQuarantine.size && exactQuarantine.has(urlKeyToken(keys.exact))) return;
    const exact = byExact.get(keys.exact);
    const useExact = exact?.records.size;
    if (!useExact && pathQuarantine.size && pathQuarantine.has(urlKeyToken(keys.path))) return;
    const bucket = useExact ? exact : byPath.get(keys.path);
    if (!bucket?.records.size) return;
    if (bucket.assignments.size > 1) {
      // Conflicts remain visible to other windows and weaker path matching.
      if (useExact) quarantine('exact', keys.exact, exactQuarantine);
      quarantine('path', keys.path, pathQuarantine);
      return;
    }
    const item = bucket.records.values().next().value;
    remove(byExact, item.keys.exact, item);
    remove(byPath, item.keys.path, item);
    if (records[item.id]?.k !== session) delete records[item.id];
    return item.record;
  }
  let lookupPin;
  for (const tab of pending) {
    // Without a previous session only pinned tabs need URL matching.
    if (!tab.pinned && !byExact.size) {
      accept(tab, { s: fallback });
      continue;
    }
    const keys = urlKeys(urlOf(tab));
    const record = urlOf(tab) && previousRecord(keys);
    if (record) { accept(tab, record); continue; }
    // 3. Chromium-pinned tabs bind to an entry with the same URL.
    if (tab.pinned) {
      lookupPin ??= restorePinLookup(store, boundEntries);
      const match = lookupPin(keys);
      if (match) {
        accept(tab, { s: match.space?.id ?? fallback, e: match.entry.id });
        continue;
      }
      // Ambiguous saved pins stay visible as live tabs without creating another
      // saved pin on every restart or borrowing another space's entry.
      if (match === undefined) orphanPinned.push(tab.id);
    }
    accept(tab, { s: fallback });
  }
  return { assigned, orphanPinned };
}

// Starts a new membership session when storage.session has no token (browser
// restart or extension reload). Only the previous session's records are kept.
export function rollSession(members, token) {
  if (members.session === token) return false;
  members.prev = members.session;
  members.session = token;
  members.quarantine = { session: token, exact: [], path: [] };
  for (const [id, record] of Object.entries(members.tabs)) {
    if (record.k !== token && record.k !== members.prev) delete members.tabs[id];
  }
  return true;
}

// ---------------------------------------------------------------- view model

function tabsInIndexOrder(tabs) {
  // Window queries normally arrive in strip order. Only copy when sorting.
  for (let i = 1; i < tabs.length; i++) {
    if (tabs[i].index < tabs[i - 1].index) return [...tabs].sort((a, b) => a.index - b.index);
  }
  return tabs;
}

// Splits this window's live tabs (Chromium is the truth) into favorites,
// pinned tree and today list for one space.
export function buildSidebarModel({ store, records, tabs, activeSpaceId }) {
  const space = spaceById(store, activeSpaceId) || store.spaces[0];
  const nodes = indexNodes(store);
  const bound = new Map();
  const today = [];
  const counts = Object.fromEntries(store.spaces.map((s) => [s.id, 0]));
  for (const tab of tabsInIndexOrder(tabs)) {
    const record = records[tab.id];
    const found = record?.e ? nodes.get(record.e) : undefined;
    if (found !== undefined && !bound.has(record.e)) {
      bound.set(record.e, tab);
      if (found) counts[found.id] += 1;
      continue;
    }
    const tabSpace = typeof record?.s === 'string' && Object.hasOwn(counts, record.s) ? record.s : store.spaces[0].id;
    counts[tabSpace] += 1;
    if (tabSpace === space.id) today.push(tab);
  }
  const item = (entry) => ({ entry, tab: bound.get(entry.id) || null });
  const pinned = space.pinned.map((node) => (node.kind === 'folder'
    ? { kind: 'folder', folder: node, children: node.children.map(item) }
    : { kind: 'entry', entry: node, tab: bound.get(node.id) || null }));
  return {
    space,
    spaces: store.spaces.map((s) => ({ ...s, tabCount: counts[s.id] })),
    favorites: store.favorites.map(item),
    pinned,
    today,
    prefs: store.prefs,
  };
}

// Tabs the user can see in a space, top to bottom (live pinned first, then today).
export function visibleTabs(model) {
  const tabs = [];
  for (const node of model.pinned) {
    if (node.kind === 'folder') {
      for (const child of node.children) if (child.tab) tabs.push(child.tab);
    } else if (node.tab) tabs.push(node.tab);
  }
  for (const tab of model.today) tabs.push(tab);
  return tabs;
}

export function spaceOfTab(store, records, tabId) {
  const record = records[tabId];
  if (record?.e) {
    const found = findNode(store, record.e);
    if (found) return found.favorite ? null : found.space.id;
  }
  return resolveSpaceId(store, record?.s);
}

// Index for tabs.move so a today tab lands before `beforeTab` (or after the last one).
export function moveIndex(tab, beforeTab, lastTab) {
  if (!beforeTab) return lastTab ? (tab.index <= lastTab.index ? lastTab.index : lastTab.index + 1) : -1;
  return tab.index < beforeTab.index ? beforeTab.index - 1 : beforeTab.index;
}

// ---------------------------------------------------------------- persistence

function createMutex() {
  let tail = Promise.resolve();
  return {
    request(_name, callback) {
      const run = tail.then(() => callback());
      tail = run.catch(() => {});
      return run;
    },
  };
}

const fallbackLocks = createMutex();

// Read-modify-write transactions over chrome.storage.local, serialized across
// every window with a Web Lock so no window can lose another window's write.
export class WorkspaceStore {
  static recovery = createWorkspaceRecovery(STORE_KEY, normalizeStore);

  constructor({ storage, locks = globalThis.navigator?.locks, makeToken = () => uid('session') } = {}) {
    this.storage = storage;
    this.locks = locks || fallbackLocks;
    this.makeToken = makeToken;
  }

  readStore() {
    return this.locks.request(LOCK_NAME, async () => {
      const { local } = this.storage;
      const values = await local.get([STORE_KEY]);
      return WorkspaceStore.recovery.read(local, values[STORE_KEY]);
    });
  }

  read() {
    return this.locks.request(LOCK_NAME, async () => {
      const { store, members } = await this.#readLocked();
      return { store, members };
    });
  }

  async #readLocked() {
    const { local } = this.storage;
    const values = await local.get([STORE_KEY, MEMBERS_KEY]);
    const store = await WorkspaceStore.recovery.read(local, values[STORE_KEY]);
    return { store, members: normalizeMembers(values[MEMBERS_KEY]), firstSave: values[STORE_KEY] === undefined && store.rev === 0 };
  }

  // fn(draft) mutates { store, members, session } and may return a value.
  // Only changed keys are written; a changed store increments `rev`.
  transact(fn) {
    return this.locks.request(LOCK_NAME, async () => {
      const { store, members, firstSave } = await this.#readLocked();
      const beforeStore = JSON.stringify(store);
      const beforeMembers = JSON.stringify(members);
      const session = await this.sessionToken();
      rollSession(members, session);
      const result = await fn({ store, members, session });
      const writes = {};
      if (JSON.stringify(store) !== beforeStore) {
        store.rev += 1;
        writes[STORE_KEY] = store;
      }
      if (JSON.stringify(members) !== beforeMembers) writes[MEMBERS_KEY] = members;
      if (Object.keys(writes).length) await this.storage.local.set(writes);
      if (firstSave && writes[STORE_KEY]) await WorkspaceStore.recovery.backup(this.storage.local, store, { firstSave: true });
      return result;
    });
  }

  // Reads membership after any write already queued by another window.
  readMembers() {
    return this.locks.request(LOCK_NAME, async () => normalizeMembers((await this.storage.local.get([MEMBERS_KEY]))[MEMBERS_KEY]));
  }

  update(fn) {
    return this.transact(({ store, members }) => fn(store, members));
  }

  // Applies this window's membership changes without touching other windows' tabs.
  // A record without an `e` key keeps the stored saved-entry link; `e: ''`
  // removes it. `handoff` ids belong to a tab this window just sent elsewhere:
  // an existing record gets only the link, so the receiver keeps its space.
  patchMembers(set = {}, remove = [], handoff = []) {
    return this.locks.request(LOCK_NAME, async () => {
      const values = await this.storage.local.get([MEMBERS_KEY]);
      const members = normalizeMembers(values[MEMBERS_KEY]);
      const session = await this.sessionToken();
      let changed = rollSession(members, session);
      // A close can race its pending creation. Compare only the final state
      // of touched records, without serializing every other tab in the profile.
      const removed = new Set(Array.from(remove, String));
      const handed = new Set(handoff.map(String));
      for (const [id, record] of Object.entries(set)) {
        const stored = members.tabs[id];
        const next = handed.has(id) && stored ? { ...stored } : { ...record, k: session };
        if (!('e' in record)) { if (stored?.e) next.e = stored.e; } else if (record.e) next.e = record.e;
        else delete next.e;
        if (removed.has(id)) continue;
        changed ||= !stored || JSON.stringify(stored) !== JSON.stringify(next);
        members.tabs[id] = next;
      }
      for (const id of removed) {
        if (!Object.hasOwn(members.tabs, id)) continue;
        changed = true;
        delete members.tabs[id];
      }
      if (changed) await this.storage.local.set({ [MEMBERS_KEY]: members });
    });
  }

  // Must run inside a lock. Token creation is idempotent per browser session.
  async sessionToken() {
    const values = await this.storage.session.get(SESSION_KEY);
    if (typeof values[SESSION_KEY] === 'string' && values[SESSION_KEY]) return values[SESSION_KEY];
    const token = this.makeToken();
    await this.storage.session.set({ [SESSION_KEY]: token });
    return token;
  }

  reconcile({ tabs, fallbackSpaceId, hints }) {
    return this.transact(({ store, members, session }) => {
      const result = reconcileWindowTabs({ members, store, tabs, session, fallbackSpaceId, hints });
      return { ...result, store };
    });
  }
}
