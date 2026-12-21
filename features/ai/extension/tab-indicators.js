const key = 'workspace.tab-indicators.v1';

// Chromium supplies canonical tab URLs. Reject ordinary sites before parsing,
// then check the actual hostname so credentials and lookalikes cannot match.
export function localOrigin(page) {
  if (!/^https?:\/\/[^/?#]*(?:localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(page)) return '';
  try {
    const { hostname, origin } = new URL(page);
    return /^(?:(?:.+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/.test(hostname) ? origin : '';
  } catch { return ''; }
}

// Use explicit unread wording or a leading inbox counter. A number elsewhere
// in the title (a ticket number, for example) isn't an unread count.
export function unreadCount(title = '') {
  const match = /^\s*(?:\((\d+)\)|\[(\d+)\])|\b(\d+)\s+unread\b/i.exec(title);
  return match ? Number(match[1] || match[2] || match[3]) : 0;
}

export function hoverTitle(title, page) {
  if (!/^https?:\/\//i.test(page)) return title;
  try {
    const { hostname } = new URL(page);
    if (title === page || !title || title === hostname) return hostname;
    return title + '\n' + hostname;
  } catch { return title; }
}

export function createTabIndicators(sidebar, render, showToast) {
  let prefs, hidden, revision = 0;
  const session = globalThis.chrome?.storage?.session;
  const pipKey = 'breezer.media.pip';
  let floating = {};
  let watching = false;
  function setFloating(value) {
    floating = value || {};
    if (!prefs.media) return;
    // Cached rows repaint only when the revision changes.
    revision++;
    render();
  }
  function watchPip() {
    if (watching || !session?.onChanged) return;
    watching = true;
    const initial = floating;
    session.onChanged.addListener(changes => {
      if (changes[pipKey]) setFloating(changes[pipKey].newValue);
    });
    session.get(pipKey).then(saved => {
      if (floating === initial && saved[pipKey]) setFloating(saved[pipKey]);
    }).catch(() => {});
  }
  function load() {
    try { prefs = JSON.parse(globalThis.localStorage?.getItem(key) || '{}') || {}; }
    catch { prefs = {}; }
    if (prefs.media) watchPip();
    hidden = new Set(Array.isArray(prefs.hidden) ? prefs.hidden : []);
    sidebar.classList.toggle('icons-only', prefs.iconsOnly === true);
    sidebar.classList.toggle('titles-only', prefs.titlesOnly === true);
    sidebar.classList.toggle('strike-sleepers', prefs.strike === true);
    sidebar.classList.toggle('hide-live-dot', prefs.hideDot === true);
    sidebar.classList.toggle('hide-organize', prefs.hideOrganize === true);
  }
  function refresh() {
    load();
    revision++;
    render();
  }
  load();
  globalThis.addEventListener?.('storage', event => {
    if (event.key === key || event.key === null) refresh();
  });
  function save(change) {
    try { localStorage.setItem(key, JSON.stringify({ ...prefs, ...change })); }
    catch { return showToast('Couldn’t save tab appearance.'); }
    refresh();
  }
  function toggle(field, on, off) {
    return { label: prefs[field] ? off : on, run: () => save({ [field]: !prefs[field] }) };
  }
  function decorate(node, page) {
    if (prefs.domains === true && node.children[1]?.textContent === node.title) {
      const tooltip = hoverTitle(node.title, page);
      if (tooltip !== node.title) node.title = tooltip;
    }
    const origin = localOrigin(page);
    if (origin && !hidden.has(origin)) node.dataset.local = '';
    else if (node.dataset.local !== undefined) delete node.dataset.local;
  }
  function clearBadge(node) {
    if (node.dataset.badge === undefined) return;
    delete node.dataset.badge;
    delete node.dataset.muted;
    node.style.removeProperty('--tab-badge');
    node.removeAttribute('aria-description');
  }
  // Sleeping tabs report stale titles and no media, so only live tabs get status.
  function status(tab) {
    const live = tab && !tab.discarded;
    return {
      count: live && prefs.unread && unreadCount(tab.title),
      audio: live && prefs.media && (tab.mutedInfo?.muted ? 'muted' : tab.audible ? 'playing audio' : ''),
      pip: live && prefs.media && Boolean(tab.pictureInPicture || floating[tab.id]),
    };
  }
  function paint(node, parts, spoken) {
    node.dataset.badge = parts.filter(Boolean).join(' ');
    node.setAttribute('aria-description', spoken.filter(Boolean).join(', '));
  }
  const counter = count => count > 99 ? '99+' : String(count);
  return {
    get revision() { return revision; },
    // Rows already carry a mute button, so their badge adds only PiP and unread state.
    row(node, page, tab) {
      decorate(node, page);
      const { count, pip } = status(tab);
      if (!count && !pip) return clearBadge(node);
      paint(node, [pip && '▣', count && counter(count)], [pip && 'picture-in-picture', count && count + ' unread']);
      node.style.setProperty('--tab-badge', JSON.stringify(node.dataset.badge));
    },
    tile(node, tab, page) {
      decorate(node, page);
      const { count, audio, pip } = status(tab);
      if (!count && !audio && !pip) return clearBadge(node);
      if (audio === 'muted') node.dataset.muted = '';
      else delete node.dataset.muted;
      paint(node, [audio && '♫', pip && '▣', count && counter(count)], [audio, pip && 'picture-in-picture', count && count + ' unread']);
    },
    get reloadHome() { return prefs.reloadHome === true; },
    menu: () => [
      { heading: 'Favorites' },
      toggle('iconsOnly', 'Hide titles', 'Show titles'),
      toggle('media', 'Show media status', 'Hide media status'),
      toggle('unread', 'Show unread counts', 'Hide unread counts'),
      toggle('reloadHome', 'Double-click to reload home', 'Double-click to rename'),
      toggle('hideDot', 'Hide live dots', 'Show live dots'),
      '-',
      { heading: 'Tab rows' },
      toggle('titlesOnly', 'Hide favicons', 'Show favicons'),
      toggle('strike', 'Strike out sleeping tabs', 'Remove strikeout'),
      '-',
      { heading: 'Tabs and favorites' },
      toggle('domains', 'Show domains on hover', 'Hide domains on hover'),
      toggle('hideOrganize', 'Hide Organize button', 'Show Organize button'),
    ],
    originMenu(page) {
      const origin = localOrigin(page);
      if (!origin) return [];
      const show = hidden.has(origin);
      return ['-', {
        label: (show ? 'Show' : 'Hide') + ' stripes for ' + new URL(origin).host,
        run() {
          const next = new Set(hidden);
          if (show) next.delete(origin);
          else next.add(origin);
          save({ hidden: [...next] });
        },
      }];
    },
  };
}
