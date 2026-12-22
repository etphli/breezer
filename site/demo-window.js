// The sample Breezer window on the homepage. It follows the window that Breezer
// draws beside its setup steps (features/ai/extension/setup-window.js), but this
// one can be used. Vercel builds only site/, so the drawings are copied here.
// Every page, ad and reply is made up and nothing leaves the visitor's browser.

// Surface, card, ink, muted ink and accent for each look, from setup-window.js.
const LOOKS = {
  'coast': { name: 'Coast', light: ['#e7edf4', '#fbfcfd', '#16263a', '#56677c', '#365e8c'], dark: ['#142131', '#1b2a3d', '#e8eef6', '#9fb0c4', '#9cc0ea'] },
  'amber': { name: 'Amber', light: ['#f3e8e3', '#fdf9f7', '#331a14', '#77544a', '#a14a39'], dark: ['#24130f', '#301b16', '#f7e9e4', '#c9a79c', '#f0a28d'] },
  'fjord': { name: 'Fjord', light: ['#e5ecf0', '#fafcfd', '#172630', '#556875', '#3d5d73'], dark: ['#131d24', '#1a2730', '#e6eef3', '#9fb2bf', '#a2c3d8'] },
  'dusk-sea': { name: 'Dusk sea', light: ['#ebeaf4', '#fbfbfe', '#22203d', '#625f83', '#5b5994'], dark: ['#19182c', '#222139', '#ecebf8', '#adabcb', '#bdbbf2'] },
  'night': { name: 'Night', light: ['#e6e8f2', '#fbfbfe', '#171d36', '#565d7c', '#34478a'], dark: ['#111733', '#182042', '#e8eaf7', '#a0a7c8', '#aab8f0'] },
};

const ICONS = {
  calendar: '<rect x="4" y="5.5" width="16" height="14" rx="3"/><path d="M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5"/>',
  mail: '<rect x="3.5" y="6" width="17" height="12.5" rx="3"/><path d="M4.5 8l7.5 5.5L19.500 8"/>',
  note: '<path d="M6.500 4h11a1.500 1.500 0 0 1 1.500 1.500V14l-5.500 6H6.500A1.500 1.500 0 0 1 5 18.500v-13A1.500 1.500 0 0 1 6.500 4zM13.500 20v-4.500a1.500 1.500 0 0 1 1.500-1.500h4M8.500 8.500h7M8.500 12h4"/>',
  music: '<path d="M9 17.500V6l10-2v11.500"/><circle cx="6.700" cy="17.500" r="2.300"/><circle cx="16.700" cy="15.500" r="2.300"/>',
  shield: '<path d="M12 3.500l7 2.500v5.500c0 4.300-2.900 7.400-7 9-4.100-1.600-7-4.700-7-9V6z"/><path d="M9 12l2.200 2.200L15.200 10"/>',
  wind: '<path d="M3 8.5h10.5a3 3 0 1 0-3-3"/><path d="M3 12.5h15a3 3 0 1 1-3 3"/><path d="M3 16.5h6.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M7 7l10 10M17 7L7 17"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  split: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M12 5v14"/>',
  tabs: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M9.5 5v14"/>',
};

// Site icons, drawn in color the way real favicons are.
export const SITES = {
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

const day = (offset, options) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toLocaleDateString('en', options);
};
const MONTH = day(0, { month: 'long' });

const PAGES = {
  tram: { title: 'Tram 28: a slow loop through Lisbon', host: 'lisbonwalks.example', site: 'Lisbon Walks', art: 'tram', kind: 'article', photo: 'tram',
    lede: 'The yellow tram climbs from Martim Moniz to Campo de Ourique in about forty minutes. Go early and sit on the right.',
    body: ['Board at Martim Moniz before 9 a.m. and you will get a window seat. The line passes Graça and Alfama on the way.', 'Get off at Portas do Sol for the view, then walk down through Alfama to the river. The last tram back leaves at 22:45.'],
    summary: 'Board at Martim Moniz before 9 a.m. for a window seat, then get off at Portas do Sol and walk down to the river. The full loop takes about forty minutes.' },
  alfama: { title: 'Alfama on foot', host: 'lisbonwalks.example', site: 'Lisbon Walks', art: 'walk', kind: 'article', photo: 'alfama',
    lede: 'Start at the cathedral and let the stairs decide. The walk takes about two hours with stops.',
    body: ['Miradouro de Santa Luzia is the first lookout. Come back at sunset, when the tiles catch the light.', 'For lunch, look for grilled sardines on Rua de São Pedro. Most kitchens close at 3 p.m.'],
    summary: 'A two-hour walk from the cathedral. Stop at Miradouro de Santa Luzia, and eat on Rua de São Pedro before 3 p.m.' },
  news: { title: 'Harbour Post: the slow ferry is back', host: 'harbourpost.example', art: 'news', kind: 'news',
    summary: 'The 7:40 ferry takes the long way round again, past the lighthouse and the old sardine works. It adds eleven minutes, and the queue for it was twice as long.' },
  inbox: { title: 'Inbox', host: 'mail.example', art: 'mail', kind: 'mail',
    rows: [['Rui Matos', 'Saturday dinner moved to 8:30', 'Same place. Ana is bringing the good olives.', '9:41', '#c9567a'], ['Lisbon Walks', 'Your route is ready', 'Tram 28, Alfama and one long lunch.', '8:02', '#1f8a70'], ['Ana Reis', 'Shared “Lisbon list” with you', 'I added the bookshop near the river.', 'Yesterday', '#7a63c7'], ['Studio Nine', 'Round 2 notes on the logo', 'We like option B. Can it sit a little tighter?', 'Yesterday', '#3b7fc4'], ['Harbour Library', 'Two books are due soon', 'Renew them online before Friday.', day(-3, { weekday: 'short' }), '#b5652b']],
    summary: 'Three messages need you: dinner moved to 8:30 on Saturday, Studio Nine wants tighter spacing on option B, and two library books are due by Friday.' },
  bread: { title: 'Sourdough, second try', host: 'kitchentable.example', site: 'Kitchen Table', art: 'bread', kind: 'article', photo: 'bread',
    lede: 'The first loaf was a paperweight. This one rose, and the difference was patience.',
    body: ['Keep the starter near 24 °C and feed it twice a day for a week. It is ready when it doubles within six hours.', 'Bake with the lid on for twenty minutes, then without it for twenty-five. Wait an hour before you cut it.'],
    summary: 'Feed the starter twice a day at 24 °C until it doubles in six hours. Bake 20 minutes covered and 25 uncovered, then wait an hour.' },
  budget: { title: `${MONTH} budget`, host: 'fieldnotes.example', site: 'Fieldnotes', art: 'note', kind: 'list',
    rows: [['Rent', '€1,150'], ['Groceries', '€310'], ['Lisbon weekend', '€420'], ['Gifts', '€180'], ['Left to plan', '€240']],
    summary: 'You have planned €2,060 and have €240 left. After rent, the Lisbon weekend is the biggest line at €420.' },
  brief: { title: 'Client brief: a warmer mark', host: 'studionine.example', site: 'Studio Nine', art: 'news', kind: 'article',
    lede: 'The logo needs to work at 12 pixels and on the side of a delivery van.',
    body: ['Round 1 felt too corporate. Keep the lowercase b, bring the letters closer and lose the outline.', 'Send two versions by Thursday, one on paper and one on dark green.'],
    summary: 'Send two warmer versions by Thursday. Keep the lowercase b, tighten the letters and drop the outline.' },
  board: { title: 'Moodboard', host: 'board.example', site: 'Board', art: 'music', kind: 'board',
    tiles: [['#c8d6c1', 'Sage paper'], ['#2f3b35', 'Forest ink'], ['#e9dccb', 'Oat'], ['#b5652b', 'Clay accent'], ['#f4f1ec', 'Off-white'], ['#3b5f7a', 'Harbour blue']],
    summary: 'Six colours for the rebrand: sage, forest, oat, clay, off-white and harbour blue.' },
  invoice: { title: 'Invoice for Studio Nine', host: 'fieldnotes.example', site: 'Fieldnotes', art: 'note', kind: 'list',
    rows: [['Brand workshop', '€1,200'], ['Logo exploration', '€2,400'], ['Two rounds of changes', '€800'], ['Total', '€4,400']],
    summary: 'The invoice totals €4,400. Logo exploration is just over half of it.' },
  flights: { title: 'Lisbon flights for Friday', host: 'skyfare.example', site: 'Skyfare', art: 'walk', kind: 'list',
    rows: [['07:40 to 10:15, direct', '€96'], ['12:05 to 16:50, one stop', '€71'], ['18:30 to 21:05, direct', '€128']],
    summary: 'The 07:40 is the cheapest direct flight at €96. The 12:05 saves €25 but adds a stop.' },
  packing: { title: 'Packing list', host: 'fieldnotes.example', site: 'Fieldnotes', art: 'note', kind: 'checks',
    rows: [['Passport', true], ['Walking shoes', true], ['Rain jacket', false], ['Plug adapter', true], ['A book for the ferry', false]],
    summary: 'You still need a rain jacket and a book. Everything else is packed.' },
  cal: { title: 'Calendar', host: 'calendar.example', art: 'calendar', kind: 'calendar', summary: 'The dentist is tomorrow at 9:30, and dinner with Rui is the only evening plan.' },
  notes: { title: 'Fieldnotes', host: 'fieldnotes.example', site: 'Fieldnotes', art: 'note', kind: 'list',
    rows: [['Lisbon list', 'Shared with Ana'], [`${MONTH} budget`, 'Edited today'], ['Gift ideas', '6 items'], ['Reading', '3 books']],
    summary: 'Four notes. The Lisbon list is shared with Ana and the budget changed today.' },
  music: { title: 'Late set from Porto', host: 'radio.example', art: 'music', kind: 'music', summary: 'A late jazz set recorded in Porto. “Slow Ferry” is playing and four tracks follow it.' },
};
const FAVORITES = [
  { id: 'cal', name: 'Calendar', icon: 'calendar', color: '#d9534f' },
  { id: 'inbox', name: 'Mail', icon: 'mail', color: '#3b7fc4' },
  { id: 'notes', name: 'Notes', icon: 'note', color: '#c79a1e' },
  { id: 'music', name: 'Music', icon: 'music', color: '#7a63c7' },
];
const SPACES = {
  personal: { name: 'Personal', color: '#3a9d84', folder: { name: 'Weekend in Lisbon', open: true, tabs: ['tram', 'alfama'] }, tabs: ['news', 'bread', 'budget', 'new'], active: 'new' },
  studio: { name: 'Studio', color: '#7a63c7', folder: { name: 'Brand refresh', open: true, tabs: ['brief', 'board'] }, tabs: ['invoice'], active: 'brief' },
  travel: { name: 'Travel', color: '#3b7fc4', folder: null, tabs: ['flights', 'packing', 'tram'], active: 'flights' },
};
const BLOCKED = 23;
const ASK = ['Summarize this page', 'What should I do first?'];

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (name, size = 16) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const site = art => `<span class="fav"><svg viewBox="0 0 24 24" aria-hidden="true">${SITES[art]}</svg></span>`;

export function createDemoWindow(host) {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const state = { space: 'personal', spaces: structuredClone(SPACES), split: null, ai: false, thread: [], look: 'coast', scheme: 'light', drawer: false, typing: false };
  const extra = {}; // New Tabs, searches and Settings opened by the visitor
  let count = 0, focusNext = '', replyTimer = 0, adTimers = [], adsShown = false;

  host.innerHTML = `<div class="bz">
      <span class="bz-lights" aria-hidden="true"><i></i><i></i><i></i></span>
      <div class="bz-side" data-region="side" role="group" aria-label="Sidebar"></div>
      <div class="bz-top" data-region="top"></div>
      <div class="bz-panes" data-region="panes"></div>
      <div class="bz-ai" data-region="ai" role="group" aria-label="Sample assistant" hidden></div>
    </div>
    <div class="bz-air" aria-hidden="true"></div>
    <p class="visually-hidden" role="status"></p>`;
  const root = host.querySelector('.bz');
  const air = host.querySelector('.bz-air');
  const region = Object.fromEntries([...root.querySelectorAll('[data-region]')].map(el => [el.dataset.region, el]));
  const announce = text => { host.querySelector('[role=status]').textContent = text; };

  const space = () => state.spaces[state.space];
  const page = id => PAGES[id] ?? extra[id] ?? { title: 'New Tab', art: 'wind', kind: 'new' };
  const order = () => [...(space().folder?.tabs ?? []), ...space().tabs];

  // ---------------------------------------------------------------- sidebar

  function row(id) {
    const { title, art, kind } = page(id), active = id === space().active;
    const mark = kind === 'settings' || kind === 'search' ? `<span class="fav">${icon(kind === 'search' ? 'search' : 'sliders', 14)}</span>` : site(art);
    return `<div class="bz-tab"${active ? ' data-active' : ''}${id === state.split ? ' data-split' : ''}>
      <button type="button" class="bz-row" data-act="tab" data-id="${id}" data-key="tab-${id}"${active ? ' aria-current="page"' : ''}>${mark}<span>${esc(title)}</span></button>
      <button type="button" class="bz-close" data-act="close" data-id="${id}" data-key="close-${id}" aria-label="Close ${esc(title)}">${icon('x', 13)}</button></div>`;
  }
  const address = () => {
    const { host: name, kind, query } = page(space().active);
    return `<form class="bz-address" data-form="address">${icon(name ? 'lock' : 'search', 12)}<input data-key="address" aria-label="Address" placeholder="Search or enter address" value="${esc(name || query || (kind === 'settings' ? 'Settings' : ''))}" autocomplete="off" spellcheck="false"></form>`;
  };
  const tools = where => `
    <button type="button" class="bz-icon" data-act="ai" data-key="ai-${where}" aria-pressed="${state.ai}" aria-label="Breezer AI" title="Breezer AI">${icon('wind', 18)}</button>
    <button type="button" class="bz-icon" data-act="split" data-key="split-${where}" aria-pressed="${Boolean(state.split)}" aria-label="Split view" title="Split view">${icon('split', 17)}</button>
    <button type="button" class="bz-icon bz-shield" data-act="shield" data-key="shield-${where}" aria-pressed="${!adsShown}" aria-label="Ad blocking" title="Ad blocking">${icon('shield', 17)}<b data-blocked>${adsShown ? 0 : BLOCKED}</b></button>`;

  function side() {
    const { name, color, folder, tabs } = space();
    return `<div class="bz-tools">${tools('side')}</div>
      ${address()}
      <div class="bz-favs">${FAVORITES.map(f => `<button type="button" data-act="tab" data-id="${f.id}" data-key="fav-${f.id}"${f.id === space().active ? ' aria-current="page"' : ''}><i style="--c:${f.color}">${icon(f.icon, 15)}</i>${f.name}</button>`).join('')}</div>
      <div class="bz-space" style="--c:${color}"><span>${name}</span></div>
      <div class="bz-list">
        <button type="button" class="bz-row bz-new" data-act="new" data-key="new">${icon('plus')}<span>New tab</span></button>
        ${folder ? `<div class="bz-folder"${folder.open ? ' data-open' : ''}><button type="button" class="bz-row" data-act="folder" data-key="folder" aria-expanded="${folder.open}">${icon('chevron', 12)}${icon('folder')}<span>${folder.name}</span></button>${folder.open ? folder.tabs.map(row).join('') : ''}</div>` : ''}
        ${tabs.map(row).join('')}
      </div>
      <div class="bz-dock"><div role="group" aria-label="Spaces">${Object.entries(state.spaces).map(([id, s]) => `<button type="button" data-act="space" data-id="${id}" data-key="space-${id}" aria-pressed="${id === state.space}" aria-label="${s.name}" title="${s.name}" style="--c:${s.color}"><i></i></button>`).join('')}</div>
        <button type="button" class="bz-icon" data-act="settings" data-key="settings" aria-label="Settings" title="Settings">${icon('sliders', 18)}</button></div>`;
  }

  // ------------------------------------------------------------------ pages

  const time = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const ad = (kind, body) => `<div class="ad ad-${kind}" aria-hidden="true"><div>${body}</div></div>`;
  const photo = (name, cls = '') => name ? `<div class="pg-photo ${cls}" style="background-image:url('/shots/demo/${name}.webp')" aria-hidden="true"></div>` : '';
  const VIEWS = {
    new: () => `<div class="nt" style="background-image:url('/shots/${state.look}.webp')"><div class="nt-center">
        <p class="nt-clock">${time()}</p><p class="nt-date">${day(0, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <form class="nt-search" data-form="search">${icon('search', 18)}<input data-key="search" aria-label="Search the web or ask Breezer" placeholder="${root.clientWidth < 700 ? 'Search or ask Breezer' : 'Search the web or ask Breezer'}" autocomplete="off" spellcheck="false">
          <button type="button" data-act="ask-mode" aria-label="Ask Breezer" title="Press Tab to ask Breezer"><kbd>Tab</kbd>${icon('wind', 16)}</button></form>
        <div class="nt-matches"></div></div></div>`,
    article: p => `<div class="pg"><header class="pg-site">${site(p.art)}<b>${p.site}</b></header>${photo(p.photo)}
        <article class="pg-text"><h3>${p.title}</h3><p class="pg-lede">${p.lede}</p>${p.body.map(text => `<p>${text}</p>`).join('')}</article></div>`,
    list: p => `<div class="pg"><header class="pg-site">${site(p.art)}<b>${p.site}</b></header><article class="pg-text"><h3>${p.title}</h3>
        <dl>${p.rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl></article></div>`,
    checks: p => `<div class="pg"><header class="pg-site">${site(p.art)}<b>${p.site}</b></header><article class="pg-text"><h3>${p.title}</h3>
        ${p.rows.map(([name, done]) => `<label class="pg-check"><input type="checkbox"${done ? ' checked' : ''}><span>${name}</span></label>`).join('')}</article></div>`,
    board: p => `<div class="pg"><header class="pg-site">${site(p.art)}<b>${p.site}</b></header><article class="pg-text pg-wide"><h3>${p.title}</h3>
        <div class="pg-board">${p.tiles.map(([color, name]) => `<figure><i style="background:${color}"></i><figcaption>${name}</figcaption></figure>`).join('')}</div></article></div>`,
    mail: p => `<div class="pg"><article class="pg-mail"><h3>${p.title} <small>3 unread</small></h3><ul>${p.rows.map(([from, subject, text, when, color], i) => `<li${i < 3 ? ' data-unread' : ''}><i style="background:${color}" aria-hidden="true">${from[0]}</i><div><b>${from}</b><time>${when}</time><span>${subject}</span><p>${text}</p></div></li>`).join('')}</ul></article></div>`,
    calendar: () => {
      const events = [[0, 'Studio, all day', '#7a63c7', 2, 4], [1, 'Dentist, 9:30', '#d9534f', 1, 1], [1, 'Call with Ana', '#3b7fc4', 4, 1], [2, 'Dinner at Rui’s', '#c79a1e', 6, 2], [3, 'Library', '#b5652b', 3, 1], [4, 'Fly to Lisbon', '#1f8a70', 0, 3]];
      return `<div class="pg"><article class="pg-cal"><h3>${day(0, { month: 'long', year: 'numeric' })}</h3><div>${[0, 1, 2, 3, 4].map(d => `<section${d ? '' : ' data-today'}><h4>${day(d, { weekday: 'short' })} <b>${day(d, { day: 'numeric' })}</b></h4>${events.filter(e => e[0] === d).map(([, name, color, top, length]) => `<p style="--c:${color};top:${52 + top * 48}px;height:${length * 48 - 6}px">${name}</p>`).join('')}</section>`).join('')}</div></article></div>`;
    },
    music: () => `<div class="pg pg-music">${photo('album', 'pg-cover')}<article><h3>Late set from Porto</h3><p>Live jazz, recorded after midnight</p><div class="pg-progress" aria-hidden="true"><i></i></div>
        <ol><li aria-current="true">Slow Ferry <span>4:12</span></li><li>Nobody in a Hurry <span>5:37</span></li><li>Sardine Works <span>3:48</span></li><li>Eleven Minutes <span>6:05</span></li><li>High Tide <span>4:51</span></li></ol></article></div>`,
    news: () => `<div class="pg news" data-blocked="${!adsShown}">${ad('top', '<b>MEGA SALE</b><span>Everything must go. Again.</span><u>SHOP NOW</u>')}
        <header class="news-head"><strong>The Harbour Post</strong><span>Local</span><span>Weather</span><span>Tides</span><span>Food</span></header>
        <div class="news-cols"><article><h3>The slow ferry is back, and nobody is in a hurry</h3><p class="news-by">Inês Duarte, from the upper deck</p>${photo('ferry')}
          <p>For the first time in six years the 7:40 crossing takes the long way round, past the lighthouse and the old sardine works.</p>
          ${ad('mid', '<b>Doctors stunned by this one weird kettle</b><u>LEARN MORE</u>')}
          <p>It adds eleven minutes. On the first morning the queue for it was twice as long as the queue for the fast one.</p>
          <p>“You can hear the water,” said one passenger, and went back to doing nothing at all.</p></article>
          <div class="news-side">${ad('side', '<i>-70%</i><b>Hot deals near you</b><span>Only 2 left!</span><u>CLAIM</u>')}<h4>Most read</h4><ol><li>High tide moves to 6:12</li><li>A bakery opens at midnight</li><li>Who feeds the harbour cats?</li></ol></div></div>
        ${ad('pop', '<b>You are visitor 1,000,000</b><span>Spin the wheel to win a prize</span><u>SPIN</u>')}${ad('video', '<em></em><b>Video will resume after this ad</b>')}</div>`,
    search: p => `<div class="pg"><header class="pg-site"><span class="fav">${icon('search', 14)}</span><b>Search</b><small class="bz-tag">Sample results</small></header><article class="pg-text"><h3>Results for “${esc(p.query)}”</h3>
        <p>This demo doesn’t search the web. Try one of its pages instead.</p>
        ${['tram', 'news', 'bread'].map(id => `<button type="button" class="pg-result" data-act="tab" data-id="${id}">${site(PAGES[id].art)}<span><small>${PAGES[id].host}</small><b>${PAGES[id].title}</b></span></button>`).join('')}</article></div>`,
    settings: () => `<div class="pg"><article class="pg-text pg-wide"><h3>Appearance</h3>
        <div class="pg-seg" role="group" aria-label="Mode">${['light', 'dark'].map(s => `<button type="button" data-act="scheme" data-id="${s}" data-key="scheme-${s}" aria-pressed="${s === state.scheme}">${s === 'light' ? 'Light' : 'Dark'}</button>`).join('')}</div>
        <div class="pg-looks" role="group" aria-label="Look">${Object.entries(LOOKS).map(([id, look]) => `<button type="button" data-act="look" data-id="${id}" data-key="look-${id}" aria-pressed="${id === state.look}"><i style="background-image:url('/shots/${id}.webp')"></i>${look.name}</button>`).join('')}</div>
        <p class="pg-note">Breezer has ten looks. These five are in the demo.</p></article></div>`,
  };

  function panes() {
    const ids = [space().active, ...(state.split ? [state.split] : [])];
    const el = region.panes;
    while (el.children.length > ids.length) el.lastChild.remove();
    ids.forEach((id, i) => {
      const p = page(id), key = [id, p.query, p.kind === 'new' || p.kind === 'settings' ? `${state.look} ${state.scheme}` : ''].join('|');
      const pane = el.children[i] ?? el.appendChild(Object.assign(document.createElement('div'), { className: 'bz-pane' }));
      if (pane.dataset.shows === key) return;
      // Redrawing the sample paper mid-gust would put the ads back.
      pane.dataset.shows = key;
      pane.innerHTML = VIEWS[p.kind](p);
    });
    el.toggleAttribute('data-split', ids.length > 1);
  }

  // -------------------------------------------------------------- assistant

  function assistant() {
    region.ai.hidden = !state.ai;
    if (!state.ai) { region.ai.innerHTML = ''; return; }
    const p = page(space().active);
    const chip = p.summary ? `<span class="ai-shared"><span class="ai-page">${site(p.art)}<span>${esc(p.title)}</span></span></span>` : '';
    region.ai.innerHTML = `<div class="ai-head"><span class="ai-mark">${icon('wind', 14)}</span><b>Breezer AI</b><small class="bz-tag">Sample replies</small><button type="button" class="bz-icon" data-act="ai" data-key="ai-close" aria-label="Close assistant">${icon('x', 15)}</button></div>
      <div class="ai-body">${state.thread.length
        ? state.thread.map(m => `<div class="ai-${m.who}">${m.who === 'user' ? '' : `<span class="ai-mark">${icon('wind', 12)}</span>`}<p>${esc(m.text)}</p></div>`).join('')
        : `<div class="ai-start"><span class="ai-mark">${icon('wind', 20)}</span><h3>What are we working on?</h3>${ASK.map(text => `<button type="button" data-act="ask" data-id="${text}">${text}</button>`).join('')}</div>`}</div>
      <form class="ai-form" data-form="ask">${chip}<input data-key="ask" aria-label="Ask about this page" placeholder="${chip ? 'Ask about this page…' : 'Ask anything…'}" autocomplete="off"><button type="submit" aria-label="Send">${icon('arrowUp', 15)}</button></form>`;
    const body = region.ai.querySelector('.ai-body');
    body.scrollTop = body.scrollHeight;
  }

  function ask(text) {
    const p = page(space().active);
    const answer = p.summary ? (/^(summ|what should)/i.test(text) ? p.summary : `${p.summary} In Breezer, your own Codex or Claude account answers the exact question.`) : 'Open a page and ask again. I can summarize it or find an answer on it.';
    clearTimeout(replyTimer);
    const reply = { who: 'reply', text: '' };
    state.thread = [...state.thread.filter(m => m.text), { who: 'user', text }, reply].slice(-6);
    state.ai = true;
    draw();
    announce(answer);
    const words = answer.split(' ');
    let shown = still.matches ? words.length : 0;
    const type = () => {
      reply.text = words.slice(0, shown).join(' ');
      const el = region.ai.querySelector('.ai-reply:last-child p');
      if (el) { el.textContent = reply.text; el.closest('.ai-body').scrollTop = 1e6; }
      if (shown++ < words.length) replyTimer = setTimeout(type, 34);
    };
    replyTimer = setTimeout(type, still.matches ? 0 : 420);
  }

  // -------------------------------------------------------------------- ads
  // The sample ads are blown out of the window, as they are in setup.

  function setBlocked(n) {
    for (const el of root.querySelectorAll('[data-blocked]')) if (el.matches('b')) el.textContent = n;
  }
  function pressShield() {
    for (const el of root.querySelectorAll('.bz-shield')) el.setAttribute('aria-pressed', !adsShown);
  }
  function stopAds() {
    adTimers.forEach(clearTimeout);
    adTimers = [];
    air.replaceChildren();
  }
  function showAds() {
    stopAds();
    adsShown = true;
    setBlocked(0);
    pressShield();
    const news = root.querySelector('.news');
    if (!news) return;
    news.dataset.blocked = 'false';
    for (const el of news.querySelectorAll('.ad')) {
      el.getAnimations().forEach(a => a.cancel());
      el.firstElementChild.style.visibility = '';
    }
  }
  function blowAds() {
    stopAds();
    adsShown = false;
    pressShield();
    const news = root.querySelector('.news');
    if (!news || still.matches) { if (news) news.dataset.blocked = 'true'; setBlocked(BLOCKED); return; }
    const frame = host.getBoundingClientRect(), view = news.getBoundingClientRect();
    [...news.querySelectorAll('.ad')].forEach((el, i) => {
      const inner = el.firstElementChild, at = inner.getBoundingClientRect(), delay = i * 85, spin = (i % 2 ? 1 : -1) * (14 + i * 8);
      if (at.bottom > view.top && at.top < view.bottom) {
        const copy = document.createElement('div');
        copy.className = `bz-loose ${el.className}`;
        copy.append(inner.cloneNode(true));
        copy.style.cssText = `left:${at.left - frame.left}px;top:${at.top - frame.top}px;width:${at.width}px;height:${at.height}px`;
        air.append(copy);
        copy.animate([
          { transform: 'none', easing: 'cubic-bezier(.3, 0, .6, .5)' },
          { transform: `translate(-20px, 5px) rotate(${-spin * .12}deg) skewX(4deg)`, offset: .16, easing: 'cubic-bezier(.5, 0, .7, .4)' },
          { transform: `translate(${innerWidth}px, ${-150 - i * 60}px) rotate(${spin}deg) skewX(-16deg) scale(.86)` },
        ], { duration: 1050, delay, fill: 'both' }).finished.then(() => copy.remove(), () => {});
      }
      const height = el.offsetHeight;
      inner.style.visibility = 'hidden';
      if (!el.matches('.ad-pop, .ad-video')) el.animate([{ height: `${height}px` }, { height: '0px' }], { duration: 700, delay: delay + 300, easing: 'cubic-bezier(.3, 1, .3, 1)', fill: 'both' });
    });
    const from = performance.now();
    const tick = () => {
      const k = Math.min(1, (performance.now() - from) / 1300);
      setBlocked(Math.round(BLOCKED * (1 - (1 - k) ** 3)));
      if (k < 1) adTimers.push(setTimeout(tick, 40));
      else news.dataset.blocked = 'true';
    };
    tick();
  }

  // ----------------------------------------------------------------- update

  function draw() {
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const key = focusNext || focused?.dataset.key || '';
    const typed = !focusNext && focused?.matches('input[data-key]') && focused.dataset.key !== 'address' ? focused.value : null;
    root.dataset.scheme = state.scheme;
    root.toggleAttribute('data-ai', state.ai);
    root.toggleAttribute('data-drawer', state.drawer);
    LOOKS[state.look][state.scheme].forEach((color, i) => root.style.setProperty(`--bz-${['air', 'card', 'ink', 'muted', 'accent'][i]}`, color));
    region.side.innerHTML = side();
    region.top.innerHTML = `<button type="button" class="bz-icon" data-act="drawer" data-key="drawer" aria-expanded="${state.drawer}" aria-label="Tabs">${icon('tabs', 18)}</button><span class="bz-where">${esc(page(space().active).host || page(space().active).title)}</span>${tools('top')}`;
    panes();
    assistant();
    if (key && !(focused?.isConnected && !focusNext)) {
      const next = [...root.querySelectorAll(`[data-key="${CSS.escape(key)}"]`)].find(el => el.getClientRects().length);
      if (next) { if (typed !== null) next.value = typed; next.focus({ preventScroll: true }); }
    }
    focusNext = '';
  }

  function open(id) {
    if (state.split === id) state.split = space().active;
    if (state.split === id) state.split = null;
    // A page found by search joins this space's tabs, so it can be closed and reopened.
    if (!order().includes(id) && !FAVORITES.some(f => f.id === id)) space().tabs.push(id);
    space().active = id;
    if (state.drawer) focusNext ||= 'drawer';
    state.drawer = false;
    draw();
    announce(`Opened ${page(id).title}`);
  }
  function add(tab) {
    const id = `x${++count}`;
    extra[id] = tab;
    space().tabs.push(id);
    open(id);
  }
  function close(id) {
    const ids = order(), at = ids.indexOf(id), rest = ids.filter(x => x !== id), here = space();
    here.tabs = here.tabs.filter(x => x !== id);
    if (here.folder) here.folder.tabs = here.folder.tabs.filter(x => x !== id);
    if (state.split === id) state.split = null;
    if (here.active === id) here.active = rest[Math.min(at, rest.length - 1)] ?? '';
    if (state.split === here.active) state.split = null;
    if (!here.active) { add({ title: 'New Tab', art: 'wind', kind: 'new' }); return; }
    focusNext = `tab-${here.active}`;
    draw();
  }
  function split() {
    if (state.split) state.split = null;
    else {
      const pages = order().filter(id => PAGES[id]);
      if (!PAGES[space().active]) space().active = pages[0] ?? 'tram';
      const at = pages.indexOf(space().active);
      state.split = pages[(at + 1) % pages.length] ?? 'inbox';
      if (state.split === space().active) state.split = 'inbox';
    }
    draw();
    announce(state.split ? `${page(state.split).title} is beside ${page(space().active).title}` : 'Split view closed');
  }
  function settings() {
    const old = space().tabs.find(id => extra[id]?.kind === 'settings');
    if (old) open(old); else add({ title: 'Settings', kind: 'settings' });
  }
  function find(text) {
    const query = text.trim().toLowerCase();
    return query ? Object.keys(PAGES).filter(id => [PAGES[id].title, PAGES[id].host, PAGES[id].lede, ...(PAGES[id].body ?? [])].join(' ').toLowerCase().includes(query)) : [];
  }
  function go(text) {
    if (!text.trim()) return;
    const [match] = find(text);
    focusNext = match ? `tab-${match}` : '';
    if (match) open(match);
    else if (extra[space().active]?.kind === 'search') { Object.assign(extra[space().active], { title: text.trim(), query: text.trim() }); draw(); }
    else add({ title: text.trim(), query: text.trim(), kind: 'search' });
  }
  function askMode(form, on) {
    const input = form.querySelector('input');
    form.toggleAttribute('data-ask', on);
    input.placeholder = on ? 'Ask Breezer' : 'Search the web or ask Breezer';
    input.setAttribute('aria-label', input.placeholder);
    form.parentElement.querySelector('.nt-matches').replaceChildren();
    input.focus({ preventScroll: true });
  }

  const actions = {
    tab: open, close, split, settings, ask,
    new: () => { focusNext = 'search'; add({ title: 'New Tab', art: 'wind', kind: 'new' }); },
    folder: () => { space().folder.open = !space().folder.open; draw(); },
    space: id => { state.space = id; state.split = null; draw(); announce(`${space().name} space`); },
    ai: () => { state.ai = !state.ai; focusNext = state.ai ? 'ask' : root.clientWidth > 700 ? 'ai-side' : 'ai-top'; draw(); },
    drawer: () => {
      state.drawer = !state.drawer;
      if (!state.drawer) focusNext = 'drawer';
      draw();
      // The open page may be a favourite, or inside a closed folder.
      if (state.drawer) (region.side.querySelector('[aria-current="page"]') ?? region.side.querySelector('.bz-new')).focus({ preventScroll: true });
    },
    look: id => { state.look = id; draw(); },
    scheme: id => { state.scheme = id; draw(); },
    shield: () => {
      if (!root.querySelector('.news')) { state.space = 'personal'; state.split = null; if (!order().includes('news')) space().tabs.unshift('news'); open('news'); }
      if (adsShown) blowAds(); else showAds();
      announce(adsShown ? 'Ad blocking is off. The sample ads are showing.' : `Ad blocking is on. ${BLOCKED} requests blocked.`);
    },
    'ask-mode': (id, target) => askMode(target.closest('form'), !target.closest('form').hasAttribute('data-ask')),
  };
  root.addEventListener('click', event => {
    const target = event.target.closest('[data-act]');
    if (target) actions[target.dataset.act](target.dataset.id, target);
    else if (state.drawer && event.target.closest('.bz-panes')) actions.drawer();
  });
  root.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target, input = form.querySelector('input'), text = input.value;
    if (form.dataset.form === 'ask' || form.hasAttribute('data-ask')) {
      if (!text.trim()) return;
      input.value = '';
      focusNext = 'ask';
      ask(text.trim());
    } else go(text);
  });
  root.addEventListener('focusin', event => { if (event.target.matches('.bz-address input')) event.target.select(); });
  root.addEventListener('input', event => {
    if (!event.target.matches('.nt-search input') || event.target.form.hasAttribute('data-ask')) return;
    event.target.form.parentElement.querySelector('.nt-matches').innerHTML = find(event.target.value).slice(0, 4).map(id =>
      `<button type="button" data-act="tab" data-id="${id}">${site(PAGES[id].art)}<span>${esc(PAGES[id].title)}</span><small>${PAGES[id].host}</small></button>`).join('');
  });
  root.addEventListener('keydown', event => {
    const search = event.target.closest('.nt-search');
    if (event.key === 'Tab' && !event.shiftKey && search && event.target.matches('input') && event.target.value && !search.hasAttribute('data-ask')) {
      event.preventDefault();
      askMode(search, true);
    } else if (search || event.target.closest('.nt-matches')) {
      // Arrow keys move between the search box and its suggestions.
      const box = event.target.closest('.nt-center'), stops = [box.querySelector('input'), ...box.querySelectorAll('.nt-matches button')];
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], next = step && stops[stops.indexOf(event.target) + step];
      if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
      else if (event.key === 'Escape') {
        if (search?.hasAttribute('data-ask')) askMode(search, false);
        else { stops[0].focus({ preventScroll: true }); box.querySelector('.nt-matches').replaceChildren(); }
      }
    } else if (event.key === 'Escape') {
      if (state.drawer) actions.drawer();
      else if (state.ai && region.ai.contains(event.target)) actions.ai();
    }
  });
  setInterval(() => { for (const clock of root.querySelectorAll('.nt-clock')) clock.textContent = time(); }, 10_000);
  draw();

  // Each guide starts from the same place, whatever the visitor did before.
  function reset(id) {
    clearTimeout(replyTimer);
    Object.assign(state, { space: 'personal', spaces: structuredClone(SPACES), split: null, ai: false, thread: [], drawer: false });
    if (adsShown) blowAds();
    space().active = id;
  }
  return {
    split() { reset('tram'); split(); return region.panes; },
    ask() { reset('tram'); ask(ASK[0]); return region.ai; },
    block() {
      reset('news');
      draw();
      showAds();
      adTimers.push(setTimeout(() => { blowAds(); announce(`${BLOCKED} requests blocked on this sample page`); }, still.matches ? 0 : 1100));
      return region.panes;
    },
    look() { reset('tram'); settings(); return region.panes; },
  };
}
