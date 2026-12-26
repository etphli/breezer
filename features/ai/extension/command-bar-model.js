import { displayTitle, entriesOf } from './workspace-store.js';

const builtins = {
  maps: 'https://www.google.com/maps/search/?api=1&query={q}',
  g: 'https://www.google.com/search?q={q}',
  w: 'https://en.wikipedia.org/wiki/Special:Search?search={q}',
  yt: 'https://www.youtube.com/results?search_query={q}',
};

export function webUrl(value) {
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Invalid saved URL. */ }
  return null;
}

// Only paths, queries and fragments may vary with what the user types.
const fixedHost = value => /^https:\/\/[^/?#{}\s]+(?:[/?#]|$)/i.test(value) && !!webUrl(value);

export function suggestionEndpoint(value) {
  return typeof value === 'string' && value.length <= 1024 && value.includes('{q}') && fixedHost(value)
    ? new URL(value.replaceAll('{q}', '')).origin : null;
}

// A keyword or a name identifies each saved row. Remote suggestions need a
// keyword so ordinary typing is never sent to a suggestion service.
export function validSite({ keyword, name, template, wikipedia, endpoint } = {}) {
  if (keyword !== undefined && (typeof keyword !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(keyword))) return false;
  if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 48)) return false;
  if (keyword === undefined && name === undefined) return false;
  if (typeof template !== 'string' || template.length > 1024 || !fixedHost(template)) return false;
  if (wikipedia !== undefined && wikipedia !== true) return false;
  if (endpoint !== undefined && !suggestionEndpoint(endpoint)) return false;
  return !((wikipedia || endpoint) && (keyword === undefined || !template.includes('{q}') || (wikipedia && endpoint)));
}

export const siteKey = site => site.keyword || '#' + site.name.trim().toLowerCase();

// OpenSearch replies are [query, [titles], ...]. Only titles are used, so a
// service can suggest search terms but never a navigation address.
export function suggestionTitles(data) {
  return Array.isArray(data?.[1]) ? data[1].filter(title => typeof title === 'string' && title.trim() && title.length <= 200).slice(0, 4) : [];
}

// Named fixed addresses match by name, with or without a keyword. Named
// templates without a keyword offer the typed text. The caller skips both while
// a keyword, folder, tab or command prefix is active.
export function customRows(query, sites) {
  const text = query.trim();
  if (!text) return { fixed: [], templates: [] };
  const named = sites.filter(site => site.name);
  const fixed = named.filter(site => !site.template.includes('{q}'))
    .map(site => ({ site, contents: site.name, aliases: [site.keyword, new URL(site.template).host].join(' '), url: site.template }));
  const templates = named.filter(site => site.keyword === undefined && site.template.includes('{q}')).slice(0, 2).map(site => ({
    site, url: new URL(site.template.replaceAll('{q}', encodeURIComponent(text.toWellFormed()))).href,
  }));
  return { fixed: matching(fixed, text), templates };
}

export function siteQuery(text, sites) {
  const match = /^(!?)([\w-]+)(?:\s+([\s\S]*))?$/.exec(text);
  const suffix = /^(.+?)\s+!([\w-]+)\s*$/.exec(text);
  if (!match && !suffix) return null;
  const keyword = (suffix || match)[2].toLowerCase();
  const bang = !!suffix || !!match[1];
  const site = sites.find(item => item.keyword === keyword);
  const template = site?.template || ((bang || keyword === 'maps') && Object.hasOwn(builtins, keyword) && builtins[keyword]);
  if (!template || (!bang && match[3] === undefined && template.includes('{q}'))) return null;
  const query = (suffix?.[1] ?? match[3] ?? '').trim().toWellFormed();
  const url = new URL(template.replaceAll('{q}', encodeURIComponent(query)));
  return { keyword, query, url: bang && !query && template.includes('{q}') ? url.origin + '/' : url.href };
}

export function tabIndex(tabs, currentId, { store, members }) {
  const entries = [...store.favorites, ...store.spaces.flatMap(entriesOf)];
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const byUrl = new Map(entries.map(entry => [entry.url, entry]));
  return tabs.filter(tab => !tab.incognito && tab.id !== currentId && Number.isInteger(tab.id))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))
    .map(tab => {
      const entry = byId.get(members.tabs[tab.id]?.e) || byUrl.get(tab.url);
      return { ...tab, label: displayTitle(entry, tab), pinned: !!(tab.pinned || entry) };
    });
}

// Only the visible prefix is needed. Each rank retains the original order,
// including recency ties, without sorting or allocating a wrapper per match.
export function matching(rows, query, limit = Infinity) {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows.length <= limit ? rows : rows.slice(0, limit);
  const terms = needle.split(/\s+/);
  const exact = [], prefix = [], partial = [], related = [];
  for (const row of rows) {
    const title = row.contents.toLowerCase();
    if (title === needle) {
      exact.push(row);
      if (exact.length === limit) break;
    } else if (title.startsWith(needle)) {
      if (prefix.length < limit) prefix.push(row);
    } else if (title.includes(needle)) {
      if (partial.length < limit) partial.push(row);
    } else if (related.length < limit) {
      const words = [title, row.aliases, row.url].join(' ').toLowerCase();
      if (terms.every(word => words.includes(word))) related.push(row);
    }
  }
  const ranked = exact.concat(prefix, partial, related);
  if (ranked.length > limit) ranked.length = limit;
  return ranked;
}

export function emailDomain(text) {
  const domain = /^[^@\s/?#]+@([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})$/i.exec(text)?.[1];
  return domain && webUrl('https://' + domain);
}

export function pathCompletion(text, urls) {
  if (!/^(?:https?:\/\/)?[^/\s?#:]+(?::\d+)?\/[^\s?#]*$/i.test(text)) return null;
  for (const value of urls) {
    const url = webUrl(value);
    if (!url) continue;
    const candidate = /^https?:\/\//i.test(text) ? url : url.replace(/^https?:\/\//, '');
    if (!candidate.startsWith(text)) continue;
    const tail = candidate.slice(text.length).match(/^[^/?#]+\/?/)?.[0];
    if (tail) {
      const address = /^https?:\/\//i.test(text) ? text : new URL(url).protocol + '//' + text;
      return { suffix: tail, url: address + tail };
    }
  }
  return null;
}
