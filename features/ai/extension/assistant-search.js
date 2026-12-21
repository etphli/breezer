import { maskSecrets } from './research-sources.js';
import { localStorageChanges } from './storage-events.js';

export const SEARCH_KEY = 'breezer.assistant.braveSearchKey';
const MAX_RESPONSE = 512 * 1024;
const SEARCH_LIMIT = 8;
// Use the index's own thumbnail proxy. Opening a result page or contacting
// its origin to obtain a logo would disclose the lookup to that site.
export const searchIcon = url => typeof url === 'string' && url.length < 2048 &&
  /^https:\/\/imgs\.search\.brave\.com\/[a-zA-Z0-9_:./=-]+$/.test(url) ? url : undefined;
const BRAVE_WEB = 'https://search.brave.com';
const COMMONS = 'https://commons.wikimedia.org';
const WIKIPEDIA = 'https://en.wikipedia.org';
const COMMONS_IMAGE_ORIGINS = new Set(['https://upload.wikimedia.org', 'https://thumb.wikimedia.org']);
const FRESHNESS = new Set(['pd', 'pw', 'pm', 'py']);
export const validSearchKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{12,128}$/.test(value);

export function publicSearchQuery(query) {
  if (typeof query !== 'string' || !query.trim() || query.length > 400 || query.trim().split(/\s+/).length > 50 ||
      /[\u0000-\u001f\u007f]/.test(query)) {
    throw new Error('Use a public search query of up to 400 characters and 50 words.');
  }
  if (maskSecrets(query) !== query) throw new Error('Remove private information from the search query.');
  return query.trim();
}

// A model can see earlier turns and the user's profile. Automatic queries
// may use public words from the current message only, plus lookup qualifiers.
export function automaticQuery(message, query, results = []) {
  const terms = value => value.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  const allowed = new Set(terms(message));
  // A follow-up can name a publisher already found by this public search.
  const publishers = new Set(results.flatMap(item => terms(item.site || new URL(item.url).hostname)));
  const qualifiers = new Set('official documentation docs website current latest news release notes guide reference'.split(' '));
  const words = terms(query);
  if (maskSecrets(message) !== message || /(?:https?:\/\/|@|\b\d{6,}\b|\b(?:password|secret|token|passcode|otp|api[ _-]?key)\b)/i.test(message) ||
      /[^\p{L}\p{M}\p{N} ._+#"'-]/u.test(query) || !words.some(word => allowed.has(word)) ||
      words.some(word => !allowed.has(word) && !qualifiers.has(word) && !publishers.has(word))) {
    throw new Error('Use only public keywords from the current question. Leave out private details.');
  }
  return query;
}

export async function searchPublicWeb({ key, query, kind, freshness, signal, fetcher = fetch, onFallback }) {
  query = publicSearchQuery(query);
  if (kind === 'image') return searchCommons(query, signal, fetcher);
  if (!['web', 'news'].includes(kind)) throw new Error('Unknown search type.');
  if (!validSearchKey(key)) {
    const url = new URL(kind === 'news' ? '/news' : '/search', BRAVE_WEB);
    url.search = new URLSearchParams({ q: query, safesearch: 'moderate' });
    if (FRESHNESS.has(freshness)) url.searchParams.set('tf', freshness);
    try {
      const html = await readSearchResponse(url, { Accept: 'text/html' }, signal, fetcher, 'Brave Search');
      return parseBraveResults(html, kind);
    } catch (error) {
      if (kind !== 'web' || FRESHNESS.has(freshness) || signal?.aborted) throw error;
      onFallback?.('Bing');
      const web = await searchBing(query, signal, fetcher).catch(() => []);
      if (web.length) return web;
      if (signal?.aborted) throw error;
      onFallback?.('Wikipedia');
      const fallback = await searchWikipedia(query, signal, fetcher).catch(() => []);
      if (!fallback.length) throw error;
      return fallback;
    }
  }
  const url = new URL(`https://api.search.brave.com/res/v1/${kind}/search`);
  url.search = new URLSearchParams({ q: query, count: String(SEARCH_LIMIT), safesearch: 'moderate' });
  if (FRESHNESS.has(freshness)) url.searchParams.set('freshness', freshness);
  if (kind === 'web') {
    url.searchParams.set('result_filter', 'web');
    url.searchParams.set('text_decorations', 'false');
  }
  const body = await readSearchResponse(url, { Accept: 'application/json', 'X-Subscription-Token': key }, signal, fetcher, 'Brave Search API');
  const payload = readJSON(body, 'Brave Search API');
  return normalizeResults(kind === 'web' ? payload?.web?.results : payload?.results, kind);
}

// A second keyless index for ordinary web queries. Its RSS feed has no
// freshness filter, so it cannot substitute for a dated or news search.
async function searchBing(query, signal, fetcher) {
  const url = new URL('https://www.bing.com/search');
  url.search = new URLSearchParams({ format: 'rss', q: query, safeSearch: 'Moderate' });
  const feed = await readSearchResponse(url, { Accept: 'application/rss+xml' }, signal, fetcher, 'Bing');
  const items = [];
  for (const [, item] of feed.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const field = tag => markupText(item.split('<' + tag + '>')[1]?.split('</' + tag + '>')[0] || '');
    items.push({ url: field('link'), title: field('title'), description: field('description') });
  }
  return normalizeResults(items, 'web');
}

async function readSearchResponse(url, headers, signal, fetcher, provider) {
  const deadline = AbortSignal.timeout(12000);
  const response = await fetcher(url, {
    headers,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  }).catch(() => { throw new Error(`Couldn’t reach ${provider}. Try again.`); });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new Error(`${provider} reached its request limit. Try again later.`);
    if (headers['X-Subscription-Token'] && [401, 403, 422].includes(response.status)) {
      throw new Error('Brave Search rejected the request. Check or remove the optional key in Assistant settings.');
    }
    throw new Error(`${provider} is unavailable. Try again.`);
  }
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
    throw new Error(`Couldn’t read the ${provider} response.`);
  } finally {
    reader.releaseLock();
  }
  return body;
}

function readJSON(body, provider) {
  try { return JSON.parse(body); }
  catch { throw new Error(`${provider} returned an unreadable response.`); }
}

function normalizeResults(list, kind) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.slice(0, SEARCH_LIMIT).flatMap(item => {
    const url = readableSourceURL(item?.url, 2048);
    if (!url || seen.has(url.href)) return [];
    seen.add(url.href);
    const icon = searchIcon(item.profile?.img);
    return [{
      ...(icon ? { icon } : {}),
      url: url.href,
      title: searchText(item.title, 180) || url.hostname,
      text: searchText(item.description, 700),
      kind,
      ...(item.site ? { site: item.site } : {}),
    }];
  });
}

const ENTITIES = new Map(Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }));

function decodeEntities(value) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,5});/gi, (entity, name) => {
    if (!name.startsWith('#')) return ENTITIES.get(name.toLowerCase()) ?? entity;
    const hex = name[1].toLowerCase() === 'x';
    const point = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : entity;
  });
}

const markupText = value => decodeEntities(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

// The extension worker has no DOM. Read only the fields in Brave's server-rendered
// result cards. Never load the markup or the result pages in a hidden browser tab.
function parseBraveResults(html, kind) {
  const chunks = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .split(/<div\b[^>]*\bdata-type="(?:web|news)"[^>]*>/gi).slice(1);
  const results = [];
  for (const chunk of chunks) {
    const anchor = chunk.match(/<a\b(?=[^>]*\bclass="(?:[^"]*\s)?l1(?:\s[^"]*)?")[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    const title = anchor?.[2].match(/<div\b[^>]*\bclass="title(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/i);
    if (!title) continue;
    const href = decodeEntities(anchor[1]);
    // Brave wraps some web links in its own redirect. Keep the actual href and
    // show the publisher displayed by Brave when the target is wrapped.
    const wrapped = /^\/go\/v1\/[a-zA-Z0-9_-]{1,1800}$/.test(href);
    const cite = wrapped ? anchor[2].match(/<cite\b[^>]*>([\s\S]*?)<\/cite>/i) : null;
    const site = cite && readableSourceURL(markupText(cite[1]).split(/[\s›]/, 1)[0])?.hostname;
    const snippet = chunk.slice(anchor.index + anchor[0].length).match(kind === 'news'
      ? /<div\b[^>]*\bclass="description\s[^"]*"[^>]*>([\s\S]*?)<\/div>/i
      : /<div\b[^>]*\bclass="content\s[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const img = anchor[2].match(/<img\b(?=[^>]*\bclass="favicon-background\b)[^>]*\bsrc="([^"]+)"/i)?.[1];
    results.push({ profile: { img }, url: wrapped ? BRAVE_WEB + href : href, title: markupText(title[1]), description: markupText(snippet?.[1] ?? ''), site });
  }
  const normalized = normalizeResults(results, kind);
  if (!normalized.length && !/(?:no results found|couldn.t find any results)/i.test(html)) {
    throw new Error('Brave Search didn’t return readable results. Try a different query or open the results in a tab.');
  }
  return normalized;
}

async function searchCommons(query, signal, fetcher) {
  const url = new URL('/w/api.php', COMMONS);
  url.search = new URLSearchParams({
    action: 'query', generator: 'search', gsrnamespace: '6', gsrlimit: '6', gsrsearch: query + ' filetype:bitmap',
    prop: 'imageinfo', iiprop: 'url|thumbmime', iiurlwidth: '640', format: 'json', formatversion: '2',
  });
  const body = await readSearchResponse(url, { Accept: 'application/json' }, signal, fetcher, 'Wikimedia Commons');
  const payload = readJSON(body, 'Wikimedia Commons');
  if (payload?.error) throw new Error('Wikimedia Commons couldn’t run this image search.');
  if (!Array.isArray(payload?.query?.pages)) return [];
  return [...payload.query.pages].sort((a, b) => a?.index - b?.index).slice(0, 6).flatMap(page => {
    const info = page?.imageinfo?.[0];
    const image = commonsImageURL(info?.thumburl);
    const source = commonsFileURL(info?.descriptionurl);
    if (!image || !source || !['image/jpeg', 'image/png', 'image/webp'].includes(info?.thumbmime)) return [];
    const title = searchText(typeof page.title === 'string' ? page.title.replace(/^File:|\.[a-z0-9]+$/gi, '').replace(/_/g, ' ') : '', 180);
    return [{ url: source.href, title: title || 'Wikimedia Commons image', text: '', kind: 'image', image: image.href }];
  });
}

async function searchWikipedia(query, signal, fetcher) {
  const url = new URL('/w/api.php', WIKIPEDIA);
  url.search = new URLSearchParams({
    action: 'query', list: 'search', srsearch: query, srlimit: '6', srprop: 'snippet', format: 'json', formatversion: '2',
  });
  const body = await readSearchResponse(url, { Accept: 'application/json' }, signal, fetcher, 'Wikipedia');
  const { query: data } = readJSON(body, 'Wikipedia') ?? {};
  if (!Array.isArray(data?.search)) return [];
  return normalizeResults(data.search.slice(0, SEARCH_LIMIT).flatMap(item => {
    if (!Number.isSafeInteger(item?.pageid) || item.pageid < 1) return [];
    return [{
      url: WIKIPEDIA + '/?curid=' + item.pageid, title: item.title,
      description: typeof item.snippet === 'string' ? markupText(item.snippet) : '', site: 'Wikipedia',
    }];
  }), 'web').map(result => ({ ...result, scope: 'encyclopedia' }));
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

export function commonsImageURL(value) {
  const url = readableSourceURL(value, 2048);
  if (!url || !COMMONS_IMAGE_ORIGINS.has(url.origin) || !url.pathname.startsWith('/wikipedia/commons/')) return null;
  url.search = '';
  url.hash = '';
  return url;
}

export function commonsFileURL(value) {
  const url = readableSourceURL(value, 2048);
  return url?.origin === COMMONS && url.pathname.startsWith('/wiki/File:') ? url : null;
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
  for (const source of previews.filter(source => source?.url && source.kind !== 'image').slice(0, 3)) {
    const url = readableSourceURL(source?.url);
    if (!url || typeof source.title !== 'string' || typeof source.text !== 'string') continue;
    const card = doc.createElement('details');
    card.className = 'source-preview';
    const heading = doc.createElement('summary');
    const title = doc.createElement('strong');
    title.textContent = source.title.slice(0, 180) || url.hostname;
    const site = doc.createElement('span');
    const label = source.kind === 'tab' ? 'Tab excerpt' : source.kind === 'news' ? 'News snippet' : 'Search snippet';
    site.textContent = `${label} · ${source.site || url.hostname}`;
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

export function renderSearchSources(body, sources) {
  const results = sources?.filter(source => /^W\d+$/.test(source?.sourceId) && source.kind !== 'image');
  if (!results?.length) return;
  const doc = body.ownerDocument;
  const shelf = doc.createElement('details');
  shelf.className = 'source-preview search-sources';
  const heading = doc.createElement('summary');
  const list = doc.createElement('ul');
  for (const source of results.slice(0, 3 * SEARCH_LIMIT)) {
    const url = readableSourceURL(source.url);
    if (!url) continue;
    const row = doc.createElement('li');
    const link = doc.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = source.title || url.hostname;
    const site = doc.createElement('span');
    site.textContent = source.site || url.hostname;
    row.append(link, site);
    list.append(row);
  }
  if (!list.childElementCount) return;
  heading.textContent = list.childElementCount === 1 ? '1 web result' : `${list.childElementCount} web results`;
  shelf.append(heading, list);
  body.append(shelf);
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
    status.textContent = saved ? 'API key saved on this device.' : 'No API key saved. Keyless search is on.';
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

export function validGeneratedImage(value) {
  return typeof value === 'string' && value.length <= 820_023
    && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}
