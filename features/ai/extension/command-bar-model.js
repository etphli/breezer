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

export function validSite({ keyword, template } = {}) {
  if (typeof keyword !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(keyword) || typeof template !== 'string' || template.length > 1024) return false;
  // Only paths, queries and fragments may vary with what the user types.
  return /^https:\/\/[^/?#{}\s]+(?:[/?#]|$)/i.test(template) && !!webUrl(template);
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

export function matching(rows, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  const terms = needle.split(/\s+/);
  return rows.map(row => {
    const title = row.contents.toLowerCase();
    const words = [title, row.aliases, row.url].join(' ').toLowerCase();
    const score = title === needle ? 4 : title.startsWith(needle) ? 3 : title.includes(needle) ? 2
      : terms.every(word => words.includes(word)) ? 1 : 0;
    return { row, score };
  }).filter(item => item.score).sort((a, b) => b.score - a.score).map(item => item.row);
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
