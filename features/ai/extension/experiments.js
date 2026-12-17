import { EXPERIMENTS_KEY, PERSONALITIES, normalizeExperiments, readExperiments, watchExperiments, withExperimentLock } from './experiment-preferences.js';
export * from './experiment-preferences.js';
import { readAppearance } from './panel-theme.js';
import { APPEARANCE_REV_KEY } from './workspace-store.js';
import { applyThemeProposal, readThemeState, restorePreviousLook } from './browser-theme.js';

// The New Tab and its full-page chat share the tab's sessionStorage draft.
export const handoffKey = (tabId) => `breezer-handoff-${tabId}`;
export const HANDOFF_TTL_MS = 60_000;
export const CONVERSATION_PREFIX = 'breezer-conversation-';
export const FULL_CHAT_PATH = 'panel.html?view=chat';
export const FULL_CHAT_PREFIX = 'breezer-full-conversation-tab-';
export const MAX_RECENT_CHATS = 3;
// Which saved chat a tab or sidebar window is showing: '...tab-<id>' or '...window-<id>'.
export const CHAT_ID_PREFIX = 'breezer-chat-id-';
export const PENDING_REPLY_PREFIX = 'breezer-pending-reply-';
// New Tab leaves the chosen saved chat here for the chat page it opens in the same tab.
export const openChatKey = (tabId) => `breezer-open-chat-${tabId}`;

// The worker mirrors the local toggles even when the sidebar isn't open. Read
// it again when a queued update runs so an older toggle can't win a race.
export function installNativeAddressExperiments(api) {
  if (typeof api?.breezerPrivate?.setAppearance !== 'function') return;
  let pending = Promise.resolve();
  const update = (startup = false) => {
    pending = pending.then(async () => {
      const values = await api.storage.local.get(EXPERIMENTS_KEY);
      const { sidebarSearch, newTabComposer } = normalizeExperiments(values[EXPERIMENTS_KEY]);
      const appearance = await readAppearance(api);
      const patch = {};
      if (typeof appearance?.sidebarAddressSearch === 'boolean' &&
          appearance.sidebarAddressSearch !== sidebarSearch) patch.sidebarAddressSearch = sidebarSearch;
      if (typeof appearance?.newTabComposer === 'boolean' &&
          appearance.newTabComposer !== newTabComposer) patch.newTabComposer = newTabComposer;
      // Address writes are queued above. Leave Settings free to save while
      // the bridge is busy, then check for a newer glass choice under its lock.
      if (Object.keys(patch).length) await setNativeExperiment(api, patch).catch(() => {});
      if (startup && appearance?.nativeGlass === false && typeof values[EXPERIMENTS_KEY]?.glass !== 'boolean') {
        await withExperimentLock(async () => {
          const latest = await api.storage.local.get(EXPERIMENTS_KEY);
          if (typeof latest[EXPERIMENTS_KEY]?.glass !== 'boolean') await setNativeExperiment(api, { nativeGlass: true });
        });
      }
    }).catch(() => {});
    return pending;
  };
  watchExperiments(api, (next, previous) => {
    if (next.sidebarSearch !== previous.sidebarSearch || next.newTabComposer !== previous.newTabComposer) void update();
  });
  return update(true);
}

// ------------------------------------------------------------------ personality

export function personalityInstruction(id) {
  return PERSONALITIES[id]?.instruction || '';
}

// Adds the chosen reply style to the profile context the native host already sends
// to the model. background.js sendChat calls this, so the New Tab handoff and the
// Cmd/Ctrl+K panel share one browser-wide setting.
export function applyPersonality(profile, experiments) {
  const name = String(profile?.name || '');
  const context = String(profile?.context || '');
  const instruction = personalityInstruction(normalizeExperiments(experiments).personality);
  if (!instruction) return { name, context };
  const style = `Reply style chosen in Breezer settings: ${instruction}`;
  return { name, context: context ? `${context}\n\n${style}` : style };
}

// ------------------------------------------------------------------ personality look

// Each preset also has a look. Pages mark <html data-personality="…"> so the New Tab
// and the assistant panel can change shape and type; the browser colors use the
// same theme path as AI theme proposals, which keeps the person's previous look
// for Restore. A theme the person applied themselves is never replaced.
export const personalityThemeName = (id) => `Breezer ${PERSONALITIES[id]?.label ?? ''} personality`.replace(/\s+/g, ' ');

// The record alone is not enough: picking a colour in Appearance settings keeps
// the record, so the browser must still show the preset's seed (like activeLook).
// An unreadable browser theme is not a match, so a failed read never replaces it.
const isPersonalityTheme = (record, theme) => Boolean(record) && Object.entries(PERSONALITIES)
  .some(([id, preset]) => preset.seed && record.name === personalityThemeName(id) && record.theme === preset.seed &&
    typeof theme === 'string' && theme.toLowerCase() === preset.seed);

const hasAppearanceBridge = (api) => typeof api?.breezerPrivate?.setAppearance === 'function' && typeof api?.breezerPrivate?.getAppearance === 'function';

// Returns { colors: 'applied' | 'restored' | 'kept' | 'unavailable' | 'unchanged', reason? }.
export async function applyPersonalityLook(api, id) {
  const preset = PERSONALITIES[id];
  if (!preset) throw new Error('Choose a listed personality.');
  if (!hasAppearanceBridge(api)) return { colors: 'unavailable' };
  const [{ applied }, appearance] = await Promise.all([readThemeState({ api }), readAppearance(api)]);
  const ours = isPersonalityTheme(applied, appearance?.theme);
  if (!preset.seed) {
    if (!ours) return { colors: 'unchanged' };
    // The browser must still show the matched seed when Restore reads it under the theme lock.
    const { restored } = await restorePreviousLook({ api, expectedTheme: appearance.theme.toLowerCase() });
    return { colors: restored ? 'restored' : 'unchanged' };
  }
  if (applied && !ours) return { colors: 'kept', reason: 'Your current theme was kept.' };
  try {
    await applyThemeProposal({ name: personalityThemeName(id), theme: preset.seed, colorMode: 'system' }, { api });
    return { colors: 'applied' };
  } catch (error) {
    return { colors: 'kept', reason: error?.message || 'Browser colors were not changed.' };
  }
}

// Marks root with the current preset and follows changes. Returns a stop function.
export function startPersonalityLook({ api = globalThis.chrome, root = globalThis.document?.documentElement } = {}) {
  if (!root) return () => {};
  const mark = (value) => {
    const id = normalizeExperiments(value).personality;
    if (id === 'off') delete root.dataset.personality; else root.dataset.personality = id;
  };
  void readExperiments(api).then(mark);
  return watchExperiments(api, mark);
}

// ------------------------------------------------------------------ glass

// Native material is optional. Builds whose appearance bridge reports a boolean
// `nativeGlass` field (the profile's AppKit material setting, absent where
// unsupported) get the real window backdrop; every build gets the page-level treatment,
// which turns solid in fullscreen and when the system asks for reduced transparency.
export async function glassSupport(api = globalThis.chrome) {
  if (typeof api?.breezerPrivate?.setAppearance !== 'function') return { native: false, on: false };
  const appearance = await readAppearance(api);
  const native = typeof appearance?.nativeGlass === 'boolean';
  return { native, on: native && appearance.nativeGlass };
}

// Returns true when the native material changed, false when this build has none.
// Throws when a supported write fails, so the caller can keep the old setting.
export async function applyGlassMaterial(api, on) {
  if (!(await glassSupport(api)).native) return false;
  await setNativeExperiment(api, { nativeGlass: on });
  return true;
}

async function setNativeExperiment(api, patch) {
  await new Promise((resolve, reject) => {
    const result = api.breezerPrivate.setAppearance(patch, () => {
      const error = api.runtime?.lastError;
      if (error) reject(new Error(error.message)); else resolve();
    });
    if (result && typeof result.then === 'function') result.then(resolve, reject);
  });
  // Open pages re-read appearance when this revision changes.
  await api.storage.local.set({ [APPEARANCE_REV_KEY]: Date.now() }).catch(() => {});
}

// 'glass' or 'solid' for a page surface.
export function glassMode({ enabled, fullscreen = false, reducedTransparency = false } = {}) {
  return enabled && !fullscreen && !reducedTransparency ? 'glass' : 'solid';
}

// ------------------------------------------------------------------ recent conversations

function oneLine(value, limit) {
  if (typeof value !== 'string') return '';
  const normalize = text => text.replace(/\s+/g, ' ').trim();
  // A trimmed prefix is stable once it fills the limit. Otherwise whitespace
  // may have collapsed or a space at the cut may still need a following word.
  const end = limit * 2;
  const prefix = normalize(value.slice(0, end));
  if (prefix.length >= limit || value.length <= end) return prefix.slice(0, limit);
  return normalize(value).slice(0, limit);
}

// Sidebar conversations belong to their window. Full-page conversations
// belong to the open chat tab, including when it moves to another window.
// Saved chats that are not open anywhere follow from the archive.
function openConversations(windows, chatUrl) {
  const open = [];
  for (const win of Array.isArray(windows) ? windows : []) {
    if (!Number.isInteger(win?.id) || win.incognito || (win.type ?? 'normal') !== 'normal') continue;
    open.push({ windowId: win.id, key: CONVERSATION_PREFIX + win.id, idKey: CHAT_ID_PREFIX + 'window-' + win.id });
    for (const tab of win.tabs ?? []) {
      if (Number.isInteger(tab.id) && !tab.incognito && chatUrl && tab.url === chatUrl && (!tab.pendingUrl || tab.pendingUrl === chatUrl)) {
        open.push({ windowId: win.id, tabId: tab.id, key: FULL_CHAT_PREFIX + tab.id, idKey: CHAT_ID_PREFIX + 'tab-' + tab.id });
      }
    }
  }
  return open;
}

export function pickRecentChats(saved, windows, currentWindowId, limit = MAX_RECENT_CHATS, chatUrl, archived = []) {
  return mergeChats(saved, openConversations(windows, chatUrl), currentWindowId, limit, archived);
}

function mergeChats(saved, open, currentWindowId, limit, archived) {
  const chats = [], openIds = new Set();
  for (const { key, idKey, ...location } of open) {
    if (!Array.isArray(saved?.[key])) continue;
    const summary = summarizeChat(saved[key]);
    if (!summary) continue;
    openIds.add(saved[idKey]);
    chats.push({ ...location, ...summary, current: location.windowId === currentWindowId });
  }
  for (const { id, title, preview, messages, lastActivity } of archived) {
    if (!openIds.has(id)) chats.push({ id, title, preview, messages, current: false, lastActivity });
  }
  chats.sort((a, b) => b.lastActivity - a.lastActivity || Number(b.current) - Number(a.current) || (b.windowId ?? 0) - (a.windowId ?? 0));
  return chats.slice(0, limit);
}

export async function recentChats(api = globalThis.chrome, currentWindowId, limit = MAX_RECENT_CHATS) {
  const session = api?.storage?.session;
  const archive = listChats(api).catch(() => []);
  if (!session?.get || !api?.windows?.getAll) return mergeChats({}, [], currentWindowId, limit, await archive);
  const open = openConversations(await api.windows.getAll({ populate: true }), api.runtime?.getURL?.(FULL_CHAT_PATH));
  const saved = await session.get(open.flatMap(({ key, idKey }) => [key, idKey]));
  return mergeChats(saved, open, currentWindowId, limit, await archive);
}

// ------------------------------------------------------------------ saved chats
// Transcripts stay in this profile's extension storage for seven days after the
// last message. They are never written from a private window.
//
//   chrome.storage.local['breezerChats']     { version, epoch, chats: [summary] }
//   chrome.storage.local['breezerChat.<id>'] { version, id, createdAt, lastActivity, messages }
//
// Clearing replaces the epoch. A save that began before it carries the old epoch
// and is refused, so a page or reply still finishing cannot bring a chat back.

export const CHAT_INDEX_KEY = 'breezerChats';
export const CHAT_RECORD_PREFIX = 'breezerChat.';
export const CHAT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SAVED_CHATS = 100;
export const MAX_CHAT_BYTES = 1_500_000;
// Leaves about half of the extension's 10 MB for everything else it stores.
export const MAX_SAVED_BYTES = 5_000_000;
const MAX_CHAT_MESSAGES = 60;
const CHAT_PRUNE_ALARM = 'breezer-saved-chats';

const recordKey = (id) => CHAT_RECORD_PREFIX + id;
const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const validChatId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const isTurn = (item) => ['user', 'assistant'].includes(item?.role) && typeof item.text === 'string';

function summarizeChat(messages) {
  const turns = messages.filter(isTurn);
  const first = turns.find(item => item.role === 'user' && /\S/.test(item.text));
  if (!first) return null;
  const last = turns.findLast(item => item.role === 'assistant' && /\S/.test(item.text));
  return {
    title: oneLine(first.text, 90),
    preview: last ? oneLine(last.text, 140) : '',
    messages: turns.length,
    lastActivity: Math.max(0, ...turns.slice(-MAX_CHAT_MESSAGES).map((item) => Number.isSafeInteger(item.lastActivity) ? item.lastActivity : 0)),
  };
}

// Pages and the worker share one lock, so no writer can drop another's index entry.
let chatWrites = Promise.resolve();
function withSavedChats(work) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(CHAT_INDEX_KEY, work);
  const result = chatWrites.then(work);
  chatWrites = result.catch(() => {});
  return result;
}

async function readChatIndex(api) {
  const raw = (await api.storage.local.get(CHAT_INDEX_KEY))?.[CHAT_INDEX_KEY];
  return {
    version: 1,
    epoch: typeof raw?.epoch === 'string' ? raw.epoch : '',
    chats: (Array.isArray(raw?.chats) ? raw.chats : []).filter((chat) => validChatId(chat?.id) && typeof chat.title === 'string'
      && Number.isSafeInteger(chat.lastActivity) && Number.isSafeInteger(chat.bytes)),
  };
}

const expiredChat = (chat, now) => now - chat.lastActivity >= CHAT_RETENTION_MS;
const newestFirst = (a, b) => b.lastActivity - a.lastActivity;

export async function readChatEpoch(api) {
  return (await readChatIndex(api)).epoch;
}

export async function listChats(api, now = Date.now()) {
  return (await readChatIndex(api)).chats.filter((chat) => !expiredChat(chat, now)).sort(newestFirst);
}

export async function loadChat(api, id, now = Date.now()) {
  if (!validChatId(id)) return null;
  const chat = (await readChatIndex(api)).chats.find((item) => item.id === id);
  if (!chat || expiredChat(chat, now)) return null;
  const record = (await api.storage.local.get(recordKey(id)))?.[recordKey(id)];
  return Array.isArray(record?.messages) ? { ...record, messages: record.messages.filter(isTurn) } : null;
}

// Text is kept ahead of files: older images go first, then older attachments, then older turns.
function compactMessages(messages) {
  const kept = messages.filter(isTurn).slice(-MAX_CHAT_MESSAGES).map((message) => ({ ...message }));
  const sizes = kept.map(byteLength);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  const strip = (fields) => {
    for (let index = 0; index < kept.length && total > MAX_CHAT_BYTES; index++) {
      if (!fields.some((field) => kept[index][field])) continue;
      for (const field of fields) delete kept[index][field];
      total -= sizes[index];
      sizes[index] = byteLength(kept[index]);
      total += sizes[index];
    }
  };
  strip(['generatedImage']);
  strip(['attachments', 'themeProposal']);
  while (kept.length > 1 && total > MAX_CHAT_BYTES) { total -= sizes.shift(); kept.shift(); }
  return kept;
}

async function storeChat(api, index, { id, messages, createdAt }, now) {
  const kept = compactMessages(messages);
  const summary = summarizeChat(kept);
  if (!summary) return false;
  const lastActivity = Math.min(now, summary.lastActivity || now);
  const record = { version: 1, id, createdAt, lastActivity, messages: kept };
  const chat = { id, ...summary, lastActivity, bytes: byteLength(record) };
  if (expiredChat(chat, now) || chat.bytes > MAX_SAVED_BYTES) return false;
  const write = async (budget) => {
    const others = index.chats.filter((item) => item.id !== id).sort(newestFirst);
    const chats = [chat];
    const dropped = [];
    let total = chat.bytes;
    for (const item of others) {
      if (expiredChat(item, now) || chats.length >= MAX_SAVED_CHATS || total + item.bytes > budget) { dropped.push(recordKey(item.id)); continue; }
      total += item.bytes;
      chats.push(item);
    }
    if (dropped.length) await api.storage.local.remove(dropped);
    await api.storage.local.set({ [recordKey(id)]: record, [CHAT_INDEX_KEY]: { ...index, chats } });
  };
  try { await write(MAX_SAVED_BYTES); }
  catch (error) {
    // Other features share this quota. Make room once by dropping the oldest chats.
    if (!/quota/i.test(error?.message)) throw error;
    await write(Math.max(chat.bytes, MAX_SAVED_BYTES / 4));
  }
  return true;
}

const canSaveChats = (api, id, epoch) => validChatId(id) && typeof epoch === 'string'
  && api?.extension?.inIncognitoContext !== true && typeof api?.storage?.local?.set === 'function';

// Replaces a chat's transcript with the one its page is showing.
export function saveChat(api, { id, epoch, messages }, now = Date.now()) {
  if (!canSaveChats(api, id, epoch) || !Array.isArray(messages)) return Promise.resolve(false);
  const snapshot = structuredClone(messages);
  return withSavedChats(async () => {
    const index = await readChatIndex(api);
    if (index.epoch !== epoch) return false;
    const existing = index.chats.some((chat) => chat.id === id) ? (await api.storage.local.get(recordKey(id)))?.[recordKey(id)] : null;
    return storeChat(api, index, { id, messages: snapshot, createdAt: existing?.createdAt ?? now }, now);
  });
}

// Adds a finished turn when its page may already be gone. The page's own copy wins.
export function saveChatTurn(api, { id, epoch, user, reply }, now = Date.now()) {
  if (!canSaveChats(api, id, epoch) || !isTurn(user) || !isTurn(reply)) return Promise.resolve(false);
  return withSavedChats(async () => {
    const index = await readChatIndex(api);
    if (index.epoch !== epoch) return false;
    const existing = index.chats.some((chat) => chat.id === id) ? (await api.storage.local.get(recordKey(id)))?.[recordKey(id)] : null;
    const messages = (existing?.messages ?? []).filter(isTurn);
    if (messages.some((item) => item.id === reply.id)) return false;
    const at = messages.findIndex((item) => item.id === user.id);
    const turn = [...(at < 0 ? [user] : []), { ...reply, lastActivity: now }];
    messages.splice(at < 0 ? messages.length : at + 1, 0, ...turn);
    return storeChat(api, index, { id, messages, createdAt: existing?.createdAt ?? now }, now);
  });
}

async function chatKeys(area, ...prefixes) {
  const keys = area.getKeys ? await area.getKeys() : Object.keys(await area.get(null) ?? {});
  return keys.filter(key => prefixes.some(prefix => key.startsWith(prefix)));
}

// Removes expired chats and any transcript the index no longer lists.
export function pruneChats(api, now = Date.now()) {
  return withSavedChats(async () => {
    const index = await readChatIndex(api);
    const keys = await chatKeys(api.storage.local, CHAT_RECORD_PREFIX);
    // A clock that was set forward must not keep a chat past its seven days.
    const chats = index.chats.filter((chat) => !expiredChat(chat, now) && keys.includes(recordKey(chat.id)))
      .map((chat) => chat.lastActivity > now ? { ...chat, lastActivity: now } : chat);
    const keep = new Set(chats.map((chat) => recordKey(chat.id)));
    const removed = keys.filter((key) => !keep.has(key));
    if (removed.length) await api.storage.local.remove(removed);
    if (JSON.stringify(chats) !== JSON.stringify(index.chats)) await api.storage.local.set({ [CHAT_INDEX_KEY]: { ...index, chats } });
    return removed.length;
  });
}

// Clears saved and open chats. Open chat pages see the new epoch and start over.
export function clearChats(api) {
  return withSavedChats(async () => {
    await api.storage.local.set({ [CHAT_INDEX_KEY]: { version: 1, epoch: crypto.randomUUID(), chats: [] } });
    const records = await chatKeys(api.storage.local, CHAT_RECORD_PREFIX);
    if (records.length) await api.storage.local.remove(records);
    const session = api.storage.session;
    if (typeof session?.get !== 'function' || typeof session.remove !== 'function') return;
    const prefixes = [FULL_CHAT_PREFIX, CONVERSATION_PREFIX, CHAT_ID_PREFIX, PENDING_REPLY_PREFIX];
    const keys = await chatKeys(session, ...prefixes);
    if (keys.length) await session.remove(keys);
  });
}

// The worker prunes when it starts and every few hours while the browser stays open.
export function installSavedChats(api, onCleared = () => {}) {
  if (api?.extension?.inIncognitoContext === true || typeof api?.storage?.local?.get !== 'function') return;
  const prune = () => { void pruneChats(api).catch(() => {}); };
  prune();
  if (api.alarms?.onAlarm?.addListener) {
    api.alarms.onAlarm.addListener((alarm) => { if (alarm?.name === CHAT_PRUNE_ALARM) prune(); });
    void Promise.resolve(api.alarms.create?.(CHAT_PRUNE_ALARM, { periodInMinutes: 360 })).catch(() => {});
  }
  api.storage.local.onChanged?.addListener?.((changes) => {
    const change = changes?.[CHAT_INDEX_KEY];
    if (change && typeof change.newValue?.epoch === 'string' && change.newValue.epoch !== (change.oldValue?.epoch ?? '')) onCleared(change.newValue.epoch);
  });
}

// A button that asks once before it clears. Moving away cancels it.
export function wireClearChats(button, api, { onCleared = () => {}, onError = () => {} } = {}) {
  const label = button.textContent;
  const reset = () => { delete button.dataset.confirm; button.textContent = label; };
  button.addEventListener('blur', reset);
  button.addEventListener('click', async () => {
    if (button.dataset.confirm !== 'true') {
      button.dataset.confirm = 'true';
      button.textContent = 'Clear all chats?';
      return;
    }
    reset();
    button.disabled = true;
    try { await clearChats(api); onCleared(); }
    catch (error) { onError(error); }
    finally { button.disabled = false; }
  });
}
