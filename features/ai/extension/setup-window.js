// The sample Breezer window beside the setup controls. It redraws for every choice,
// so people see the result before they open Breezer. Its pages, tabs and ads are
// made up; nothing here reads the profile.

// ------------------------------------------------------------------ colors
// Surfaces for each look in panel-theme.js, plus the four sky tones for launch.js.
const t = (air, card, ink, muted, accent) => ({ air, card, ink, muted, accent });

export const LOOK_TONES = Object.freeze({
  coast: { sky: ['#0a3f8f', '#2482dc', '#9be0f5', '#ffd9a8'], art: true,
    light: t('#e7edf4', '#fbfcfd', '#16263a', '#56677c', '#365e8c'), dark: t('#142131', '#1b2a3d', '#e8eef6', '#9fb0c4', '#9cc0ea') },
  night: { sky: ['#0b1244', '#2f3d92', '#8685d0', '#f6e8c4'], art: true,
    light: t('#e6e8f2', '#fbfbfe', '#171d36', '#565d7c', '#34478a'), dark: t('#111733', '#182042', '#e8eaf7', '#a0a7c8', '#aab8f0') },
  mist: { sky: ['#1b5356', '#4f9a96', '#bfe6da', '#f8f0cb'], art: true,
    light: t('#e4eeee', '#fafcfc', '#13292a', '#506a6b', '#2f6265'), dark: t('#112123', '#182c2e', '#e3f0f0', '#98b3b3', '#8fd0cf') },
  amber: { sky: ['#8c3340', '#d9694f', '#f8b187', '#ffe6ac'], art: true,
    light: t('#f3e8e3', '#fdf9f7', '#331a14', '#77544a', '#a14a39'), dark: t('#24130f', '#301b16', '#f7e9e4', '#c9a79c', '#f0a28d') },
  'dusk-sea': { sky: ['#37327a', '#7b74c6', '#c8c0f0', '#ffeccb'], art: true,
    light: t('#ebeaf4', '#fbfbfe', '#22203d', '#625f83', '#5b5994'), dark: t('#19182c', '#222139', '#ecebf8', '#adabcb', '#bdbbf2') },
  fjord: { sky: ['#1f4259', '#5688a6', '#b3d5e1', '#f6eedd'], art: true,
    light: t('#e5ecf0', '#fafcfd', '#172630', '#556875', '#3d5d73'), dark: t('#131d24', '#1a2730', '#e6eef3', '#9fb2bf', '#a2c3d8') },
  charcoal: { sky: ['#34343a', '#74747a', '#c8c7c4', '#f8f2e4'], 
    light: t('#e9e9e7', '#fbfbfa', '#19191b', '#5d5d61', '#26262a'), dark: t('#141416', '#1d1d20', '#ecebe7', '#9b9a96', '#e7e3d8') },
  plum: { sky: ['#48205f', '#9355ad', '#dcb0e6', '#ffe0ea'], 
    light: t('#ece2ee', '#fcf9fc', '#2b1832', '#6c5673', '#6d3d85'), dark: t('#1f1427', '#2d2036', '#f1e8f4', '#baa8c2', '#dcb8ec') },
  sage: { sky: ['#35544a', '#76a08a', '#c4dccb', '#f7f5dc'], 
    light: t('#d3dcd6', '#f6f8f6', '#1b2420', '#52605a', '#1d2622'), dark: t('#1a221e', '#26312b', '#e5ece7', '#a2b2a8', '#dce6df') },
  umber: { sky: ['#6e2f16', '#bd6d42', '#ebb78c', '#ffe8c2'], 
    light: t('#ecdccf', '#fbf5f0', '#2f1c13', '#6f5344', '#8a4a2c'), dark: t('#1f150f', '#2c1e16', '#f3e7dd', '#c4aa99', '#e3a37d') },
});

// ------------------------------------------------------------------ icons
// Drawn on a 24-unit grid, in the weight of Breezer's sidebar icons.
const P = {
  calendar: '<rect x="4" y="5.5" width="16" height="14" rx="3"/><path d="M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5"/>',
  mail: '<rect x="3.5" y="6" width="17" height="12.5" rx="3"/><path d="M4.5 8l7.5 5.5L19.500 8"/>',
  note: '<path d="M6.500 4h11a1.500 1.500 0 0 1 1.500 1.500V14l-5.500 6H6.500A1.500 1.500 0 0 1 5 18.500v-13A1.500 1.500 0 0 1 6.500 4zM13.500 20v-4.500a1.500 1.500 0 0 1 1.500-1.500h4M8.500 8.500h7M8.500 12h4"/>',
  music: '<path d="M9 17.500V6l10-2v11.500"/><circle cx="6.700" cy="17.500" r="2.300"/><circle cx="16.700" cy="15.500" r="2.300"/>',
  shield: '<path d="M12 3.500l7 2.500v5.500c0 4.300-2.900 7.400-7 9-4.100-1.600-7-4.700-7-9V6z"/><path d="M9 12l2.200 2.200L15.200 10"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="2"/><path d="M2.500 18.500h19"/>',
  box: '<path d="M12 3.500l7.500 4.200v8.600L12 20.500l-7.500-4.200V7.700z"/><path d="M4.500 7.700L12 12l7.500-4.300M12 12v8.500"/>',
  code: '<path d="M8.500 7.500L4 12l4.500 4.500M15.500 7.500L20 12l-4.500 4.500"/>',
  wind: '<path d="M3 8.5h10.5a3 3 0 1 0-3-3"/><path d="M3 12.5h15a3 3 0 1 1-3 3"/><path d="M3 16.5h6.5"/>',
  panel: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M9.5 5v14"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  forward: '<path d="M9 5l7 7-7 7"/>',
  reload: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.2h-4.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M7 7l10 10M17 7L7 17"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  pointer: '<path d="M6 3.5l12 9.2-6 .8-3 6.5z"/>',
  puzzle: '<path d="M9.500 5.500a2 2 0 1 1 4 0V7H17a1.500 1.500 0 0 1 1.500 1.500V12H17a2 2 0 1 0 0 4h1.500v2.500A1.500 1.500 0 0 1 17 20H6.500A1.500 1.500 0 0 1 5 18.500V8.500A1.500 1.500 0 0 1 6.500 7h3z"/>',
  menu: '<path d="M12 5.500v.01M12 12v.01M12 18.500v.01" stroke-width="3"/>',
  tune: '<path d="M4 8h8M18 8h2M4 16h2M12 16h8"/><circle cx="15" cy="8" r="2.400"/><circle cx="9" cy="16" r="2.400"/>',
};

export function icon(name, { size = 16, className = '' } = {}) {
  return `<svg class="ico ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[name] ?? ''}</svg>`;
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Site icons for the sample pages, drawn small and in color the way real
// favicons are, instead of a letter on a tile.
const S = {
  tram: '<rect x="4" y="3" width="16" height="15" rx="3.500" fill="#f2b61c"/><rect x="6" y="6" width="12" height="6" rx="1.200" fill="#2d3440"/><path d="M12 6v6" stroke="#f2b61c" stroke-width="1.400"/><rect x="4" y="13.500" width="16" height="1.600" fill="#fff"/><circle cx="7.500" cy="16.500" r="1" fill="#fff"/><circle cx="16.500" cy="16.500" r="1" fill="#fff"/><path d="M8 3l4-2 4 2M7 21l1.500-3M17 21l-1.500-3" stroke="#6b7280" stroke-width="1.700" stroke-linecap="round" fill="none"/>',
  walk: '<circle cx="12" cy="12" r="11" fill="#1f8a70"/><path d="M12 5a5 5 0 0 1 5 5c0 3.600-5 9-5 9s-5-5.400-5-9a5 5 0 0 1 5-5z" fill="#fff"/><circle cx="12" cy="10" r="2" fill="#1f8a70"/>',
  mail: '<rect x="1.500" y="4" width="21" height="16" rx="3.500" fill="#2f7de1"/><path d="M4 7.500l8 6 8-6" stroke="#fff" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
  bread: '<path d="M2 11a5 5 0 0 1 5-5h10a5 5 0 0 1 3 9v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a5 5 0 0 1-2-4z" fill="#b9682c"/><path d="M4.500 11A2.800 2.800 0 0 1 7.300 8.300h9.400a2.800 2.800 0 0 1 1.300 5.300v3.700H6v-3.700A2.800 2.800 0 0 1 4.500 11z" fill="#f0c48a"/><path d="M9.500 10.500l1.300 3M13.500 10.500l1.300 3" stroke="#b9682c" stroke-width="1.500" stroke-linecap="round"/>',
  note: '<path d="M5 1.500h14A2.500 2.500 0 0 1 21.500 4v11.500l-7 7H5A2.500 2.500 0 0 1 2.500 20V4A2.500 2.500 0 0 1 5 1.500z" fill="#ffcf40"/><path d="M14.500 22.500V18a2.500 2.500 0 0 1 2.500-2.500h4.500z" fill="#d99a00"/><path d="M6.500 7h11M6.500 11h8" stroke="#8a6200" stroke-width="1.800" stroke-linecap="round"/>',
  calendar: '<rect x="2" y="2.500" width="20" height="19.500" rx="4" fill="#fff"/><path d="M2 8.500v-2a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v2z" fill="#e5483a"/><rect x="2.500" y="3" width="19" height="18.500" rx="3.600" fill="none" stroke="#000" stroke-opacity=".14"/><path d="M8.500 12h7l-4 7.500" stroke="#2b2f36" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  music: '<circle cx="12" cy="12" r="11" fill="#6f55c9"/><path d="M9.500 16.500V7.500l7-1.600v8.900" stroke="#fff" stroke-width="1.800" fill="none"/><circle cx="7.900" cy="16.600" r="2" fill="#fff"/><circle cx="14.900" cy="15" r="2" fill="#fff"/>',
  news: '<rect x="1.500" y="1.500" width="21" height="21" rx="3" fill="#14304a"/><path d="M7.500 6v12M16.500 6v12M7.500 12h9M5.800 6h3.400M14.800 6h3.400M5.800 18h3.400M14.800 18h3.400" stroke="#fff" stroke-width="1.700"/>',
  wind: '<rect x="1" y="1" width="22" height="22" rx="6" fill="#3a36d8"/><path d="M5.500 10h8.200a2.200 2.200 0 1 0-2-3.100M5.500 13.500h11a2.200 2.200 0 1 1-2 3.100" stroke="#fff" stroke-width="1.900" stroke-linecap="round" fill="none"/>',
};
const siteIcon = (name) => (S[name] ? `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${S[name]}</svg>` : '');

// ------------------------------------------------------------------ sample content

const FAVORITES = [
  { id: 'cal', title: 'Calendar', icon: 'calendar', color: '#d9534f' },
  { id: 'mail', title: 'Mail', icon: 'mail', color: '#3b7fc4' },
  { id: 'note', title: 'Notes', icon: 'note', color: '#c79a1e' },
  { id: 'music', title: 'Music', icon: 'music', color: '#7a63c7' },
];
const FOLDER = { name: 'Weekend in Lisbon', tabs: ['tram', 'alfama'] };
const TABS = ['inbox', 'bread', 'budget', 'new'];
const PAGES = {
  new: { title: 'New Tab', art: 'wind' },
  tram: { title: 'Tram 28: a slow loop through Lisbon', host: 'lisbonwalks.com', art: 'tram',
    lede: 'The yellow tram climbs from Martim Moniz to Campo de Ourique in about forty minutes. Go early, sit on the right.',
    body: ['Board at Martim Moniz before 9 a.m. and you will get a window seat. The line passes Graça and Alfama on the way.', 'Get off at Portas do Sol for the view, then walk down through Alfama to the river.'] },
  alfama: { title: 'Alfama on foot', host: 'lisbonwalks.com', art: 'walk' },
  inbox: { title: 'Inbox', host: 'mail.harbor.app', art: 'mail' },
  bread: { title: 'Sourdough, second try', host: 'kitchentable.co', art: 'bread' },
  budget: { title: 'December budget', host: 'fieldnotes.app', art: 'note' },
  news: { title: 'Harbour Post: the slow ferry is back', host: 'harbourpost.example', art: 'news' },
};
const SPACES = ['#3a9d84', '#7a63c7', '#3b7fc4'];

// A shared name lets the same tab fly between the top strip and the sidebar when
// the layout changes. Only one of those places shows a given tab at a time.
const named = (name, cls) => `data-vt="${name}" style="view-transition-name:${name};view-transition-class:${cls}"`;
const favicon = (id, size = 'm') => `<span class="fav fav-${size}">${siteIcon(PAGES[id].art)}</span>`;

export function createWindow(container, { reduced = () => false } = {}) {
  const root = document.createElement('div');
  root.className = 'bz';
  root.inert = true;
  root.innerHTML = `
    <div class="bz-frame">
      <div class="bz-strip" data-region="strip"></div>
      <div class="bz-side" data-region="side"></div>
      <div class="bz-main">
        <div class="bz-toolbar" data-region="toolbar"></div>
        <div class="bz-marks" data-region="marks"></div>
        <div class="bz-view" data-region="view"></div>
        <div class="bz-float-layer" data-region="float"></div>
      </div>
      <div class="bz-ai" data-region="ai"></div>
    </div>
    <span class="bz-lights"><i></i><i></i><i></i></span>`;
  container.append(root);
  const region = Object.fromEntries([...root.querySelectorAll('[data-region]')].map(el => [el.dataset.region, el]));
  let shown = '';

  function address(d) {
    const page = PAGES[d.active];
    const mark = page.host ? icon(d.sidebar ? 'lock' : 'tune', { size: d.sidebar ? 12 : 14 }) : d.sidebar ? '' : icon('search', { size: 14 });
    return `<div class="address-field">${mark}<span${page.host ? '' : ' class="address-placeholder"'}>${esc(page.host || 'Search or enter address')}</span></div>`;
  }

  const row = (id, d) => `<div class="tab-row row"${id === d.active ? ' data-active' : ''} ${named(`tab-${id}`, 'bz-tab')}>
      ${favicon(id)}<span class="row-label">${esc(PAGES[id].title)}</span><span class="tab-close">${icon('x', { size: 13 })}</span></div>`;
  const aiButton = (d) => (d.ai ? `<span class="icon-btn ai-btn">${icon('wind', { size: 18 })}</span>` : '');

  const NAV = `<span class="nav-btns"><span class="icon-btn" data-off>${icon('back', { size: 16 })}</span><span class="icon-btn" data-off>${icon('forward', { size: 16 })}</span><span class="icon-btn">${icon('reload', { size: 15 })}</span></span>`;

  function side(d) {
    if (!d.sidebar) return '';
    const top = d.addressInSide
      ? `<div class="side-top"><span class="icon-btn">${icon('panel', { size: 16 })}</span>${NAV}</div>
      <div class="side-address"><div class="address-slot" style="view-transition-name:bz-address">${address(d)}</div>${aiButton(d)}<span class="icon-btn">${icon('puzzle', { size: 17 })}</span></div>`
      : `<div class="side-top">${aiButton(d)}</div>`;
    return `${top}
      <div class="favs">${FAVORITES.map(f => `<div class="fav-tile" ${named(`fav-${f.id}`, 'bz-fav')}><span class="fav-tile-mark" style="--c:${f.color}">${icon(f.icon, { size: 15 })}</span><span class="fav-tile-name">${f.title}</span></div>`).join('')}</div>
      <div class="space-head"><span class="space-name" style="--c:${SPACES[0]}">Personal</span><i></i></div>
      <div class="tablist">
        <div class="row new-tab">${icon('plus', { size: 16 })}<span class="row-label">New tab</span></div>
        <div class="folder"><div class="row folder-row">${icon('chevron', { size: 12, className: 'chev' })}${icon('folder', { size: 16, className: 'folder-ico' })}<span class="row-label">${FOLDER.name}</span></div>
          <div class="folder-tabs">${FOLDER.tabs.map(id => row(id, d)).join('')}</div></div>
        ${d.tabs.map(id => row(id, d)).join('')}
      </div>
      <div class="dock"><span class="space-dots">${SPACES.map((c, i) => `<span class="space-dot"${i ? '' : ' data-on'} style="--c:${c}"><i></i></span>`).join('')}</span><span class="icon-btn">${icon('sliders', { size: 18 })}</span></div>`;
  }

  // The page you're on comes first, where the camera is looking.
  function strip(d) {
    if (d.sidebar) return '';
    const ids = [...new Set([d.active, ...FOLDER.tabs, ...d.tabs])];
    return `<div class="strip-tabs">${ids.map(id => `<div class="strip-tab"${id === d.active ? ' data-active' : ''} ${named(`tab-${id}`, 'bz-tab')}>
        <div class="strip-tab-in">${favicon(id, 's')}<span class="row-label">${esc(PAGES[id].title)}</span></div>
        <span class="tab-close">${icon('x', { size: 12 })}</span>${id === d.active ? '<span class="strip-foot"></span>' : ''}</div>`).join('')}</div>
      <span class="icon-btn strip-new">${icon('plus', { size: 16 })}</span>`;
  }

  function toolbar(d) {
    if (d.addressInSide) return '';
    return `${NAV}
      <div class="address"><div class="address-slot" style="view-transition-name:bz-address">${address(d)}</div></div>
      <span class="tool-actions">${d.active === 'news' ? `<span class="shield-count">${icon('shield', { size: 17 })}<b data-blocked-count>0</b></span>` : ''}
        ${d.sidebar ? '' : `<span class="icon-btn">${icon('puzzle', { size: 17 })}</span>${aiButton(d)}<span class="icon-btn">${icon('menu', { size: 17 })}</span>`}</span>`;
  }

  const ad = (cls, body) => `<div class="ad ${cls}"><div class="ad-in">${body}</div></div>`;
  function view(d) {
    if (d.active === 'new') {
      const placeholder = d.ai ? 'Search the web or ask Breezer' : 'Search the web';
      return `<div class="nt"${LOOK_TONES[d.look].art ? ' data-art' : ''}><div class="nt-art"></div><div class="nt-center" style="view-transition-name:nt-center">
        <p class="nt-clock">${esc(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</p>
        <p class="nt-date">${esc(new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))}</p>
        <div class="nt-search">${icon('search', { size: 18 })}<span class="nt-input">${placeholder}</span>${d.ai ? `<span class="nt-ask-chip"><kbd>Tab</kbd>${icon('wind', { size: 16 })}</span>` : ''}</div>
      </div></div>`;
    }
    if (d.active === 'news') {
      return `<div class="news">
        ${ad('ad-top', '<b>MEGA SALE</b><span>Everything must go. Again.</span><u>SHOP NOW</u>')}
        <div class="news-head"><strong>The Harbour Post</strong><span>Local</span><span>Weather</span><span>Tides</span><span>Food</span></div>
        <div class="news-cols"><div class="news-story">
          <h2>The slow ferry is back, and nobody is in a hurry</h2>
          <p class="news-by">Inês Duarte, from the upper deck</p>
          <div class="news-photo"></div>
          <p>For the first time in six years the 7:40 crossing takes the long way round, past the lighthouse and the old sardine works.</p>
          ${ad('ad-mid', '<b>Doctors stunned by this one weird kettle</b><u>LEARN MORE</u>')}
          <p>It adds eleven minutes. On the first morning the queue for it was twice as long as the queue for the fast one.</p>
          <p>“You can hear the water,” said one passenger, and went back to doing nothing at all.</p>
        </div><div class="news-side">
          ${ad('ad-side', '<i>-70%</i><b>Hot deals near you</b><span>Only 2 left!</span><u>CLAIM</u>')}
          <h3>Most read</h3><ol><li>High tide moves to 6:12</li><li>A bakery opens at midnight</li><li>Who feeds the harbour cats?</li></ol>
        </div></div>
        ${ad('ad-pop', '<b>You are visitor 1,000,000</b><span>Spin the wheel to win a prize</span><u>SPIN</u>')}
        ${ad('ad-video', '<em></em><b>Video will resume after this ad</b>')}
      </div>`;
    }
    const page = PAGES[d.active];
    return `<div class="pg"><div class="pg-site">${favicon(d.active)}<span>${esc(page.host)}</span></div><div class="pg-col"><h2>${esc(page.title)}</h2><p class="pg-lede">${esc(page.lede)}</p>${page.body.map(p => `<p>${esc(p)}</p>`).join('')}</div></div>`;
  }

  function floatingBar(d) {
    if (!d.floating) return '';
    const option = (mark, title, detail) => `<li class="float-opt"><span class="float-mark">${mark}</span><span class="float-title">${esc(title)}</span><span class="float-detail">${detail}</span></li>`;
    return `<div class="bz-float"><div class="float-field">${icon('search', { size: 22 })}<span class="float-input">alfama</span><kbd class="float-esc">esc</kbd></div>
      <ul class="float-list">${option(icon('search', { size: 17 }), 'alfama', 'Search the web')}${option(favicon('alfama', 's'), PAGES.alfama.title, 'Switch to tab')}</ul></div>`;
  }

  function assistant(d) {
    if (!d.aiOpen) return '';
    return `<div class="ai-head"><span class="ai-brand"><span class="ai-mark">${icon('wind', { size: 14 })}</span>Breezer AI</span><span class="icon-btn">${icon('x', { size: 15 })}</span></div>
      <div class="ai-body"><span class="ai-mark large">${icon('wind', { size: 20 })}</span>
        <h2>What are we working on${d.name ? `, ${esc(d.name)}` : ''}?</h2>
        <div class="ai-suggest"><span>Summarize this page</span><span>Find an answer here</span><span>Help me do something</span></div></div>
      <div class="ai-compose"><span class="ai-page-chip">${favicon(d.active, 's')}<span>${esc(PAGES[d.active].title)}</span></span><span class="ai-input">Ask about this page…</span>
        <span class="ai-compose-row"><span class="ai-control">${icon('pointer', { size: 13 })}Browser control off</span><span class="ai-send">${icon('arrowUp', { size: 15 })}</span></span></div>`;
  }

  // state: { step, look, scheme, tabs, side, address, floatingBar, ai: { status, name } }
  function update(state) {
    const tones = LOOK_TONES[state.look] ?? LOOK_TONES.coast;
    const sidebar = state.tabs === 'sidebar';
    const aiStep = state.step === 'ai' || state.step === 'account';
    const floating = state.step === 'tabs' && state.floatingBar;
    const active = state.step === 'privacy' ? 'news' : aiStep || floating ? 'tram' : 'new';
    const d = {
      look: LOOK_TONES[state.look] ? state.look : 'coast', sidebar, active, floating,
      tabs: active === 'news' ? ['news', ...TABS] : TABS,
      ai: aiStep || state.ai.status !== 'none', aiOpen: aiStep, name: state.ai.name.trim(),
      addressInSide: sidebar && state.address === 'sidebar',
    };
    Object.assign(root.dataset, { look: d.look, scheme: state.scheme, tabs: state.tabs, side: state.side, address: d.addressInSide ? 'sidebar' : 'top', aiOpen: String(d.aiOpen) });
    for (const [name, value] of Object.entries(tones[state.scheme])) root.style.setProperty(`--bz-${name}`, value);
    root.style.setProperty('--bz-art', tones.art ? `url("${d.look}.webp")` : 'none');
    region.strip.innerHTML = strip(d);
    region.side.innerHTML = side(d);
    const count = root.querySelector('[data-blocked-count]')?.textContent;
    region.toolbar.innerHTML = toolbar(d);
    if (count) setBlocked(count);
    region.marks.hidden = sidebar || active !== 'new';
    region.marks.innerHTML = region.marks.hidden ? '' : FAVORITES.map(f => `<span class="mark" ${named(`fav-${f.id}`, 'bz-fav')}><span class="fav fav-s">${siteIcon(f.icon)}</span>${f.title}</span>`).join('');
    // Redrawing the page would put blown-away ads back, so it waits for a real change.
    const key = [active, active === 'new' ? `${d.look} ${d.ai}` : ''].join('|');
    if (key !== shown) { shown = key; region.view.innerHTML = view(d); }
    region.float.hidden = !floating;
    if (floating !== Boolean(region.float.firstChild)) region.float.innerHTML = floatingBar(d);
    region.ai.innerHTML = assistant(d);
  }

  function setBlocked(n) {
    const el = root.querySelector('[data-blocked-count]');
    if (el) el.textContent = String(n);
  }

  // ------------------------------------------------------------------ ads
  // Blocking is shown, not described: the sample page's ads are blown clean out of
  // the window. Copies fly over the sky while the page closes up behind them.
  let timers = [], showing = false;
  const stopAds = (air) => { timers.forEach(clearTimeout); timers = []; air.replaceChildren(); };
  function blowAds(air, { wait = 0, onGust = () => {} } = {}) {
    stopAds(air);
    showing = false;
    const news = root.querySelector('.news');
    if (!news) return;
    if (reduced()) { news.dataset.blocked = 'true'; setBlocked(23); return; }
    news.dataset.blocked = 'false';
    setBlocked(0);
    const ads = [...news.querySelectorAll('.ad')];
    for (const el of ads) el.getAnimations({ subtree: true }).forEach(a => a.cancel());
    timers.push(setTimeout(() => {
      onGust();
      const scale = Number(container.style.getPropertyValue('--k')) || 1;
      ads.forEach((el, i) => {
        const inner = el.firstElementChild, at = inner.getBoundingClientRect(), copy = document.createElement('div');
        copy.className = `ad ad-loose ${el.className.replace('ad ', '')}`;
        copy.append(inner.cloneNode(true));
        copy.style.cssText = `left:${at.left}px;top:${at.top}px;width:${inner.offsetWidth}px;height:${inner.offsetHeight}px;scale:${scale}`;
        air.append(copy);
        const spin = (i % 2 ? 1 : -1) * (16 + i * 9), delay = i * 95;
        copy.animate([
          { transform: 'none', opacity: 1, easing: 'cubic-bezier(.3, 0, .6, .5)' },
          { transform: `translate(-22px, 5px) rotate(${-spin * .12}deg) skewX(4deg)`, offset: .16, easing: 'cubic-bezier(.5, 0, .7, .4)' },
          { transform: `translate(${innerWidth * 1.15}px, ${-180 - i * 70}px) rotate(${spin}deg) skewX(-16deg) scale(.86)`, opacity: .9 },
        ], { duration: 1050, delay, fill: 'both' }).finished.then(() => copy.remove(), () => {});
        const height = el.offsetHeight;
        inner.style.visibility = 'hidden';
        if (!el.matches('.ad-pop, .ad-video')) el.animate([{ height: `${height}px` }, { height: '0px', margin: '0px' }], { duration: 760, delay: delay + 320, easing: 'cubic-bezier(.3, 1, .3, 1)', fill: 'both' });
      });
      const from = performance.now();
      const count = () => {
        if (showing) return;
        const k = Math.min(1, (performance.now() - from) / 1300);
        setBlocked(Math.round(23 * (1 - (1 - k) ** 3)));
        if (k < 1) timers.push(setTimeout(count, 40));
        else news.dataset.blocked = 'true';
      };
      count();
    }, wait));
  }
  function showAds(air) {
    stopAds(air);
    showing = true;
    const news = root.querySelector('.news');
    if (!news) return;
    news.dataset.blocked = 'false';
    setBlocked(0);
    [...news.querySelectorAll('.ad')].forEach((el, i) => {
      el.getAnimations().forEach(a => a.cancel());
      const inner = el.firstElementChild;
      inner.style.visibility = '';
      if (reduced()) return;
      if (!el.matches('.ad-pop, .ad-video')) el.animate([{ height: '0px' }, { height: `${el.offsetHeight}px` }], { duration: 380, delay: i * 60, easing: 'cubic-bezier(.2, .9, .2, 1)', fill: 'backwards' });
      inner.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 80 + i * 60, easing: 'cubic-bezier(.2, 1.3, .4, 1)', fill: 'backwards' });
    });
  }

  return { root, update, blowAds, showAds, stopAds, get adsShown() { return showing; } };
}
