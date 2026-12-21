// The Breezer window. One renderer serves the live preview in setup (scaled,
// inert) and the full interactive window afterwards, so what you pick is what
// you get. Session state (spaces, tabs, open panel) lives in store.session.

import { store, resolvedScheme, prefersReducedMotion } from './store.js';
import { LOOKS, SPACES, FAVORITES, TONES, IMPORT_SOURCES, ORGANATO_TASKS, AI_SUGGESTIONS, page } from './data.js';
import { icon, esc } from './icons.js';

const IMPORTED_PAGES = {
  'bm-1': { title: 'Weeknight recipes', host: 'kitchentable.co', letter: 'K', color: '#b5652b', kind: 'article',
    lede: 'Thirty-minute dinners that use one pan and whatever is in the fridge.', body: ['Start with the lemon orzo. It reheats well and takes ten minutes of actual work.'] },
  'bm-2': { title: 'Running routes near the river', host: 'trailmap.run', letter: 'T', color: '#2e8b74', kind: 'article',
    lede: 'A 5 km loop along the river with water fountains at both bridges.', body: ['Mornings are quiet until 7:30. The east bank has more shade in summer.'] },
  'bm-3': { title: 'Tax checklist 2026', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['Income statements', 'Collected'], ['Receipts for donations', 'Missing two'], ['Home office', 'Measure the room']] },
  'bm-4': { title: 'Reading list', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['The Overstory', 'Reading'], ['Braiding Sweetgrass', 'Next'], ['Piranesi', 'Finished']] },
};
const IMPORTED_IDS = Object.keys(IMPORTED_PAGES);

export function defaultSession() {
  const spaces = {};
  for (const space of SPACES) {
    spaces[space.id] = {
      active: space.tabs[0],
      tabs: [...space.tabs],
      folders: space.folders.map(folder => ({ ...folder, tabs: [...folder.tabs] })),
    };
  }
  spaces.personal.tabs.push('nt-1');
  spaces.personal.active = 'nt-1';
  return { space: 'personal', spaces, extra: { 'nt-1': { kind: 'newtab' } }, seq: 1, aiOpen: false, thread: [], importedOpen: false, settingsSection: 'general' };
}

export function session() {
  const value = store.get().session;
  return value && value.spaces ? value : defaultSession();
}

function setSession(update, meta = {}) {
  const next = update(structuredClone(session()));
  store.set({ session: next }, { session: true, ...meta });
}

function tabInfo(id, s) {
  const extra = s.extra[id];
  if (extra?.kind === 'newtab') return { id, kind: 'newtab', title: 'New Tab', host: '' };
  if (extra?.kind === 'settings') return { id, kind: 'settings', title: 'Settings', host: 'breezer://settings', letter: '', color: '' };
  if (extra?.kind === 'search') return { id, kind: 'search', title: `${extra.q}`, host: extra.q, q: extra.q, letter: '', color: '' };
  if (IMPORTED_PAGES[id]) return { id, ...IMPORTED_PAGES[id] };
  const value = page(id);
  return value ? { id, ...value } : { id, kind: 'newtab', title: 'New Tab', host: '' };
}

// A shared name lets the same tab or favorite fly between the top strip, the
// sidebar and the bookmarks bar when the layout changes. Names are unique
// because only one of those places shows a given item at a time.
const vtSafe = id => String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
const vt = (name, cls) => `data-vt="${name}" style="view-transition-name:${name};view-transition-class:${cls}"`;

const clockText = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dateText = () => new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

function favicon(info, size = 'm') {
  if (info.kind === 'newtab') return `<span class="fav fav-${size} fav-icon">${icon('search', { size: 12 })}</span>`;
  if (info.kind === 'settings') return `<span class="fav fav-${size} fav-icon">${icon('sliders', { size: 12 })}</span>`;
  if (info.kind === 'search') return `<span class="fav fav-${size} fav-icon">${icon('search', { size: 12 })}</span>`;
  return `<span class="fav fav-${size}" style="--c:${info.color}">${esc(info.letter)}</span>`;
}

// ------------------------------------------------------------------ replies

function sampleReply(text, info) {
  const q = text.toLowerCase();
  if (info.kind === 'newtab' || info.kind === 'settings') {
    return 'Open a page and ask again: I can summarize it, find an answer on it or compare it with other tabs you choose.';
  }
  if (q.includes('summar')) {
    if (info.lede) return `${info.title}: ${info.lede}${info.body?.[0] ? ` ${info.body[0]}` : ''}`;
    if (info.rows) return `${info.title} lists ${info.rows.length} items. The first is “${info.rows[0][0]}” (${info.rows[0][1]}).`;
    return `This page is ${info.title}.`;
  }
  if (q.includes('find')) return info.body?.[1] ?? info.lede ?? 'Tell me what you’re looking for on this page.';
  return 'In Breezer, your connected Codex or Claude account writes this reply. This demo shows a sample instead.';
}

// ------------------------------------------------------------------ window

export function createWindow(container, { interactive = true } = {}) {
  const root = document.createElement('div');
  root.className = 'bz';
  root.dataset.interactive = String(interactive);
  if (!interactive) { root.inert = true; root.setAttribute('aria-hidden', 'true'); }
  root.innerHTML = `
    <div class="bz-frame">
      <div class="bz-strip" data-region="strip"></div>
      <nav class="bz-side" data-region="side" aria-label="Tabs and spaces"></nav>
      <section class="bz-main" aria-label="Page">
        <div class="bz-edge" aria-hidden="true"></div>
        <div class="bz-toolbar" data-region="toolbar"></div>
        <div class="bz-marks" data-region="marks"></div>
        <div class="bz-view" data-region="view"></div>
        <div class="bz-float-layer" data-region="float"></div>
      </section>
      <aside class="bz-ai" data-region="ai" aria-label="Breezer AI"></aside>
    </div>
    <span class="bz-lights lights" aria-hidden="true"><i></i><i></i><i></i></span>
    <div class="bz-toast" role="status" aria-live="polite" hidden></div>`;
  container.append(root);
  const region = name => root.querySelector(`[data-region="${name}"]`);

  let settingsView = null; // { host, api }
  let editingAddress = false;
  let lastState = null;
  let previewHints = {};
  let clockTimer = 0;
  let toastTimer = 0;
  let pendingFocus = null; // a selector to focus once the next render lands
  let floatOpen = false;
  let floatPick = 0;
  let floatReturn = null;
  let floatClosing = 0;

  // -------------------------------------------------------------- derived

  function derive(state) {
    const s = session();
    const aiOn = interactive ? state.ai.status === 'installed' : state.ai.choice === 'install';
    // Only imported bookmarks add a folder; history alone adds nothing visible.
    const imported = interactive ? (state.imported?.bookmarksOn ? state.imported : null)
      : (state.importFrom && state.importFrom !== 'none' && state.importItems.bookmarks ? { from: state.importFrom } : null);
    const sidebar = state.tabs === 'sidebar';
    const space = s.spaces[s.space] ?? s.spaces.personal;
    let activeId = space.active;
    // The setup preview shows the floating bar over a page, where it is used.
    if (!interactive && previewHints.floating) {
      activeId = [...space.folders.flatMap(f => f.tabs), ...space.tabs].find(id => tabInfo(id, s).kind !== 'newtab') ?? activeId;
    }
    const info = tabInfo(activeId, s);
    const aiOpen = aiOn && (interactive ? s.aiOpen : previewHints.aiOpen === true);
    const addressInSide = sidebar && state.address === 'sidebar';
    return { s, aiOn, imported, sidebar, space, activeId, info, aiOpen, addressInSide };
  }

  // -------------------------------------------------------------- regions

  function tabRow(id, d) {
    const info = tabInfo(id, d.s);
    const active = id === d.activeId;
    return `<div class="tab-row" ${active ? 'data-active' : ''} ${vt(`tab-${vtSafe(id)}`, 'bz-tab')}>
      <button class="row tab" data-act="tab" data-id="${esc(id)}" data-key="tab:${esc(id)}" ${active ? 'aria-current="page"' : ''}>
        ${favicon(info)}<span class="row-label">${esc(info.title)}</span>
      </button>
      <button class="tab-close" data-act="close" data-id="${esc(id)}" data-key="close:${esc(id)}" aria-label="Close ${esc(info.title)}">${icon('x', { size: 13 })}</button>
    </div>`;
  }

  function folderBlock({ id, name, open, tabs }, d, { imported = false } = {}) {
    return `<div class="folder" ${open ? 'data-open' : ''}>
      <button class="row folder-row" data-act="${imported ? 'imported-folder' : 'folder'}" data-id="${esc(id)}" data-key="folder:${esc(id)}" aria-expanded="${open}" ${imported ? vt('bz-imported', 'bz-fav') : ''}>
        <span class="chev">${icon('chevron', { size: 12 })}</span>${icon('folder', { size: 16, className: 'folder-ico' })}<span class="row-label">${esc(name)}</span>
      </button>
      <div class="folder-tabs" ${open ? '' : 'hidden'}>${tabs.map(t => tabRow(t, d)).join('')}</div>
    </div>`;
  }

  function importedFolder(d) {
    if (!d.imported || d.s.space !== 'personal') return '';
    const source = IMPORT_SOURCES.find(x => x.id === d.imported.from);
    return folderBlock({ id: 'imported', name: `Imported from ${source?.name.replace('Google ', '') ?? 'browser'}`, open: d.s.importedOpen, tabs: IMPORTED_IDS }, d, { imported: true });
  }

  function aiButton(d, cls = '') {
    if (!d.aiOn) return '';
    return `<button class="icon-btn ai-btn ${cls}" data-act="ai-toggle" data-key="ai-toggle" aria-pressed="${d.aiOpen}" aria-label="Breezer AI" title="Breezer AI (⌘K)">${icon('wind', { size: 18 })}</button>`;
  }

  function renderSide(state, d) {
    const el = region('side');
    if (!d.sidebar) { el.innerHTML = ''; return; }
    const favs = FAVORITES.map(f => `<button class="fav-tile" data-act="fav" data-id="${f.id}" data-key="fav:${f.id}" ${d.activeId === f.id ? 'aria-current="page"' : ''} ${vt(`fav-${vtSafe(f.id)}`, 'bz-fav')}>
        <span class="fav-tile-mark" style="--c:${f.color}">${esc(f.letter)}</span><span class="fav-tile-name">${esc(f.title)}</span></button>`).join('');
    const spaceDef = SPACES.find(x => x.id === d.s.space) ?? SPACES[0];
    const dots = SPACES.map(x => `<button class="space-dot" data-act="space" data-id="${x.id}" data-key="space:${x.id}" aria-pressed="${x.id === d.s.space}" aria-label="${esc(x.name)} space" title="${esc(x.name)}" style="--c:${TONES[x.tone]}"><i></i></button>`).join('');
    el.innerHTML = `
      <div class="side-top"><span class="side-top-actions">${aiButton(d)}</span></div>
      ${d.addressInSide ? `<div class="side-address" style="view-transition-name:bz-address">${addressMarkup(d)}</div>` : ''}
      <div class="favs">${favs}</div>
      <div class="space-head"><span class="space-name" style="--c:${TONES[spaceDef.tone]}">${esc(spaceDef.name)}</span><i></i></div>
      <div class="tablist">
        <button class="row new-tab" data-act="newtab" data-key="newtab">${icon('plus', { size: 16 })}<span class="row-label">New tab</span></button>
        ${importedFolder(d)}
        ${d.space.folders.map(f => folderBlock(f, d)).join('')}
        ${d.space.tabs.map(t => tabRow(t, d)).join('')}
      </div>
      <div class="dock">
        <span class="space-dots" role="group" aria-label="Spaces">${dots}</span>
        <button class="icon-btn" data-act="settings" data-key="settings-btn" aria-label="Settings" title="Settings">${icon('sliders', { size: 18 })}</button>
      </div>`;
  }

  function renderStrip(state, d) {
    const el = region('strip');
    if (d.sidebar) { el.innerHTML = ''; return; }
    const ids = [...d.space.folders.flatMap(f => f.tabs), ...d.space.tabs];
    const tabs = ids.map((id) => {
      const info = tabInfo(id, d.s);
      const active = id === d.activeId;
      return `<div class="strip-tab" ${active ? 'data-active' : ''} ${vt(`tab-${vtSafe(id)}`, 'bz-tab')}>
        <button class="strip-tab-btn" data-act="tab" data-id="${esc(id)}" data-key="tab:${esc(id)}" ${active ? 'aria-current="page"' : ''}>${favicon(info, 's')}<span class="row-label">${esc(info.title)}</span></button>
        <button class="tab-close" data-act="close" data-id="${esc(id)}" data-key="close:${esc(id)}" aria-label="Close ${esc(info.title)}">${icon('x', { size: 12 })}</button>
      </div>`;
    }).join('');
    el.innerHTML = `<div class="strip-tabs">${tabs}</div>
      <button class="icon-btn strip-new" data-act="newtab" data-key="newtab" aria-label="New tab" title="New tab">${icon('plus', { size: 16 })}</button>`;
  }

  // The address field lives in the toolbar, or at the top of the sidebar when
  // "Address bar: In the sidebar" is chosen. One name lets it fly between them.
  function addressMarkup(d) {
    const info = d.info;
    const shown = info.kind === 'newtab' ? '' : info.kind === 'settings' ? 'Settings' : info.host;
    return editingAddress && interactive
      ? `<input class="address-input" data-key="address-input" aria-label="Address" value="${esc(info.kind === 'newtab' ? '' : info.host)}" placeholder="Search or enter address" spellcheck="false" autocomplete="off">`
      : `<button class="address-field" data-act="address" data-key="address" aria-label="Address: ${esc(shown || 'Search or enter address')}">
          ${info.kind === 'newtab' ? `<span class="address-placeholder">Search or enter address</span>` : `${info.kind === 'settings' ? '' : icon('lock', { size: 12, className: 'address-lock' })}<span>${esc(shown)}</span>`}
        </button>`;
  }

  function renderToolbar(state, d) {
    const el = region('toolbar');
    const address = d.addressInSide ? '' : `<div class="address-slot" style="view-transition-name:bz-address">${addressMarkup(d)}</div>`;
    el.innerHTML = `
      <span class="nav-btns">
        <button class="icon-btn" disabled aria-label="Back">${icon('back', { size: 16 })}</button>
        <button class="icon-btn" disabled aria-label="Forward">${icon('forward', { size: 16 })}</button>
        <button class="icon-btn" data-act="reload" data-key="reload" aria-label="Reload">${icon('reload', { size: 15 })}</button>
      </span>
      <div class="address">${address}</div>
      <span class="tool-actions">
        ${d.sidebar ? '' : aiButton(d)}
        ${d.sidebar ? '' : `<button class="icon-btn" data-act="settings" data-key="settings-btn" aria-label="Settings" title="Settings">${icon('sliders', { size: 17 })}</button>`}
      </span>`;
  }

  function renderMarks(state, d) {
    const el = region('marks');
    const show = !d.sidebar && d.info.kind === 'newtab';
    el.hidden = !show;
    if (!show) { el.innerHTML = ''; return; }
    const source = d.imported ? IMPORT_SOURCES.find(x => x.id === d.imported.from) : null;
    el.innerHTML = FAVORITES.map(f => `<button class="mark" data-act="fav" data-id="${f.id}" data-key="mark:${f.id}" ${vt(`fav-${vtSafe(f.id)}`, 'bz-fav')}><span class="fav fav-s" style="--c:${f.color}">${esc(f.letter[0])}</span>${esc(f.title)}</button>`).join('')
      + (source ? `<button class="mark" data-act="open-imported" data-key="mark:imported" ${vt('bz-imported', 'bz-fav')}>${icon('folder', { size: 14 })}Imported from ${esc(source.name.replace('Google ', ''))}</button>` : '');
  }

  function newTabView(state, d) {
    const look = LOOKS[state.look];
    const tasks = state.experiments.organato ? `
      <section class="nt-tasks" aria-label="Upcoming in Organato">
        <h2>Upcoming in Organato</h2>
        <ul>${ORGANATO_TASKS.map(t => `<li><b style="--c:${t.tone}"></b><span>${esc(t.title)}</span><small>${esc(t.due)}</small></li>`).join('')}</ul>
      </section>` : '';
    const placeholder = d.aiOn ? 'Search the web or ask Breezer' : 'Search the web';
    return `<div class="nt" data-art="${look.art ? 'landscape' : 'drawn'}">
      <div class="nt-art" aria-hidden="true"></div>
      <div class="nt-center" style="view-transition-name:nt-center">
        ${state.experiments.clock ? `<p class="nt-clock" data-clock>${esc(clockText())}</p><p class="nt-date">${esc(dateText())}</p>` : '<h1 class="visually-hidden">New Tab</h1>'}
        <form class="nt-search" data-mode="search" role="search" data-key-form="nt">
          <span class="nt-search-ico">${icon('search', { size: 18 })}</span>
          <input class="nt-input" data-key="nt-input" aria-label="${placeholder}" placeholder="${placeholder}" autocomplete="off" spellcheck="false">
          ${d.aiOn ? `<span class="nt-ask-chip" title="Press Tab to ask Breezer"><kbd>Tab</kbd>${icon('wind', { size: 16 })}</span>` : ''}
        </form>
        ${tasks}
      </div>
    </div>`;
  }

  function pageView(info) {
    const site = `<header class="pg-site"><span class="fav fav-m" style="--c:${info.color}">${esc(info.letter)}</span><span>${esc(info.host)}</span></header>`;
    if (info.kind === 'search') {
      const q = esc(info.q);
      return `<div class="pg"><header class="pg-site"><span class="fav fav-m fav-icon">${icon('search', { size: 12 })}</span><span>Search</span><span class="demo-tag">Sample results</span></header>
        <article class="pg-col"><h1>Results for “${q}”</h1>
        <ol class="pg-results">
          <li><small>wiki.example</small><strong>${q} — overview</strong><span>A short introduction to ${q}, with history and related topics.</span></li>
          <li><small>forum.example</small><strong>What people say about ${q}</strong><span>Recent threads and answers from people who tried it.</span></li>
          <li><small>news.example</small><strong>${q} in the news this week</strong><span>Three stories from the past seven days.</span></li>
        </ol>
        <p class="pg-note">This demo doesn’t search the web. Results are placeholders.</p></article></div>`;
    }
    if (info.kind === 'mail') {
      return `<div class="pg">${site}<article class="pg-col pg-wide"><h1>${esc(info.title)}</h1>
        <ul class="pg-mail">${info.rows.map(([from, subject, when], i) => `<li ${i < 3 ? 'data-unread' : ''}><strong>${esc(from)}</strong><span>${esc(subject)}</span><small>${esc(when)}</small></li>`).join('')}</ul></article></div>`;
    }
    if (info.kind === 'list') {
      return `<div class="pg">${site}<article class="pg-col"><h1>${esc(info.title)}</h1>
        <dl class="pg-list">${info.rows.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl></article></div>`;
    }
    if (info.kind === 'board') {
      const tiles = [['#c8d6c1', 'Sage paper'], ['#2f3b35', 'Forest ink'], ['#e9dccb', 'Oat'], ['#b5652b', 'Clay accent'], ['#f4f1ec', 'Off-white'], ['#7a63c7', 'Drop: too cold']];
      return `<div class="pg">${site}<article class="pg-col pg-wide"><h1>${esc(info.title)}</h1>
        <div class="pg-board">${tiles.map(([c, label]) => `<figure><span style="background:${c}"></span><figcaption>${esc(label)}</figcaption></figure>`).join('')}</div></article></div>`;
    }
    return `<div class="pg">${site}<article class="pg-col"><h1>${esc(info.title)}</h1><p class="pg-lede">${esc(info.lede)}</p>${(info.body ?? []).map(p => `<p>${esc(p)}</p>`).join('')}</article></div>`;
  }

  async function ensureSettings(view, s) {
    if (settingsView?.host.isConnected && view.contains(settingsView.host)) return;
    settingsView?.api?.destroy?.();
    const host = document.createElement('div');
    host.className = 'bz-settings-host';
    view.replaceChildren(host);
    settingsView = { host, api: null };
    let mod = null;
    try { mod = await import('./settings-view.js'); } catch { mod = null; }
    if (settingsView?.host !== host) return;
    if (!mod?.mountSettings) {
      host.innerHTML = '<p class="pg-note" style="padding:40px">Settings are still being built for this demo.</p>';
      return;
    }
    settingsView.api = mod.mountSettings(host, {
      section: s.settingsSection,
      onSectionChange: id => setSession(x => { x.settingsSection = id; return x; }, { quiet: true }),
    });
  }

  function dropSettings() {
    settingsView?.api?.destroy?.();
    settingsView = null;
  }

  function renderView(state, d, force) {
    const el = region('view');
    if (d.info.kind === 'settings' && interactive) {
      el.dataset.kind = 'settings';
      delete el.dataset.renderKey;
      void ensureSettings(el, d.s);
      return;
    }
    if (settingsView || el.dataset.kind === 'settings') force = true;
    dropSettings();
    const key = `${d.activeId}|${d.info.kind}|${d.info.q ?? ''}|${state.look}|${d.aiOn}|${state.experiments.organato}|${state.experiments.clock}`;
    if (!force && el.dataset.renderKey === key) return;
    el.dataset.renderKey = key;
    el.dataset.kind = d.info.kind;
    el.innerHTML = d.info.kind === 'newtab' || d.info.kind === 'settings' ? newTabView(state, d) : pageView(d.info);
  }

  // ------------------------------------------------------------ floating bar
  // With "Floating bar for New Tab" on, New tab opens this bar over the
  // current page instead of a tab. A tab opens only when you pick somewhere
  // to go; Esc puts you back where you were.

  function floatItems(q, d) {
    const query = q.trim().toLowerCase();
    const ids = [...d.space.folders.flatMap(f => f.tabs), ...d.space.tabs];
    const tabs = ids.filter(id => id !== d.activeId).map(id => tabInfo(id, d.s)).filter(t => t.kind !== 'newtab' && t.kind !== 'settings');
    const favs = FAVORITES.map(f => ({ ...f, kind: 'fav' }));
    if (!query) {
      return [
        ...tabs.slice(0, 3).map(t => ({ type: 'tab', id: t.id, title: t.title, detail: 'Switch to tab', info: t })),
        ...favs.slice(0, 2).map(f => ({ type: 'fav', id: f.id, title: f.title, detail: 'Favorite', info: { letter: f.letter, color: f.color } })),
      ].slice(0, 4);
    }
    const hit = t => `${t.title} ${t.host ?? ''}`.toLowerCase().includes(query);
    return [
      { type: 'search', id: q.trim(), title: q.trim(), detail: 'Search the web' },
      ...tabs.filter(hit).slice(0, 3).map(t => ({ type: 'tab', id: t.id, title: t.title, detail: 'Switch to tab', info: t })),
      ...favs.filter(hit).slice(0, 2).map(f => ({ type: 'fav', id: f.id, title: f.title, detail: 'Favorite', info: { letter: f.letter, color: f.color } })),
    ];
  }

  function floatList(q, d) {
    const items = floatItems(q, d);
    floatPick = Math.min(floatPick, Math.max(0, items.length - 1));
    return items.map((item, i) => {
      const mark = item.type === 'search' ? icon('search', { size: 17 })
        : `<span class="fav fav-s" style="--c:${item.info.color}">${esc(item.info.letter)}</span>`;
      return `<li role="option" id="float-opt-${i}" class="float-opt" data-act="float-pick" data-type="${item.type}" data-id="${esc(item.id)}" aria-selected="${i === floatPick}">
        <span class="float-mark">${mark}</span><span class="float-title">${esc(item.title)}</span><span class="float-detail">${esc(item.detail)}</span></li>`;
    }).join('');
  }

  function renderFloat(state, d) {
    const el = region('float');
    const open = interactive ? floatOpen : previewHints.floating === true;
    el.hidden = !open;
    if (!open) { el.innerHTML = ''; return; }
    if (el.querySelector('.bz-float')) return; // keep the input and caret while open
    floatPick = 0;
    // The setup preview shows the bar mid-search, as it looks in use.
    const sample = interactive ? '' : 'alfama';
    el.innerHTML = `
      <div class="bz-float-scrim" data-act="float-dismiss"></div>
      <div class="bz-float" role="dialog" aria-label="Floating bar">
        <div class="float-field">
          <span class="float-ico">${icon('search', { size: 17 })}</span>
          <input class="float-input" data-key="float-input" role="combobox" aria-expanded="true" aria-controls="float-list" aria-autocomplete="list"
            aria-activedescendant="float-opt-0" aria-label="Search or enter address" placeholder="Search or enter address" autocomplete="off" spellcheck="false" value="${sample}">
          <kbd class="float-esc">esc</kbd>
        </div>
        <ul class="float-list" id="float-list" role="listbox" aria-label="Suggestions">${floatList(sample, d)}</ul>
      </div>`;
  }

  function refreshFloatList() {
    const input = root.querySelector('.float-input');
    const list = root.querySelector('.float-list');
    if (!input || !list) return;
    list.innerHTML = floatList(input.value, derive(store.get()));
    input.setAttribute('aria-activedescendant', `float-opt-${floatPick}`);
  }

  function openFloat(opener) {
    floatReturn = opener?.dataset?.key ?? 'newtab';
    floatOpen = true;
    clearTimeout(floatClosing);
    delete region('float').dataset.closing;
    region('float').innerHTML = '';
    pendingFocus = '.float-input';
    store.set({}, { float: true });
  }

  function closeFloat({ restore = true } = {}) {
    if (!floatOpen) return;
    floatOpen = false;
    const layer = region('float');
    const back = () => {
      if (restore) root.querySelector(`[data-key="${CSS.escape(floatReturn ?? 'newtab')}"]`)?.focus({ preventScroll: true });
    };
    if (prefersReducedMotion()) { renderFloat(store.get(), derive(store.get())); back(); return; }
    layer.dataset.closing = '';
    back();
    floatClosing = setTimeout(() => { delete layer.dataset.closing; if (!floatOpen) renderFloat(store.get(), derive(store.get())); }, 160);
  }

  function pickFloat(type, id) {
    floatOpen = false;
    region('float').innerHTML = '';
    pendingFocus = '[aria-current="page"]';
    if (type === 'tab' || type === 'fav') activate(id);
    else openTab({ kind: 'search', q: id });
  }

  function renderAi(state, d) {
    const el = region('ai');
    if (!d.aiOn) { el.innerHTML = ''; return; }
    const name = state.ai.name?.trim();
    const thread = interactive ? d.s.thread : [];
    const messages = thread.map(m => `<div class="ai-msg" data-role="${m.role}"><p>${esc(m.text)}</p></div>`).join('');
    const chip = d.info.kind === 'newtab' || d.info.kind === 'settings' ? '' : `<span class="ai-page-chip">${favicon(d.info, 's')}<span>${esc(d.info.title)}</span></span>`;
    el.innerHTML = `
      <header class="ai-head">
        <span class="ai-brand"><span class="ai-mark">${icon('wind', { size: 14 })}</span>Breezer AI</span>
        <span class="ai-head-actions">
          <button class="icon-btn" data-act="ai-new" data-key="ai-new" aria-label="New chat" title="New chat">${icon('newChat', { size: 15 })}</button>
          <button class="icon-btn" data-act="ai-toggle" data-key="ai-close" aria-label="Close Breezer AI" title="Close (⌘K)">${icon('x', { size: 15 })}</button>
        </span>
      </header>
      <div class="ai-body">
        ${thread.length ? `<div class="ai-thread">${messages}</div>` : `
        <div class="ai-welcome">
          <span class="ai-mark large">${icon('wind', { size: 20 })}</span>
          <h2>What are we working on${name ? `, ${esc(name)}` : ''}?</h2>
          <div class="ai-suggest">${AI_SUGGESTIONS.map(t => `<button data-act="ai-suggest" data-text="${esc(t)}" data-key="suggest:${esc(t)}">${esc(t)}</button>`).join('')}</div>
        </div>`}
      </div>
      <form class="ai-compose" data-key-form="ai">
        ${chip}
        <textarea class="ai-input" data-key="ai-input" rows="2" aria-label="Ask Breezer AI" placeholder="${chip ? 'Ask about this page…' : 'Ask anything…'}"></textarea>
        <div class="ai-compose-row">
          <span class="ai-control">${icon('pointer', { size: 13 })}Browser control off</span>
          <span class="demo-tag">Sample replies</span>
          <button class="ai-send" data-act="ai-send" data-key="ai-send" aria-label="Send">${icon('arrowUp', { size: 15 })}</button>
        </div>
      </form>`;
    const body = el.querySelector('.ai-body');
    body.scrollTop = body.scrollHeight;
  }

  // -------------------------------------------------------------- update

  function applyTokens(state) {
    const scheme = resolvedScheme(state);
    const look = LOOKS[state.look] ?? LOOKS.coast;
    const tokens = look[scheme];
    root.dataset.look = state.look;
    root.dataset.scheme = scheme;
    root.dataset.tabs = state.tabs;
    root.dataset.side = state.side;
    root.dataset.address = state.tabs === 'sidebar' && state.address === 'sidebar' ? 'sidebar' : 'top';
    root.style.setProperty('--bz-air', tokens.air);
    root.style.setProperty('--bz-card', tokens.card);
    root.style.setProperty('--bz-ink', tokens.ink);
    root.style.setProperty('--bz-muted', tokens.muted);
    root.style.setProperty('--bz-accent', tokens.accent);
    root.style.setProperty('--bz-art', look.art ? `url("${look.art}")` : 'none');
  }

  function update(state = store.get(), { hints, force = false } = {}) {
    if (hints) previewHints = hints;
    const d = derive(state);
    applyTokens(state);
    root.dataset.ai = d.aiOn ? 'on' : 'off';
    root.dataset.aiOpen = String(d.aiOpen);
    root.dataset.view = d.info.kind;
    // Remember focus by key, rebuild, then put focus back where it was.
    const active = document.activeElement;
    const focusKey = root.contains(active) ? active.closest('[data-key]')?.dataset.key : null;
    const focusValue = focusKey && 'value' in active ? active.value : null;
    renderStrip(state, d);
    renderSide(state, d);
    renderToolbar(state, d);
    renderMarks(state, d);
    renderView(state, d, force);
    renderFloat(state, d);
    renderAi(state, d);
    stagger();
    if (pendingFocus) {
      const target = root.querySelector(pendingFocus);
      if (target) { target.focus({ preventScroll: true }); pendingFocus = null; return void (lastState = state); }
    }
    if (focusKey && !root.contains(document.activeElement)) {
      const again = root.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
      if (again) {
        if (focusValue !== null && 'value' in again) again.value = focusValue;
        again.focus({ preventScroll: true });
      }
    }
    lastState = state;
  }

  // Tabs and favorites leave in a cascade, in the order they now appear.
  function stagger() {
    let sheet = document.getElementById('bz-vt-stagger');
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.id = 'bz-vt-stagger';
      document.head.append(sheet);
    }
    const names = [...root.querySelectorAll('[data-vt]')].map(el => el.dataset.vt);
    sheet.textContent = names.map((name, i) => `:root[data-nav="morph"]::view-transition-group(${name}){animation-delay:${Math.min(i, 14) * 22}ms}`).join('\n');
  }

  // -------------------------------------------------------------- actions

  function activate(id) {
    editingAddress = false;
    setSession((s) => { s.spaces[s.space].active = id; return s; });
  }

  function openTab(extra, { focusSearch = false } = {}) {
    editingAddress = false;
    if (focusSearch) pendingFocus = '.nt-input';
    setSession((s) => {
      const id = `x-${++s.seq}`;
      s.extra[id] = extra;
      s.spaces[s.space].tabs.push(id);
      s.spaces[s.space].active = id;
      return s;
    }, { morph: true });
  }

  function closeTab(id) {
    pendingFocus = '[aria-current="page"]';
    setSession((s) => {
      const space = s.spaces[s.space];
      const order = [...space.folders.flatMap(f => f.tabs), ...space.tabs];
      const at = order.indexOf(id);
      space.tabs = space.tabs.filter(t => t !== id);
      for (const f of space.folders) f.tabs = f.tabs.filter(t => t !== id);
      delete s.extra[id];
      if (space.active === id) {
        const rest = order.filter(t => t !== id);
        if (rest.length) space.active = rest[Math.min(at, rest.length - 1)];
        else {
          const fresh = `x-${++s.seq}`;
          s.extra[fresh] = { kind: 'newtab' };
          space.tabs.push(fresh);
          space.active = fresh;
        }
      }
      return s;
    }, { morph: true });
  }

  function openSettings() {
    setSession((s) => {
      const space = s.spaces[s.space];
      const existing = Object.keys(s.extra).find(k => s.extra[k].kind === 'settings' && [...space.tabs, ...space.folders.flatMap(f => f.tabs)].includes(k));
      if (existing) { space.active = existing; return s; }
      const id = `x-${++s.seq}`;
      s.extra[id] = { kind: 'settings' };
      space.tabs.push(id);
      space.active = id;
      return s;
    }, { morph: true });
  }

  function toggleAi(force) {
    const state = store.get();
    if (state.ai.status !== 'installed') return;
    const open = typeof force === 'boolean' ? force : !session().aiOpen;
    pendingFocus = open ? '.ai-input' : '[data-act="ai-toggle"]';
    setSession((s) => { s.aiOpen = open; return s; }, { layout: true });
  }

  function ask(text) {
    const value = text.trim();
    if (!value) return;
    const d = derive(store.get());
    const reply = sampleReply(value, d.info);
    pendingFocus = '.ai-input';
    setSession((s) => { s.aiOpen = true; s.thread.push({ role: 'user', text: value }, { role: 'assistant', text: reply }); return s; }, { layout: true });
  }

  function submitAddress(value) {
    const q = value.trim();
    editingAddress = false;
    if (!q) { update(store.get(), { force: true }); return; }
    setSession((s) => {
      const space = s.spaces[s.space];
      const id = space.active;
      if (s.extra[id]?.kind === 'newtab' || s.extra[id]?.kind === 'search') { s.extra[id] = { kind: 'search', q }; return s; }
      const fresh = `x-${++s.seq}`;
      s.extra[fresh] = { kind: 'search', q };
      space.tabs.push(fresh);
      space.active = fresh;
      return s;
    }, { morph: true });
  }

  function toast(text) {
    const el = root.querySelector('.bz-toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
  }

  if (interactive) {
    root.addEventListener('click', (event) => {
      const target = event.target.closest('[data-act]');
      if (!target || !root.contains(target)) return;
      const { act, id } = target.dataset;
      if (act === 'tab' || act === 'fav') activate(id);
      else if (act === 'close') closeTab(id);
      else if (act === 'newtab') {
        if (store.get().prefs.floatingBar) openFloat(target);
        else openTab({ kind: 'newtab' }, { focusSearch: true });
      }
      else if (act === 'float-dismiss') closeFloat();
      else if (act === 'float-pick') pickFloat(target.dataset.type, target.dataset.id);
      else if (act === 'folder') setSession((s) => { const f = s.spaces[s.space].folders.find(x => x.id === id); if (f) f.open = !f.open; return s; }, { morph: true });
      else if (act === 'imported-folder') setSession((s) => { s.importedOpen = !s.importedOpen; return s; }, { morph: true });
      else if (act === 'open-imported') { setSession((s) => { s.space = 'personal'; s.importedOpen = true; s.spaces.personal.active = 'bm-1'; return s; }); }
      else if (act === 'space') { editingAddress = false; setSession((s) => { s.space = id; return s; }, { morph: true }); }
      else if (act === 'settings') openSettings();
      else if (act === 'ai-toggle') toggleAi();
      else if (act === 'ai-new') setSession((s) => { s.thread = []; return s; });
      else if (act === 'ai-suggest') ask(target.dataset.text);
      else if (act === 'ai-send') { event.preventDefault(); ask(root.querySelector('.ai-input')?.value ?? ''); }
      else if (act === 'reload') {
        const view = region('view');
        view.classList.remove('reloading'); void view.offsetWidth; view.classList.add('reloading');
      } else if (act === 'address') {
        editingAddress = true;
        update(store.get(), { force: false });
        const input = root.querySelector('.address-input');
        input?.focus(); input?.select();
      }
    });
    // The imported folder's bookmarks open like tabs, without being closable.
    root.addEventListener('submit', (event) => event.preventDefault());
    // Choosing a suggestion keeps focus in the bar until the pick lands.
    root.addEventListener('mousedown', (event) => { if (event.target.closest('.float-opt, .bz-float-scrim')) event.preventDefault(); });
    root.addEventListener('input', (event) => {
      if (event.target.matches('.float-input')) { floatPick = 0; refreshFloatList(); }
    });
    root.addEventListener('keydown', (event) => {
      const t = event.target;
      if (t.matches('.float-input')) {
        const count = root.querySelectorAll('.float-opt').length;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFloat(); }
        else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
          event.preventDefault();
          floatPick = (floatPick + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
          refreshFloatList();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          const opt = root.querySelector(`#float-opt-${floatPick}`);
          if (opt) pickFloat(opt.dataset.type, opt.dataset.id);
        }
        return;
      }
      if (t.matches('.address-input')) {
        if (event.key === 'Enter') { event.preventDefault(); submitAddress(t.value); }
        else if (event.key === 'Escape') { editingAddress = false; update(store.get()); root.querySelector('.address-field')?.focus(); }
        return;
      }
      if (t.matches('.nt-input')) {
        const form = t.closest('.nt-search');
        if (event.key === 'Tab' && !event.shiftKey && derive(store.get()).aiOn && form.dataset.mode === 'search') {
          event.preventDefault();
          form.dataset.mode = 'ask';
          t.placeholder = 'Ask Breezer';
          t.setAttribute('aria-label', 'Ask Breezer');
          return;
        }
        if (event.key === 'Escape' || (event.key === 'Backspace' && !t.value && form.dataset.mode === 'ask')) {
          if (form.dataset.mode === 'ask') {
            event.preventDefault();
            form.dataset.mode = 'search';
            t.placeholder = 'Search the web or ask Breezer';
            t.setAttribute('aria-label', t.placeholder);
          }
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          if (form.dataset.mode === 'ask') ask(t.value);
          else if (t.value.trim()) submitAddress(t.value);
        }
        return;
      }
      if (t.matches('.ai-input') && event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        ask(t.value);
      }
    });
    root.addEventListener('focusout', (event) => {
      // Tabbing or clicking away from the floating bar dismisses it.
      if (event.target.matches('.float-input') && floatOpen && !event.relatedTarget?.closest?.('.bz-float')) {
        setTimeout(() => { if (floatOpen && !root.querySelector('.bz-float')?.contains(document.activeElement)) closeFloat({ restore: false }); }, 0);
      }
      if (event.target.matches('.address-input') && editingAddress) {
        setTimeout(() => {
          if (editingAddress && !root.querySelector('.address-input')?.matches(':focus')) { editingAddress = false; update(store.get()); }
        }, 0);
      }
    });
    clockTimer = setInterval(() => {
      const clock = root.querySelector('[data-clock]');
      if (clock) clock.textContent = clockText();
    }, 10_000);
  }

  function onKey(event) {
    if (!interactive) return;
    if (event.key === 'Escape' && floatOpen) { event.preventDefault(); closeFloat(); return; }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.shiftKey && !event.altKey) {
      if (store.get().ai.status !== 'installed') return;
      event.preventDefault();
      toggleAi();
    }
  }
  document.addEventListener('keydown', onKey);

  return {
    root,
    update,
    toast,
    get lastState() { return lastState; },
    destroy() {
      clearInterval(clockTimer);
      clearTimeout(toastTimer);
      document.removeEventListener('keydown', onKey);
      dropSettings();
      root.remove();
    },
  };
}
