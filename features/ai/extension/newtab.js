import { installCommandBar } from './command-bar.js';
import { installAddressSuggestions } from './address-suggestions.js';
import { localStorageChanges } from './storage-events.js';
import { installShortcutAdder } from './shortcut-add.js';
import { ShortcutPreferences, installShortcutActions, HIDDEN_SITES_KEY, CUSTOM_SITES_KEY } from './top-sites.js';
import { startNewTabTheme } from './browser-theme.js';
import { COMPONENT_KEY, assistantState } from './assistant-component.js';
import { HAS_NATIVE_HELPER } from './platform.js';
import { PERSONALITIES, glassMode, handoffKey, listChats, openChatKey, readExperiments, recentChats, watchExperiments, wireClearChats, CHAT_INDEX_KEY, CONVERSATION_PREFIX, FULL_CHAT_PATH, FULL_CHAT_PREFIX, MAX_RECENT_CHATS, MAX_SAVED_CHATS } from './experiments.js';
// Breezer new tab: one row of frequently visited sites and what's coming up in
// Organato: one Upcoming list (exams and assignments together) and To-dos.
// The page asks the background over a 'breezer-newtab' port once on load and
// again only when Refresh is pressed; the background owns persistence and every
// HTTP call. Everything received is untrusted: text goes in with textContent
// and only http(s) URLs become links. Applied AI theme artwork paints behind the
// page in a sandboxed, inert frame.

export const PORT_NAME = 'breezer-newtab';
export const REQUEST_TIMEOUT_MS = 65000;
export const MAX_SITES = 8;
export const MAX_ITEMS = { upcoming: 8, todos: 6 };
export const SETTINGS_URL = 'workspace.html#/settings';
// The background's local copy of the Organato switches (background.js keeps the
// same name). Reading it lets an open new tab follow Settings and setup at once.
export const ORGANATO_SWITCHES_KEY = 'organato.switches.v1';
const LISTS = ['upcoming', 'todos'];
const DAY_MS = 86400000;

const text = (value, limit = 200) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '');

export function safeUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function siteLabel({ title, url }) {
  const name = text(title, 60);
  if (name) return name;
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

// Date-only values ("2026-10-30") are local calendar days, never UTC midnight.
export function parseDue(value) {
  if (typeof value !== 'string' || !value) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
export const daysUntil = (due, now) => Math.round((midnight(due) - midnight(now)) / DAY_MS);

export function relativeDay(days) {
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Due yesterday';
  return days < 0 ? `${-days} days overdue` : `In ${days} days`;
}

export function urgency(days) {
  if (days == null) return 'none';
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= 3 ? 'soon' : 'later';
}

// Organato's own ID, or null when there is none. Only a real ID can say two
// rows are the same item; matching titles never do.
const stableId = (raw) => (typeof raw?.id === 'string' || Number.isFinite(raw?.id) ? text(String(raw.id), 80) || null : null);

function normalizeItem(raw) {
  const title = raw && typeof raw === 'object' ? text(raw.title) : '';
  if (!title) return null;
  const allDay = raw.allDay === true || /^\d{4}-\d{2}-\d{2}$/.test(raw.dueAt ?? '');
  return { id: stableId(raw), title, due: parseDue(raw.dueAt), allDay, subject: text(raw.subject, 60) || null, url: safeUrl(raw.url), exam: false };
}

// Builds one list from several arrays, keeping the first copy of each ID.
// Rows from an array marked `exam` (or repeats of them) are tagged as exams.
// Soonest first; undated items keep their given order at the end.
function collect(sources, skip = new Set()) {
  const byId = new Map();
  const items = [];
  for (const { value, exam = false } of sources) {
    for (const raw of Array.isArray(value) ? value : []) {
      const item = normalizeItem(raw);
      if (!item || (item.id && skip.has(item.id))) continue;
      const known = item.id && byId.get(item.id);
      if (known) { known.exam ||= exam; continue; }
      item.exam = exam;
      if (item.id) byId.set(item.id, item);
      items.push(item);
    }
  }
  return items.sort((a, b) => (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity) || 0);
}

export function normalizeView(raw) {
  const seen = new Set();
  const topSites = [];
  for (const site of Array.isArray(raw?.topSites) ? raw.topSites : []) {
    const url = safeUrl(site?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    topSites.push({ url, title: siteLabel({ title: site.title, url }) });
    if (topSites.length === MAX_SITES) break;
  }
  const source = raw?.organato && typeof raw.organato === 'object' ? raw.organato : {};
  // Only an explicit off hides Organato here; the saved switch decides first. Off
  // never carries account state or items, even if an older answer included them.
  if (source.enabled === false) return { topSites, organato: { enabled: false, connected: false, error: null, todos: [], upcoming: [] } };
  // The background still sends exams and assignments separately, and an item
  // classified as both arrives in each. They become one Upcoming list here,
  // shown once per Organato ID. To-dos stay on their own and never repeat in
  // Upcoming, whether they are recognised by ID or by `kind: 'todo'`.
  const todos = collect([{ value: source.todos }]);
  const todoIds = new Set(todos.map((item) => item.id).filter(Boolean));
  const work = (value) => (Array.isArray(value) ? value.filter((item) => item?.kind !== 'todo') : []);
  const upcoming = collect([{ value: work(source.exams), exam: true }, { value: work(source.assignments) }], todoIds);
  // The open tab only needs the visible rows for repaints and the full totals.
  return { topSites, organato: {
    enabled: true,
    connected: source.connected === true,
    error: text(source.error, 240) || null,
    stale: source.stale === true,
    updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : null,
    cached: source.cached === true,
    syncedAt: typeof source.syncedAt === 'string' && Number.isFinite(Date.parse(source.syncedAt)) ? source.syncedAt : null,
    todos: todos.slice(0, MAX_ITEMS.todos),
    upcoming: upcoming.slice(0, MAX_ITEMS.upcoming),
    counts: { todos: todos.length, upcoming: upcoming.length },
  } };
}

export function organatoState(organato) {
  if (!organato) return 'unavailable';
  if (!organato.enabled) return 'disabled';
  const hasItems = LISTS.some((list) => organato[list].length);
  if (organato.error && !hasItems && !organato.stale && !organato.cached) return 'error';
  return !organato.connected && !hasItems ? 'setup' : 'ready';
}

// Saved data can arrive before the final live answer. Keep the port open until
// that final answer, a disconnect or the timeout.
export function requestView(api, { refresh = false, timeoutMs = REQUEST_TIMEOUT_MS, onUpdate = () => {}, onSites } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof api?.runtime?.connect !== 'function') {
      reject(new Error('Breezer is not available on this page.'));
      return;
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let port = null;
    let settled = false;
    let updates = Promise.resolve();
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { port?.disconnect(); } catch { /* already closed */ }
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Breezer took too long to answer.')), timeoutMs);
    try {
      port = api.runtime.connect({ name: PORT_NAME });
      port.onMessage.addListener((message) => {
        if (settled || message?.id !== id || !['sites', 'view'].includes(message.type)) return;
        if (message.type === 'sites' || message.pending === true) {
          updates = updates.then(() => {
            if (!settled) return message.type === 'sites' ? onSites?.(message.topSites) : onUpdate(message);
          });
          void updates.catch(error => finish(reject, error));
        } else {
          void updates.then(() => finish(resolve, message), error => finish(reject, error));
        }
      });
      port.onDisconnect.addListener(() => finish(reject, new Error('Breezer closed the connection.')));
      port.postMessage({ type: 'view', id, refresh, ...(onSites ? { earlySites: true } : {}) });
    } catch (error) {
      finish(reject, error);
    }
  });
}

// ------------------------------------------------------------------ rendering

// `content` is a list of children or, for anything else, the text.
function el(tag, className, attrs = {}, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (Array.isArray(content)) node.append(...content);
  else if (content !== undefined) node.textContent = content;
  return node;
}

const initials = (title, count) => [...title.replace(/[^\p{L}\p{N}]/gu, '')].slice(0, count).join('').toUpperCase() || '?';
const ADD_SHORTCUT = { type: 'button', popovertarget: 'shortcut-add', 'aria-haspopup': 'dialog' };

// getManifest copies the whole manifest, so the permission is read once per api.
let manifestApi, canFavicon = false;
function faviconUrl(api, url, retry = false) {
  if (manifestApi !== api) {
    manifestApi = api;
    canFavicon = Boolean(api?.runtime?.getManifest?.().permissions?.includes('favicon')) && typeof api.runtime.getURL === 'function';
  }
  return canFavicon ? api.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=64${retry ? `&retry=${Date.now()}` : ''}`) : null;
}

const FAVICON_CACHE_KEY = 'newtab.icons.v1';
const FAVICON_SIZE = 64;
const FAVICON_MAX_LENGTH = 32 * 1024;
const FAVICON_TTL_MS = 15 * 60 * 1000;

function createFaviconCache(api) {
  const storage = api?.storage?.session;
  const icons = new Map(), dirty = new Map();
  let saveTimer, defaultPng;
  const read = async () => {
    const saved = (await storage?.get(FAVICON_CACHE_KEY))?.[FAVICON_CACHE_KEY];
    return (Array.isArray(saved) ? saved.slice(-MAX_SITES).filter(Boolean) : []).filter(({ url, png, expires }) =>
      typeof url === 'string' && url.length <= 4096 && typeof png === 'string'
        && png.length <= FAVICON_MAX_LENGTH && png.startsWith('data:image/png;base64,iVBORw0KGgo') && expires > Date.now());
  };
  const remember = (cache, entry) => {
    cache.delete(entry.url);
    cache.set(entry.url, entry);
    if (cache.size > MAX_SITES) cache.delete(cache.keys().next().value);
  };
  const rasterize = img => {
    const canvas = img.ownerDocument.createElement('canvas');
    canvas.width = canvas.height = FAVICON_SIZE;
    canvas.getContext('2d').drawImage(img, 0, 0, FAVICON_SIZE, FAVICON_SIZE);
    return canvas.toDataURL('image/png');
  };
  // Chromium serves a theme-dependent generic bitmap when no site icon is known.
  const readDefault = async doc => {
    const img = doc.createElement('img');
    img.src = faviconUrl(api, 'about:blank');
    await img.decode();
    return rasterize(img);
  };
  const flush = async () => {
    saveTimer = undefined;
    const batch = [...dirty.values()];
    dirty.clear();
    const write = async () => {
      const shared = new Map((await read()).map(entry => [entry.url, entry]));
      for (const entry of batch) remember(shared, entry);
      await storage.set({ [FAVICON_CACHE_KEY]: [...shared.values()] });
    };
    const locks = globalThis.navigator?.locks;
    await (locks ? locks.request(FAVICON_CACHE_KEY, write) : write());
  };
  return {
    ready: read().then(entries => { for (const entry of entries) remember(icons, entry); }).catch(() => {}),
    get(url) {
      const icon = icons.get(url);
      return icon?.expires > Date.now() ? icon.png : null;
    },
    async accept(url, img) {
      try {
        const png = rasterize(img);
        defaultPng ??= readDefault(img.ownerDocument).catch(() => null);
        if (png === await defaultPng) return false;
        if (storage?.set && url.length <= 4096 && png.length <= FAVICON_MAX_LENGTH) {
          const entry = { url, png, expires: Date.now() + FAVICON_TTL_MS };
          remember(icons, entry);
          remember(dirty, entry);
          saveTimer ??= setTimeout(() => void flush().catch(() => {}), 30);
        }
      } catch { /* A usable image can still be shown when it can't be cached. */ }
      return true;
    },
  };
}

function appendSiteFavicon(api, site, icon, favicons, retryIcons) {
  const src = faviconUrl(api, site.url, retryIcons);
  if (!src) return;
  const img = el('img', '', { alt: '', width: '28', height: '28', decoding: 'sync' });
  let cached = favicons?.get(site.url);
  img.addEventListener('load', async () => {
    if (cached || !favicons || await favicons.accept(site.url, img)) icon.classList.add('has-icon');
    else img.remove();
  }, { once: true });
  img.addEventListener('error', () => {
    if (cached) { cached = null; img.src = src; } else img.remove();
  });
  img.src = cached || src;
  if (cached && img.complete && img.naturalWidth) icon.classList.add('has-icon');
  icon.append(img);
}

const removeButton = (site) => el('button', 'site-remove', { type: 'button', title: 'Remove shortcut', 'aria-label': `Remove ${site.title} shortcut` }, '×');

function siteTile(api, site, favicons, retryIcons) {
  const icon = el('span', 'site-icon', { 'aria-hidden': 'true' }, [el('span', 'site-monogram', {}, initials(site.title, 2))]);
  appendSiteFavicon(api, site, icon, favicons, retryIcons);
  const host = new URL(site.url).hostname.replace(/^www\./, '');
  const isHost = site.title.toLowerCase().replace(/^www\./, '') === host;
  const caption = el('span', 'site-caption', {}, [el('span', isHost ? 'site-name hostname' : 'site-name', {}, site.title)]);
  if (!isHost && site.title.length >= 36) caption.append(el('span', 'site-host', { 'aria-hidden': 'true' }, host));
  return el('li', 'site', {}, [el('a', 'site-link', { href: site.url, title: `${site.title}\n${site.url}` }, [icon, caption]), removeButton(site)]);
}

export function renderSites(api, root, sites, favicons, retryIcons) {
  if (root.documentElement?.dataset.composer === 'on') return;
  const list = root.getElementById('sites');
  const add = el('button', 'site-link site-add-button', ADD_SHORTCUT, [el('span', 'site-icon', { 'aria-hidden': 'true' }, '+'), el('span', 'site-name', {}, 'Add shortcut')]);
  list.replaceChildren(...sites.map(site => siteTile(api, site, favicons, retryIcons)), el('li', 'site site-add', {}, [add]));
  list.removeAttribute('aria-busy');
  list.hidden = false;
  root.getElementById('sites-empty').hidden = Boolean(sites.length);
}

function renderPlaceholders(root) {
  root.getElementById('sites').replaceChildren(...Array.from({ length: MAX_SITES }, () =>
    el('li', 'site placeholder', { 'aria-hidden': 'true' }, [el('span', 'site-icon'), el('span', 'site-name')])));
}

// Date formatters need locale data. Create them only when a visible row uses one.
const dateFormatter = options => {
  let formatter;
  return { format: value => (formatter ??= new Intl.DateTimeFormat(undefined, options)).format(value) };
};
const weekday = dateFormatter({ weekday: 'short' });
const monthDay = dateFormatter({ day: 'numeric', month: 'short' });
const clock = dateFormatter({ hour: 'numeric', minute: '2-digit' });
const longDate = dateFormatter({ weekday: 'long', day: 'numeric', month: 'long' });
const fullWeekday = dateFormatter({ weekday: 'long' });
const syncDate = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

// When a saved chat was last used. Chats are kept for seven days, so from six
// days back a weekday alone could mean this week's day; those show the date.
export function chatDay(time, now = Date.now()) {
  const days = daysUntil(new Date(now), new Date(time));
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days < 6 ? fullWeekday.format(time) : monthDay.format(time);
}

function itemRow(item, now, list) {
  const days = item.due ? daysUntil(item.due, now) : null;
  const stub = el('span', 'stub', { 'aria-hidden': 'true' }, list === 'upcoming' && item.due
    ? [el('span', 'stub-day', {}, String(item.due.getDate())), el('span', 'stub-week', {}, weekday.format(item.due))] : undefined);
  const when = item.due
    ? el('time', 'item-when', { datetime: item.due.toISOString() },
      [relativeDay(days), Math.abs(days) > 1 && monthDay.format(item.due), !item.allDay && clock.format(item.due)].filter(Boolean).join(', '))
    : el('span', 'item-when', {}, 'No due date');
  const meta = el('span', 'item-meta', {}, [when]);
  if (item.exam) meta.append(el('span', 'item-kind', {}, 'Exam'));
  if (item.subject) meta.append(el('span', 'item-subject', {}, item.subject));
  const title = el(item.url ? 'a' : 'span', 'item-title', item.url ? { href: item.url } : {}, item.title);
  return el('li', 'item', { 'data-urgency': urgency(days) }, [stub, el('span', 'item-body', {}, [title, meta])]);
}

const EMPTY = { upcoming: 'No exams or assignments coming up.', todos: 'Nothing on your to-do list.' };
const ACTIONS = { setup: 'Add your Organato API key in Settings', error: 'Review Organato in Settings' };

export function renderOrganato(root, organato, now = new Date(), problem = null) {
  const section = root.getElementById('organato');
  const status = root.getElementById('organato-status');
  const action = root.getElementById('organato-action');
  const lanes = root.getElementById('organato-lists');
  const state = organatoState(organato);
  const error = /\b401\b/.test(organato?.error || '') ? 'The API key was rejected. Review it in Settings.' : organato?.error;
  section.dataset.state = state;
  section.dataset.stale = String(state === 'ready' && Boolean(organato.cached || organato.stale || organato.error || problem));
  section.removeAttribute('aria-busy');
  action.replaceChildren(...(ACTIONS[state] ? [el('a', 'action-link', { href: SETTINGS_URL }, ACTIONS[state])] : []));
  action.hidden = !ACTIONS[state];
  lanes.hidden = state !== 'ready';
  status.hidden = false;

  if (state === 'disabled') {
    // The page hides the whole sheet; nothing here should be read out or focused.
    status.textContent = '';
    for (const list of root.querySelectorAll('[data-list]')) list.replaceChildren();
    for (const count of root.querySelectorAll('[data-count]')) count.textContent = '';
    return;
  }
  if (state !== 'ready') {
    status.textContent = state === 'unavailable' ? `${problem || 'Breezer could not load this section.'} Press Refresh to try again.`
      : state === 'setup' ? 'Connect Organato to see your upcoming exams, assignments and to-dos here.'
      : `Organato did not load: ${error}`;
    return;
  }

  // Ready. A refresh error with older items still on hand keeps them visible.
  const notice = organato.cached
    ? `Showing saved data${organato.syncedAt ? ` from ${syncDate.format(new Date(organato.syncedAt))}` : ''}. ${organato.error || problem ? 'Could not refresh Organato. Try Refresh on a working connection.' : 'Refreshing…'}`
    : organato.stale ? `Showing the last update${organato.updatedAt !== null ? ` (${new Date(organato.updatedAt).toLocaleString()})` : ''}. ${error || problem || 'Organato did not refresh.'}`
    : error || problem ? `Showing the last update. ${error || problem}` : '';
  if (notice) status.textContent = notice;
  status.hidden = !notice;
  for (const list of LISTS) {
    const items = organato[list], count = organato.counts[list];
    const rows = items.map((item) => itemRow(item, now, list));
    if (!count) rows.push(el('li', 'item-empty', {}, EMPTY[list]));
    else if (count > items.length) rows.push(el('li', 'item-more', {}, `${count - items.length} more in Organato`));
    lanes.querySelector(`[data-list="${list}"]`).replaceChildren(...rows);
    lanes.querySelector(`[data-count="${list}"]`).textContent = count ? String(count) : '';
    lanes.querySelector(`button[data-lane="${list}"] .lane-count`).textContent = String(count);
  }
}

// Off removes the whole Organato sheet: no heading, Refresh, rows or reserved
// space, so the date and sites have the page to themselves.
export function showOrganato(root, on) {
  root.documentElement.dataset.organato = on ? 'on' : 'off';
  root.querySelector('.sheet').hidden = !on;
}

function renderLoading(root) {
  const section = root.getElementById('organato'), status = root.getElementById('organato-status');
  section.dataset.state = 'loading';
  section.dataset.stale = 'false';
  section.setAttribute('aria-busy', 'true');
  root.getElementById('organato-lists').hidden = root.getElementById('organato-action').hidden = true;
  status.hidden = false;
  status.textContent = 'Loading your exams, assignments and to-dos…';
}

// A profile with no saved switch has never turned Organato on.
const switchedOff = (value) => value?.enabled !== true;
const OFF = normalizeView({ organato: { enabled: false } }).organato;

function renderToday(root, now) {
  const heading = root.getElementById('today'), label = longDate.format(now);
  if (heading.textContent !== label) heading.textContent = label;
}

// ------------------------------------------------------------------ experiments
// Settings > Experiments can swap the shortcut grid for one Search / Ask box and
// give the page glass surfaces. Nothing below runs its feature code until the
// stored record says that experiment is on.

// The last record this page saw, kept in page storage so a reopened tab can
// lay itself out before chrome.storage answers. chrome.storage stays the truth.
export const EXPERIMENT_MIRROR_KEY = 'breezer.newtab.experiments';

const HOST = /^(?:localhost|(?:[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]{0,61}[\p{L}\p{N}\p{M}])?\.)+(?:xn--[a-z0-9-]{2,59}|[\p{L}\p{M}]{2,63})\.?|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])(?::\d{1,5})?$/iu;

// An address the box can open directly, or null for a search or a question.
// Only one http(s) token counts, so "what is example.com" stays a search.
export function toAddress(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || /\s/.test(value) || value.length > 2048) return null;
  if (/^https?:\/\//i.test(value)) return safeUrl(value);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]+:\d+(?:[/?#]|$)/.test(value)) return null;
  const host = value.split(/[/?#]/, 1)[0];
  if (!HOST.test(host)) return null;
  const local = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[)/i.test(host);
  return safeUrl(`${local ? 'http' : 'https'}://${value}`);
}

export function startNewTabExperiments({ api = globalThis.chrome, root = document, win = globalThis, favicons } = {}) {
  const [composer, box, input, modes, send, status, style, suggestionList, suggestionCount, sitesList, chatsSection, chatsList, chatsMore, chatsClear] = [
    'composer', 'composer-form', 'composer-input', 'composer-modes', 'composer-send', 'composer-status', 'composer-style', 'composer-suggestions',
    'composer-suggestion-count', 'composer-sites', 'recent-chats', 'recent-chats-list', 'recent-chats-more', 'recent-chats-clear',
  ].map((id) => root.getElementById(id));
  let installed = false;
  const canAsk = HAS_NATIVE_HELPER && typeof api?.tabs?.update === 'function' && typeof api?.runtime?.getURL === 'function';
  const query = (text) => win.matchMedia?.(text) ?? { matches: false, addEventListener() {}, removeEventListener() {} };
  const fullscreenQuery = query('(display-mode: fullscreen)');
  const transparencyQuery = query('(prefers-reduced-transparency: reduce)');
  const forcedQuery = query('(forced-colors: active)');
  let experiments = null, haveSites = false, sites = [], windowId = null, tabId = null, mode = 'search', disposed = false;
  let windowFullscreen = false, chatsRequest = 0, allChats = false, askPort = null, openingChat = false, recoveredDraft = false;
  const cleanups = [];
  // DOM listeners and chrome.* events, both removed on dispose.
  const listen = (target, type, fn) => {
    target?.addEventListener?.(type, fn);
    cleanups.push(() => target?.removeEventListener?.(type, fn));
  };
  const subscribe = (event, fn) => {
    if (!event?.addListener) return;
    event.addListener(fn);
    cleanups.push(() => event.removeListener?.(fn));
  };

  let mirror = {};
  try { mirror = JSON.parse(globalThis.localStorage?.getItem(EXPERIMENT_MIRROR_KEY) || '{}') || {}; } catch { mirror = {}; }
  const layout = () => {
    const on = experiments ?? { newTabComposer: mirror.composer !== false, glass: mirror.glass !== false, glassOpacity: mirror.glassOpacity, personality: mirror.personality };
    const html = root.documentElement, opacity = on.glassOpacity;
    if (on.newTabComposer) html.dataset.composer = 'on'; else delete html.dataset.composer;
    if (on.personality && on.personality !== 'off' && Object.hasOwn(PERSONALITIES, on.personality)) html.dataset.personality = on.personality;
    else delete html.dataset.personality;
    html.dataset.glass = glassMode({ enabled: on.glass, fullscreen: fullscreenQuery.matches || windowFullscreen, reducedTransparency: transparencyQuery.matches || forcedQuery.matches });
    html.style.setProperty('--glass-opacity', Number.isInteger(opacity) && opacity >= 0 && opacity <= 100 ? `${opacity}%` : '67%');
  };
  layout();

  const say = (text, state = '') => { status.textContent = text; status.dataset.state = state; };
  const askable = () => installed && canAsk && experiments?.newTabComposer;

  const active = () => mode === 'search' && !openingChat;
  const guide = root.getElementById('command-guide');
  const commands = installCommandBar({
    api, root, input, listen, subscribe, say, active, askable,
    refresh(restore = true) {
      suggestions.close({ restore });
      setMode(mode);
      if (commands.enabled && active() && root.activeElement === input) suggestions.update();
    },
  });
  if (commands) cleanups.push(() => commands.dispose());
  const suggestions = installAddressSuggestions({
    commands,
    api, root, input, list: suggestionList,
    favicon: (url) => (safeUrl(url) ? faviconUrl(api, url) : null),
    isActive: active,
    onOpen: () => void submit(),
    onCount: (count) => {
      if (commands?.enabled && active()) {
        guide.textContent = commands.folder ? commands.folder + ' · Esc or Backspace to go back' : '@ Find a tab　 > Actions and folders';
      }
      suggestionCount.textContent = count ? `${count} ${count === 1 ? 'suggestion' : 'suggestions'}` : '';
    },
  });

  const placeThumb = () => {
    const checked = !modes.hidden && modes.querySelector('[aria-checked="true"]');
    if (!checked) return;
    modes.style.setProperty('--thumb-x', `${checked.offsetLeft - 3}px`);
    modes.style.setProperty('--thumb-w', `${checked.offsetWidth}px`);
  };
  // Selecting Ask starts the local helper, so the models are ready by the first
  // Send. The worker ignores a hidden or closed page and ends an unused helper.
  const releaseAsk = () => {
    const port = askPort;
    askPort = null;
    try { port?.disconnect(); } catch { /* The worker already closed it. */ }
  };
  const prewarmAsk = () => {
    if (openingChat) return;
    if (mode !== 'ask' || root.hidden || disposed) { releaseAsk(); return; }
    if (askPort) return;
    try {
      const port = api.runtime.connect({ name: 'breezer-ask' });
      askPort = port;
      port.onDisconnect?.addListener(() => { if (askPort === port) askPort = null; });
      port.postMessage({ type: 'prewarm' });
    } catch { askPort = null; }
  };
  const setMode = (next) => {
    mode = next === 'ask' && askable() ? 'ask' : 'search';
    box.dataset.mode = mode;
    if (status.dataset.state === 'hint') say('');
    if (mode === 'ask') suggestions.close({ restore: true });
    if (commands) {
      guide.hidden = !commands.enabled || mode !== 'search';
      input.setAttribute('aria-describedby', guide.hidden ? 'composer-status' : 'composer-status command-guide');
      if (guide.hidden) delete input.dataset.keyword;
    }
    for (const [name, value] of [['aria-autocomplete', 'both'], ['aria-controls', suggestionList.id]]) {
      if (mode === 'search' && (suggestions.available || commands?.enabled)) input.setAttribute(name, value);
      else input.removeAttribute(name);
    }
    for (const button of modes.querySelectorAll('[role="radio"]')) {
      const checked = button.dataset.mode === mode;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    }
    const placeholder = mode === 'ask' ? 'Ask Breezer AI anything' : commands?.enabled ? 'Search, find tabs or run a command' : experiments?.newTabClock && askable() ? 'Search the web or ask Breezer' : 'Search the web or type an address';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    send.setAttribute('aria-label', mode === 'ask' ? 'Ask Breezer AI' : 'Search');
    const preset = experiments?.personality && experiments.personality !== 'off' ? PERSONALITIES[experiments.personality] : null;
    style.hidden = !(preset && mode === 'ask');
    if (preset) {
      style.textContent = `${preset.label} replies`;
      style.title = `${preset.description} Change it in Settings.`;
    }
    placeThumb();
    prewarmAsk();
  };
  const grow = () => {
    input.style.height = '';
    if (input.value) input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  };
  const setDraft = (value) => { input.value = value; grow(); };
  // Back takes over an unsent question. Keeping it never authorizes the chat
  // tab to send it automatically; only Ask adds that timestamp.
  const keepHandoff = (prompt) => win.sessionStorage.setItem(handoffKey(tabId), JSON.stringify({ prompt }));
  const unlock = () => {
    openingChat = false;
    input.readOnly = false;
    send.disabled = false;
  };

  const renderShortcuts = (retryIcons = false, paintGrid = true) => {
    const composerOn = experiments?.newTabComposer, show = Boolean(composerOn && experiments.newTabShortcuts);
    if (paintGrid && !composerOn) {
      if (haveSites) renderSites(api, root, sites, favicons, retryIcons);
      else if (!root.getElementById('sites').firstChild) renderPlaceholders(root);
    }
    root.getElementById('shortcut-feedback').hidden = Boolean(composerOn && !experiments.newTabShortcuts);
    sitesList.hidden = !show;
    if (!show) { sitesList.replaceChildren(); return; }
    sitesList.replaceChildren(...sites.map((site) => {
      const link = el('a', 'composer-site', { href: site.url, title: site.title, 'aria-label': site.title }, [el('span', 'composer-initial', {}, initials(site.title, 1))]);
      appendSiteFavicon(api, site, link, favicons, retryIcons);
      return el('li', '', {}, [link, removeButton(site)]);
    }), el('li', '', {}, [el('button', 'composer-site composer-add', { ...ADD_SHORTCUT, 'aria-label': 'Add shortcut', title: 'Add shortcut' }, '+')]));
  };

  const openChat = async (chat) => {
    if (chat.id) { await openSavedChat(chat.id); return; }
    let targetWindow = chat.windowId;
    if (Number.isInteger(chat.tabId)) {
      const tab = await api.tabs.get(chat.tabId);
      if (tab.incognito || tab.url !== api.runtime.getURL(FULL_CHAT_PATH) || (tab.pendingUrl && tab.pendingUrl !== tab.url)) {
        throw new Error('The chat tab has navigated.');
      }
      targetWindow = (await api.tabs.update(tab.id, { active: true })).windowId;
    } else {
      // The sidebar API requires the original click gesture.
      await api.sidePanel.open({ windowId: targetWindow });
    }
    if (targetWindow !== windowId) await api.windows.update(targetWindow, { focused: true });
  };

  // Background New Tabs can receive the same chat updates. Defer the
  // window and history reads until this page is visible again.
  let chatsDirty = false;
  const renderChats = async () => {
    const request = ++chatsRequest;
    const enabled = askable() && experiments.newTabRecentChats;
    chatsDirty = enabled && root.hidden;
    if (!enabled || chatsDirty) {
      chatsSection.hidden = true;
      if (chatsList.firstChild) chatsList.replaceChildren();
      return;
    }
    let chats = [];
    // One more than the short list shows whether there is anything to expand.
    try { chats = await recentChats(api, windowId, allChats ? MAX_SAVED_CHATS * 2 : MAX_RECENT_CHATS + 1); } catch { chats = []; }
    if (disposed || request !== chatsRequest) return;
    if (chatsMore) {
      chatsMore.hidden = chats.length <= MAX_RECENT_CHATS;
      chatsMore.textContent = allChats ? 'Show fewer' : 'Show all';
      chatsMore.setAttribute('aria-expanded', String(allChats));
    }
    if (allChats) chatsList.dataset.expanded = 'true';
    else { delete chatsList.dataset.expanded; chats = chats.slice(0, MAX_RECENT_CHATS); }
    chatsSection.hidden = !chats.length;
    const focusedChat = chatsList.contains(root.activeElement) ? root.activeElement.dataset.chat : null;
    chatsList.replaceChildren(...chats.map((chat) => {
      const identity = Number.isInteger(chat.tabId) ? `tab-${chat.tabId}` : chat.id ? `saved-${chat.id}` : `window-${chat.windowId}`;
      const button = el('button', 'recent-chat', { type: 'button', 'data-chat': identity }, [
        el('span', 'recent-chat-title', {}, chat.title),
        el('span', 'recent-chat-preview', {}, chat.preview || `${chat.messages} messages`),
        el('span', 'recent-chat-where', {}, chat.id ? chatDay(chat.lastActivity) : chat.current ? 'This window' : 'Other window'),
      ]);
      button.addEventListener('click', async () => {
        if (openingChat) return;
        try { await openChat(chat); } catch {
          say('Breezer AI couldn’t open that conversation.', 'error');
          void renderChats();
        }
      });
      return el('li', '', {}, [button]);
    }));
    if (focusedChat) [...chatsList.querySelectorAll('button')].find(button => button.dataset.chat === focusedChat)?.focus({ preventScroll: true });
  };

  // Opens a saved chat here, as Ask does. An unsent question stays with this New
  // Tab for Back and never goes into the chat being opened.
  const openSavedChat = async (id) => {
    if (!Number.isInteger(tabId) || !(await listChats(api)).some((chat) => chat.id === id)) throw new Error('That chat is no longer saved.');
    if (openingChat) return;
    openingChat = true;
    try {
      if (mode === 'ask' && input.value.trim()) keepHandoff(input.value);
      win.sessionStorage.setItem(openChatKey(tabId), id);
      await api.tabs.update(tabId, { url: api.runtime.getURL(FULL_CHAT_PATH) });
    } catch (error) {
      openingChat = false;
      try { win.sessionStorage.removeItem(openChatKey(tabId)); } catch { /* Nothing was stored. */ }
      throw error;
    }
  };

  const recoverAsk = () => {
    if (!askable() || !Number.isInteger(tabId)) return;
    try {
      const draft = JSON.parse(win.sessionStorage.getItem(handoffKey(tabId)));
      if (typeof draft?.prompt !== 'string' || !draft.prompt) {
        if (recoveredDraft) { recoveredDraft = false; setDraft(''); }
        return;
      }
      keepHandoff(draft.prompt);
      recoveredDraft = true;
      input.value = draft.prompt;
      setMode('ask');
      grow();
    } catch { /* The composer can still be used if session storage is unavailable. */ }
  };

  const ask = async (text) => {
    if (!Number.isInteger(tabId)) { say('Breezer is still getting this tab ready. Try again in a moment.', 'error'); return; }
    const value = input.value;
    openingChat = input.readOnly = send.disabled = true;
    say('Opening Breezer AI…');
    try {
      win.sessionStorage.removeItem(openChatKey(tabId));
      win.sessionStorage.setItem(handoffKey(tabId), JSON.stringify({ prompt: text, createdAt: Date.now() }));
      setDraft('');
      await api.tabs.update(tabId, { url: api.runtime.getURL(FULL_CHAT_PATH) });
    } catch {
      setDraft(value);
      try {
        if (recoveredDraft) keepHandoff(value); else win.sessionStorage.removeItem(handoffKey(tabId));
      } catch { /* The question is still in the composer. */ }
      unlock();
      say('Breezer AI couldn’t open. Your question is still here. Try again.', 'error');
    }
  };

  const search = (text) => {
    if (typeof api?.search?.query !== 'function') { say('Search isn’t available here. Type a full web address instead.', 'error'); return; }
    Promise.resolve(api.search.query({ text, ...(Number.isInteger(tabId) ? { tabId } : { disposition: 'CURRENT_TAB' }) }))
      .catch(() => say('Search didn’t start. Try again.', 'error'));
  };

  const submit = async () => {
    const text = input.value.trim();
    if (openingChat) return;
    if (commands?.enabled && active()) {
      const selected = suggestions.selected();
      if (selected?.run) {
        suggestions.close({ restore: true });
        say('');
        try { await selected.run(); }
        catch (error) { say(error?.message || 'Couldn’t run that command.', 'error'); }
        return;
      }
      if (commands.folder || /^[>@]/.test(text) || input.dataset.keyword) {
        say('No matching result. Edit your search or press Esc.', 'hint');
        return;
      }
    }
    if (!text) return;
    say('');
    if (mode === 'ask') { ask(text.slice(0, 24000)); return; }
    if (suggestions.available) {
      try { await suggestions.open(); return; } catch { /* The page can still open it below. */ }
      if (disposed) return;
    }
    const address = toAddress(text);
    if (address) win.location.assign(address); else search(text.slice(0, 2048));
  };

  const start = () => {
    box.addEventListener('submit', (event) => { event.preventDefault(); void submit(); });
    // Tab in the box turns on Ask once. Escape, or a second Tab, gives the normal
    // tab order back, and returning to the box turns the shortcut on again.
    let tabAsks = true;
    input.addEventListener('focus', () => { tabAsks = true; });
    box.addEventListener('focusout', (event) => {
      if (!box.contains(event.relatedTarget)) suggestions.close({ restore: true });
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
      if (commands?.key(event, suggestions.selected())) { event.preventDefault(); grow(); return; }
      if (plain && suggestions.key(event.key)) { event.preventDefault(); grow(); return; }
      if (event.key === 'Tab') {
        if (plain && tabAsks && mode === 'search' && askable() && !openingChat) {
          event.preventDefault();
          setMode('ask');
          grow();
          say('Enter asks Breezer. Press Esc to search instead.', 'hint');
        } else suggestions.close({ restore: true });
      } else if (event.key === 'Escape' && plain) {
        tabAsks = false;
        if (mode !== 'ask' || openingChat) return;
        event.preventDefault();
        setMode('search');
        say('Enter searches again.', 'hint');
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void submit();
      }
    });
    input.addEventListener('input', () => {
      grow();
      tabAsks = true;
      if (['error', 'hint'].includes(status.dataset.state)) say('');
      if (!recoveredDraft) return;
      try {
        if (!input.value.trim()) {
          win.sessionStorage.removeItem(handoffKey(tabId));
          recoveredDraft = false;
        } else if (mode === 'ask') keepHandoff(input.value);
      } catch { /* The question is still in the composer. */ }
    });
    modes.addEventListener('click', (event) => {
      const button = event.target.closest('[role="radio"]');
      if (!button) return;
      setMode(button.dataset.mode);
      input.focus();
    });
    modes.addEventListener('keydown', (event) => {
      if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      setMode(mode === 'ask' ? 'search' : 'ask');
      modes.querySelector('[aria-checked="true"]').focus();
    });
    listen(win, 'resize', placeThumb);
    subscribe(api?.storage?.session?.onChanged, (changes) => {
      if (Object.keys(changes).some(key => key.startsWith(CONVERSATION_PREFIX) || key.startsWith(FULL_CHAT_PREFIX))) void renderChats();
    });
    subscribe(localStorageChanges(api), (changes) => { if (changes?.[CHAT_INDEX_KEY]) void renderChats(); });
    chatsMore?.addEventListener('click', () => { allChats = !allChats; void renderChats(); });
    if (chatsClear) wireClearChats(chatsClear, api, {
      onCleared: () => { say('Chats cleared.'); input.focus({ preventScroll: true }); void renderChats(); },
      onError: () => say('Breezer AI couldn’t clear your chats. Try again.', 'error'),
    });
    const isListed = (id) => chatsList.querySelector(`[data-chat="tab-${id}"]`);
    subscribe(api.tabs?.onUpdated, (id, { url }) => {
      if (url && (isListed(id) || url === api.runtime.getURL(FULL_CHAT_PATH))) void renderChats();
    });
    subscribe(api.tabs?.onRemoved, (id) => { if (isListed(id)) void renderChats(); });
    subscribe(api.tabs?.onAttached, (id, { newWindowId }) => {
      if (id === tabId) windowId = newWindowId;
      void renderChats();
    });
    // Fonts can change button widths after the first layout.
    void root.fonts?.ready?.then(() => { if (!disposed) placeThumb(); });
    win.requestAnimationFrame?.(() => { modes.dataset.ready = 'true'; });
  };

  const clock = root.getElementById('newtab-clock');
  let tick, timeFormat;
  function syncClock() {
    clearTimeout(tick);
    if (!clock || disposed) return;
    clock.hidden = !experiments?.newTabClock;
    if (clock.hidden) delete root.documentElement.dataset.clock;
    else root.documentElement.dataset.clock = 'on';
    if (clock.hidden || root.hidden) return;
    const now = new Date();
    timeFormat ??= new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
    clock.dateTime = now.toISOString();
    clock.textContent = timeFormat.format(now);
    renderToday(root, now);
    tick = setTimeout(syncClock, 60000 - now.getTime() % 60000);
  }
  listen(root, 'visibilitychange', syncClock);
  cleanups.push(() => clearTimeout(tick));

  const apply = (next) => {
    experiments = next;
    syncClock();
    mirror = { version: 2, composer: next.newTabComposer, clock: next.newTabClock, glass: next.glass, glassOpacity: next.glassOpacity, personality: next.personality };
    try { globalThis.localStorage?.setItem(EXPERIMENT_MIRROR_KEY, JSON.stringify(mirror)); } catch { /* per-viewer convenience only */ }
    layout();
    delete root.documentElement.dataset.layoutPending;
    modes.hidden = !askable();
    composer.setAttribute('aria-label', modes.hidden ? 'Web search' : 'Search or ask');
    setMode(mode);
    renderShortcuts();
    void renderChats();
  };

  // Glass follows fullscreen: the display-mode query covers browser fullscreen,
  // and the window state covers platforms where it does not match.
  const checkWindow = async () => {
    if (!experiments?.glass || typeof api?.windows?.getCurrent !== 'function') return;
    try { windowFullscreen = (await api.windows.getCurrent())?.state === 'fullscreen'; } catch { windowFullscreen = false; }
    if (!disposed) layout();
  };
  const onLayoutChange = () => { layout(); void checkWindow(); };
  for (const media of [fullscreenQuery, transparencyQuery, forcedQuery]) listen(media, 'change', onLayoutChange);
  listen(win, 'resize', onLayoutChange);

  const focusSearch = () => {
    if (disposed || root.hidden) return;
    root.removeEventListener('visibilitychange', focusSearch);
    if (root.activeElement === root.body) input.focus({ preventScroll: true });
  };
  listen(win, 'pageshow', (event) => {
    if (!event.persisted) { focusSearch(); return; }
    if (openingChat) setMode('search');
    unlock();
    say('');
    recoverAsk();
    prewarmAsk();
    void renderChats();
  });
  listen(root, 'visibilitychange', () => {
    prewarmAsk();
    if (!root.hidden && chatsDirty) void renderChats();
  });
  cleanups.push(releaseAsk);
  listen(root, 'visibilitychange', focusSearch);
  start();
  focusSearch();
  cleanups.push(watchExperiments(api, apply));
  let revision = 0;
  const refreshAssistant = async () => {
    const stamp = ++revision;
    const state = await assistantState(api);
    if (disposed || revision !== stamp) return;
    installed = Boolean(state);
    if (experiments) apply(experiments);
  };
  subscribe(localStorageChanges(api), changes => { if (changes[COMPONENT_KEY]) void refreshAssistant(); });
  const ready = Promise.all([
    readExperiments(api), refreshAssistant(),
    Promise.resolve(api?.tabs?.getCurrent?.()).then((tab) => { windowId = tab?.windowId ?? null; tabId = tab?.id ?? null; }, () => {}),
  ]).then(([value]) => {
    if (disposed) return;
    if (!experiments) apply(value);
    recoverAsk();
    focusSearch();
    void checkWindow();
  });

  return {
    ready,
    setSites(next, retryIcons) { haveSites = true; sites = Array.isArray(next) ? next : []; renderShortcuts(retryIcons, false); },
    dispose() {
      disposed = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

// ------------------------------------------------------------------ page

export function startNewTab({ api = globalThis.chrome, root = document, now = () => new Date() } = {}) {
  const favicons = createFaviconCache(api);
  const experiments = startNewTabExperiments({ api, root, favicons });
  const lanes = root.getElementById('organato-lists');
  const laneButtons = lanes.querySelectorAll('.agenda-switch button');
  for (const button of laneButtons) {
    button.addEventListener('click', () => {
      lanes.dataset.lane = button.dataset.lane;
      for (const choice of laneButtons) choice.setAttribute('aria-pressed', String(choice === button));
    });
  }
  let view = null, problem = null, pending = false, again = false, disposed = false, midnightTimer;
  // The saved switch wins over any answer: turning Organato off hides it at
  // once, including over an answer still on its way.
  let off = !HAS_NATIVE_HELPER, switchesChanged = false, organatoDay;
  const refreshButton = root.getElementById('refresh');
  const shortcuts = new ShortcutPreferences(api);
  const status = root.getElementById('shortcut-status'), undo = root.getElementById('shortcut-undo'), reset = root.getElementById('sites-reset');
  let allSites = null, visibleSites = null, paintedSites = null, siteRevision = 0, undoKey, undoUrl;
  const filterSites = async (reload = false) => {
    if (disposed) return;
    const revision = ++siteRevision;
    if (reload) await shortcuts.load();
    if (disposed) return;
    const [sites] = await Promise.all([shortcuts.filter(allSites, MAX_SITES), favicons.ready]);
    if (disposed || revision !== siteRevision || !allSites) return;
    visibleSites = normalizeView({ topSites: sites }).topSites;
    return revision;
  };
  const updateSites = async () => {
    await filterSites(true);
    paint({ sitesOnly: true });
  };
  // Runs a shortcut change, then says how it went.
  const shortcutAction = async (change, done, failed) => {
    try { await change(); await updateSites(); done(); } catch { status.textContent = failed; }
  };
  installShortcutAdder({ api, root, preferences: shortcuts, update: updateSites });
  const disposeShortcuts = installShortcutActions({ root, remove: site => shortcutAction(async () => { undoKey = await shortcuts.hide(site.url); undoUrl = site.url; }, () => {
    status.textContent = 'Shortcut removed.'; undo.hidden = false; undo.focus();
  }, 'Could not save shortcut preferences. Try again.') });
  undo.addEventListener('click', () => undoKey && shortcutAction(() => shortcuts.restore(undoKey), () => {
    undoKey = null; undo.hidden = true; status.textContent = 'Shortcut restored.';
    // Undo has gone, so the keyboard continues from the shortcut it brought back.
    [...root.querySelectorAll('.site-link, .composer-site')].find(link => link.href === undoUrl && link.offsetParent)?.focus();
  }, 'Could not restore the shortcut. Try again.'));
  reset.addEventListener('click', () => shortcutAction(() => shortcuts.reset(), () => {
    undoKey = null; undo.hidden = true; status.textContent = 'Shortcuts restored.';
  }, 'Could not restore shortcuts. Try again.'));
  const changed = (changes) => {
    if (changes[HIDDEN_SITES_KEY] || changes[CUSTOM_SITES_KEY]) void updateSites().catch(() => { status.textContent = 'Could not refresh shortcuts. Reload this tab to try again.'; });
    if (!HAS_NATIVE_HELPER || !changes[ORGANATO_SWITCHES_KEY]) return;
    switchesChanged = true;
    const nowOff = switchedOff(changes[ORGANATO_SWITCHES_KEY].newValue);
    if (nowOff === off) return;
    off = nowOff;
    if (off) { paint(); return; }
    // Turned back on: show the loading sheet and ask again.
    if (view) view.organato = undefined;
    showOrganato(root, true);
    renderLoading(root);
    void load(false);
  };
  const storageChanges = localStorageChanges(api);
  storageChanges?.addListener(changed);
  const dispose = (event) => {
    // A back-forward cached page will resume with its existing listeners.
    if (event?.persisted) return;
    disposed = true;
    again = false;
    siteRevision++;
    clearTimeout(midnightTimer);
    disposeShortcuts();
    experiments.dispose();
    storageChanges?.removeListener(changed);
    globalThis.removeEventListener?.('pagehide', dispose);
  };
  globalThis.addEventListener?.('pagehide', dispose);

  const paint = ({ sitesOnly = false, retryIcons = false } = {}) => {
    if (disposed) return;
    const at = now();
    refreshButton.hidden = refreshButton.disabled = pending || off || organatoState(view?.organato) === 'setup';
    renderToday(root, at);
    if (visibleSites && (retryIcons || paintedSites?.length !== visibleSites.length ||
        visibleSites.some((site, index) => site.url !== paintedSites[index].url || site.title !== paintedSites[index].title))) {
      renderSites(api, root, visibleSites, favicons, retryIcons);
      paintedSites = visibleSites;
      experiments.setSites(visibleSites, retryIcons);
    }
    if (visibleSites?.length === 0) {
      root.getElementById('sites-empty').textContent = shortcuts.hidden.size
        ? 'No visible shortcuts. Restore shortcuts or visit more sites.'
        : 'Sites you visit often will appear here.';
    }
    reset.hidden = shortcuts.hidden.size === 0;
    const calendarDay = midnight(at);
    if (sitesOnly && organatoDay === calendarDay) return;
    if (off) { showOrganato(root, false); renderOrganato(root, OFF, at); organatoDay = calendarDay; return; }
    // Still waiting for the first answer (or the one after turning back on).
    if (!view || view.organato === undefined) { showOrganato(root, true); return; }
    showOrganato(root, view.organato?.enabled !== false);
    renderOrganato(root, view.organato, at, problem);
    organatoDay = calendarDay;
  };

  // A saved "off" hides the sheet before anything paints, so it never flashes.
  // It is read alongside the first request rather than before it.
  const saved = Promise.resolve(HAS_NATIVE_HELPER && api?.storage?.local?.get?.(ORGANATO_SWITCHES_KEY)).then((value) => {
    if (!switchesChanged && switchedOff(value?.[ORGANATO_SWITCHES_KEY])) off = true;
  }, () => {}).then(() => { if (!disposed) showOrganato(root, !off); });

  const load = async (refresh) => {
    if (disposed) return;
    if (pending) { again = true; return; }
    pending = refreshButton.disabled = refreshButton.hidden = true;
    refreshButton.setAttribute('aria-busy', 'true');
    // Early sites, the cached dashboard and the final reply can carry the
    // same recommendations. Reuse only a completed filter for this request,
    // and only while shortcut preferences have not changed.
    let filteredRevision;
    const acceptSites = async sites => {
      if (disposed) return;
      const next = Array.isArray(sites) ? sites : [];
      if (filteredRevision === siteRevision && next.length === allSites.length &&
          next.every((site, i) => site?.url === allSites[i]?.url && site?.title === allSites[i]?.title)) return;
      allSites = next;
      filteredRevision = await filterSites();
    };
    const recoverSites = async () => {
      if (allSites?.length) return;
      let sites;
      try { sites = await api.topSites?.get(); } catch { /* Visits may be unavailable. */ }
      await acceptSites(sites);
    };
    const accept = async result => {
      if (disposed) return;
      if (result.dashboardEnabled === false) {
        globalThis.location.replace('chrome://new-tab-page/');
        return;
      }
      if (result.organato?.error && !result.topSites?.length) await recoverSites();
      else await acceptSites(result.topSites);
      if (disposed) return;
      view = normalizeView({ organato: result.organato });
      problem = null;
    };
    try {
      const preferences = Promise.all([shortcuts.load(), saved]);
      const [result] = await Promise.all([requestView(api, {
        refresh,
        onSites: async sites => {
          await preferences;
          await acceptSites(sites);
          paint({ sitesOnly: true });
        },
        onUpdate: async cached => {
          await preferences;
          await accept(cached);
          paint();
        },
      }), preferences]);
      await accept(result);
    } catch (error) {
      if (disposed) return;
      problem = text(error?.message, 160) || null;
      if (!view) view = { organato: null };
      if (!visibleSites) await recoverSites();
    } finally {
      pending = false;
      if (!disposed) {
        refreshButton.disabled = false;
        refreshButton.removeAttribute('aria-busy');
      }
    }
    await saved;
    if (disposed) return;
    paint({ retryIcons: refresh });
    root.documentElement.dataset.loaded = 'true';
    // A switch flipped on while an answer was in flight asks once more.
    if (again) { again = false; if (!off) await load(false); }
  };

  // "Today" and "Tomorrow" move at midnight; repaint without asking again.
  const scheduleMidnight = () => {
    if (disposed) return;
    const at = now();
    const next = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime() - at.getTime();
    midnightTimer = setTimeout(() => { paint(); scheduleMidnight(); }, next + 1000);
  };

  renderToday(root, now());
  if (root.documentElement.dataset.composer !== 'on') renderPlaceholders(root);
  refreshButton.addEventListener('click', () => void load(true));
  scheduleMidnight();
  return load(false);
}

if (typeof document !== 'undefined' && document.getElementById('organato')) {
  startNewTabTheme();
  void startNewTab();
}
