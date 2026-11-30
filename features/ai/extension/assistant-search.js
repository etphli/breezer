import { maskSecrets } from './research-sources.js';
import { localStorageChanges } from './storage-events.js';

export const SEARCH_KEY = 'breezer.assistant.braveSearchKey';
const MAX_RESPONSE = 512 * 1024;
const SEARCH_LIMIT = 6;
export const validSearchKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{12,128}$/.test(value);

export async function searchPublicWeb({ key, query, kind, freshness, signal, fetcher = fetch }) {
  if (!validSearchKey(key)) throw new Error('Add a Brave Search API key in Settings under Assistant.');
  if (typeof query !== 'string' || !query.trim() || query.length > 400 || query.trim().split(/\s+/).length > 50) {
    throw new Error('Use a public search query of up to 400 characters and 50 words.');
  }
  if (!['web', 'news'].includes(kind)) throw new Error('Unknown search type.');
  const url = new URL(`https://api.search.brave.com/res/v1/${kind}/search`);
  url.search = new URLSearchParams({ q: query.trim(), count: String(SEARCH_LIMIT), safesearch: 'moderate' });
  if (['pd', 'pw', 'pm', 'py'].includes(freshness)) url.searchParams.set('freshness', freshness);
  if (kind === 'web') {
    url.searchParams.set('result_filter', 'web');
    url.searchParams.set('text_decorations', 'false');
  }
  const response = await fetcher(url, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  }).catch(() => { throw new Error('Couldn’t reach Brave Search. Try again.'); });
  if ([401, 403, 422].includes(response.status)) throw new Error('Brave Search rejected this request. Check your API key and search query.');
  if (response.status === 429) throw new Error('Brave Search reached its request limit. Try again later.');
  if (!response.ok || !response.body) throw new Error('Brave Search is unavailable. Try again.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE) throw new Error('Search response is too large.');
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch {
    await reader.cancel().catch(() => {});
    throw new Error('Couldn’t read the Brave Search response.');
  } finally {
    reader.releaseLock();
  }
  let payload;
  try { payload = JSON.parse(body); }
  catch { throw new Error('Brave Search returned an unreadable response.'); }
  const list = kind === 'web' ? payload?.web?.results : payload?.results;
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.slice(0, SEARCH_LIMIT).flatMap(item => {
    const url = readableSourceURL(item?.url, 2048);
    if (!url || seen.has(url.href)) return [];
    seen.add(url.href);
    return [{
      url: url.href,
      title: searchText(item.title, 180) || url.hostname,
      text: searchText(item.description, 700),
      kind,
    }];
  });
}

function searchText(value, limit) {
  return typeof value === 'string' ? maskSecrets(value.replace(/<\/?(?:strong|b|em|mark)>/gi, '')).trim().slice(0, limit) : '';
}

export function readableSourceURL(value, limit = 4096) {
  if (typeof value !== 'string' || value.length > limit) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function sourceExcerpt(text, focus) {
  const query = typeof focus === 'string' && focus.length <= 120 ? focus.trim().toLowerCase() : '';
  const match = query ? text.toLowerCase().indexOf(query) : -1;
  const start = Math.max(0, match - 120);
  return {
    text: (start > 0 ? '…' : '') + text.slice(start, start + 640).trim() + (text.length > start + 640 ? '…' : ''),
    match: match !== -1,
  };
}

export function renderSourcePreviews(body, previews) {
  if (!Array.isArray(previews)) return;
  const doc = body.ownerDocument;
  for (const source of previews.slice(0, 3)) {
    const url = readableSourceURL(source?.url);
    if (!url || typeof source.title !== 'string' || typeof source.text !== 'string') continue;
    const card = doc.createElement('details');
    card.className = 'source-preview';
    const heading = doc.createElement('summary');
    const title = doc.createElement('strong');
    title.textContent = source.title.slice(0, 180) || url.hostname;
    const site = doc.createElement('span');
    const label = source.kind === 'tab' ? 'Tab excerpt' : source.kind === 'news' ? 'News snippet' : 'Search snippet';
    site.textContent = `${label} · ${url.hostname}`;
    heading.append(title, site);
    const content = doc.createElement('p');
    content.textContent = source.text.slice(0, 700) || 'No excerpt available.';
    const link = doc.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open in a new tab';
    card.append(heading, content, link);
    card.addEventListener('toggle', () => {
      if (card.open) card.scrollIntoView({ block: 'nearest' });
    });
    body.append(card);
  }
}

export async function mountSearchSettings(api, doc) {
  const field = doc.getElementById('brave-search-key');
  const save = doc.getElementById('brave-search-save');
  const remove = doc.getElementById('brave-search-remove');
  const status = doc.getElementById('brave-search-status');
  let busy = false;
  let revision = 0;
  const paint = key => {
    const saved = validSearchKey(key);
    status.textContent = saved ? 'API key saved on this device.' : 'No API key saved.';
    remove.disabled = busy || !saved;
    return saved;
  };
  let saved = false;
  const read = async () => {
    const at = ++revision;
    const values = await api.storage.local.get(SEARCH_KEY);
    if (at === revision) saved = paint(values[SEARCH_KEY]);
  };
  const changes = localStorageChanges(api);
  const onChange = updates => {
    if (!Object.hasOwn(updates, SEARCH_KEY)) return;
    revision++;
    saved = paint(updates[SEARCH_KEY].newValue);
  };
  changes?.addListener(onChange);
  doc.defaultView?.addEventListener('pagehide', () => changes?.removeListener(onChange), { once: true });
  const update = async key => {
    if (busy) return;
    if (key !== null && !validSearchKey(key)) {
      status.textContent = 'Enter a valid Brave Search API key.';
      field.focus();
      return;
    }
    busy = field.disabled = save.disabled = remove.disabled = true;
    try {
      if (key === null) await api.storage.local.remove(SEARCH_KEY);
      else await api.storage.local.set({ [SEARCH_KEY]: key });
      field.value = '';
      await read();
    } catch {
      status.textContent = 'Couldn’t save the change. Try again.';
    } finally {
      busy = field.disabled = save.disabled = false;
      remove.disabled = !saved;
    }
  };
  save.addEventListener('click', () => void update(field.value.trim()));
  remove.addEventListener('click', () => void update(null));
  save.disabled = true;
  try { await read(); }
  catch { status.textContent = 'Couldn’t read the saved search settings.'; }
  finally { save.disabled = false; }
}
