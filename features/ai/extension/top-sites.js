// Hidden shortcuts are local preferences, never deletions from history/bookmarks.
export const HIDDEN_SITES_KEY = 'newtab.hiddenSites.v1';
export const CUSTOM_SITES_KEY = 'newtab.customSites.v1';
const HTTP = ['http:', 'https:'];
const invalid = () => new Error('Enter a web address like example.com.');
export function shortcutUrl(value) {
  const input = String(value || '').trim();
  if (!input || /\s/.test(input)) throw invalid();
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(input) && !/^[^/]+:\d+(?:\/|$)/.test(input);
  const url = new URL(hasScheme ? input : `https://${input}`);
  if (!HTTP.includes(url.protocol) || url.username || url.password || (!url.hostname.includes('.') && !['localhost', '[::1]'].includes(url.hostname))) throw invalid();
  return url.href;
}
const validKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export async function shortcutKey(value) {
  const url = new URL(value);
  if (!HTTP.includes(url.protocol)) throw new Error('Unsupported shortcut.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.href));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}
export class ShortcutPreferences {
  constructor(api) { this.storage = api?.storage?.local; this.hidden = new Set(); this.custom = []; this.queue = Promise.resolve(); }
  async load() {
    const values = await this.storage?.get([HIDDEN_SITES_KEY, CUSTOM_SITES_KEY]);
    this.hidden = new Set(Array.isArray(values?.[HIDDEN_SITES_KEY]) ? values[HIDDEN_SITES_KEY].filter(validKey).slice(-500) : []);
    const seen = new Set();
    this.custom = (Array.isArray(values?.[CUSTOM_SITES_KEY]) ? values[CUSTOM_SITES_KEY] : []).flatMap(site => {
      try {
        const url = shortcutUrl(site.url);
        if (seen.has(url)) return [];
        seen.add(url);
        return [{ url, title: typeof site.title === 'string' ? site.title.slice(0, 60) : new URL(url).hostname }];
      } catch { return []; }
    }).slice(-100);
    return this;
  }
  // Serializes writes in this page and, with Web Locks, across New Tab pages.
  write(run) {
    const guarded = async () => { if (!this.storage?.set) throw new Error('Shortcut preferences are unavailable.'); await run(); };
    const operation = this.queue.then(() => globalThis.navigator?.locks?.request ? navigator.locks.request('breezer.hidden-shortcuts', guarded) : guarded());
    this.queue = operation.catch(() => {}); return operation;
  }
  change(update) {
    return this.write(async () => {
      await this.load(); update(this.hidden);
      const keys = [...this.hidden].slice(-500);
      await this.storage.set({ [HIDDEN_SITES_KEY]: keys }); this.hidden = new Set(keys);
    });
  }
  async hide(url) { const key = await shortcutKey(url); await this.change(set => set.add(key)); return key; }
  async restore(key) { if (!validKey(key)) throw new Error('Invalid shortcut preference.'); await this.change(set => set.delete(key)); }
  async reset() { await this.change(set => set.clear()); }
  add(site) {
    return this.write(async () => {
      const url = shortcutUrl(site.url), key = await shortcutKey(url);
      await this.load();
      if ((await this.filter([])).length >= 8 && !this.custom.some(item => item.url === url)) throw new Error('Remove a saved shortcut before adding another.');
      this.custom = [...this.custom.filter(item => item.url !== url), { url, title: String(site.title || new URL(url).hostname).slice(0, 60) }].slice(-100);
      this.hidden.delete(key);
      await this.storage.set({ [CUSTOM_SITES_KEY]: this.custom, [HIDDEN_SITES_KEY]: [...this.hidden] });
    });
  }
  async filter(sites, limit = Infinity) {
    const customUrls = new Set(this.custom.map(site => site.url));
    // With no exclusions, saved shortcuts are already validated by load().
    // Stop reading recommendations as soon as the remaining slots are full.
    if (!this.hidden.size) {
      const saved = this.custom.slice(-limit);
      const visible = [];
      for (const site of Array.isArray(sites) ? sites : []) {
        if (visible.length + saved.length >= limit) break;
        try {
          if (!customUrls.has(site.url) && HTTP.includes(new URL(site.url).protocol)) visible.push(site);
        } catch { /* Ignore malformed recommendations. */ }
      }
      return visible.concat(saved);
    }
    const combined = [...(Array.isArray(sites) ? sites : []).filter(site => !customUrls.has(site.url)), ...this.custom];
    const checked = await Promise.all(combined.map(async site => {
      try {
        if (!HTTP.includes(new URL(site.url).protocol)) return null;
        return this.hidden.size && this.hidden.has(await shortcutKey(site.url)) ? null : site;
      } catch { return null; }
    }));
    const visible = checked.filter(Boolean);
    const saved = visible.filter(site => customUrls.has(site.url)).slice(-limit);
    return [...visible.filter(site => !customUrls.has(site.url)).slice(0, Math.max(0, limit - saved.length)), ...saved];
  }
}

// The tile grid and the compact icon row share one set of removal actions.
export function installShortcutActions({ root, remove }) {
  const lists = ['sites', 'composer-sites'].map(id => root.getElementById(id)).filter(Boolean), events = new AbortController(), options = { signal: events.signal };
  const LINK = 'a.site-link, a.composer-site';
  let menu, menuLink;
  const closeMenu = (focus = false) => { const origin = menuLink; menu?.remove(); menu = null; menuLink = null; if (focus && origin?.isConnected) origin.focus(); };
  const hide = link => { closeMenu(); void remove({ url: link.href, title: link.querySelector('.site-name')?.textContent || link.title || 'Site' }); };
  const onClick = event => {
    const link = event.target.closest?.('li')?.querySelector(LINK);
    if (link && event.target.closest('.site-remove')) { event.preventDefault(); hide(link); }
  };
  const onMenu = event => {
    const link = event.target.closest?.(LINK); if (!link) return;
    event.preventDefault(); closeMenu();
    menuLink = link; menu = root.createElement('div'); menu.className = 'shortcut-menu'; menu.setAttribute('role', 'menu');
    const button = root.createElement('button'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = 'Remove shortcut'; button.addEventListener('click', () => hide(link)); menu.append(button);
    const bounds = link.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX || bounds.left, root.documentElement.clientWidth - 190))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY || bounds.bottom, root.documentElement.clientHeight - 54))}px`;
    root.body.append(menu); button.focus();
  };
  for (const list of lists) { list.addEventListener('click', onClick, options); list.addEventListener('contextmenu', onMenu, options); }
  root.addEventListener('pointerdown', event => { if (menu && !menu.contains(event.target)) closeMenu(); }, options);
  root.addEventListener('keydown', event => { if (event.key === 'Escape' && menu) { closeMenu(true); } }, options);
  return () => { closeMenu(); events.abort(); };
}
