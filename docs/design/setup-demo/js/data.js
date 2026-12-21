// Looks and sample content for the demo. Names, seeds and descriptions match
// features/ai/extension/panel-theme.js; surface tokens for the four drawn looks
// come from newtab.css, and the six landscapes use tones taken from their art.

const t = (air, card, ink, muted, accent) => ({ air, card, ink, muted, accent });

export const LOOKS = Object.freeze({
  coast: { name: 'Coast', seed: '#365e8c', description: 'A sailboat in the morning sun.', art: '/art/coast.webp',
    light: t('#e7edf4', '#fbfcfd', '#16263a', '#56677c', '#365e8c'), dark: t('#142131', '#1b2a3d', '#e8eef6', '#9fb0c4', '#9cc0ea') },
  night: { name: 'Night', seed: '#263667', description: 'Moonlight over the water.', art: '/art/night.webp',
    light: t('#e6e8f2', '#fbfbfe', '#171d36', '#565d7c', '#34478a'), dark: t('#111733', '#182042', '#e8eaf7', '#a0a7c8', '#aab8f0') },
  mist: { name: 'Mist', seed: '#315f62', description: 'Sea mist between the headlands.', art: '/art/mist.webp',
    light: t('#e4eeee', '#fafcfc', '#13292a', '#506a6b', '#2f6265'), dark: t('#112123', '#182c2e', '#e3f0f0', '#98b3b3', '#8fd0cf') },
  amber: { name: 'Amber', seed: '#a95140', description: 'A warm horizon at sundown.', art: '/art/amber.webp',
    light: t('#f3e8e3', '#fdf9f7', '#331a14', '#77544a', '#a14a39'), dark: t('#24130f', '#301b16', '#f7e9e4', '#c9a79c', '#f0a28d') },
  'dusk-sea': { name: 'Dusk sea', seed: '#69679b', description: 'Violet hills in the last light.', art: '/art/dusk-sea.webp',
    light: t('#ebeaf4', '#fbfbfe', '#22203d', '#625f83', '#5b5994'), dark: t('#19182c', '#222139', '#ecebf8', '#adabcb', '#bdbbf2') },
  fjord: { name: 'Fjord', seed: '#415e73', description: 'Quiet water between blue peaks.', art: '/art/fjord.webp',
    light: t('#e5ecf0', '#fafcfd', '#172630', '#556875', '#3d5d73'), dark: t('#131d24', '#1a2730', '#e6eef3', '#9fb2bf', '#a2c3d8') },
  charcoal: { name: 'Charcoal', seed: '#2e2f33', description: 'Graphite night with a dotted horizon and a few far lights.',
    light: t('#e9e9e7', '#fbfbfa', '#19191b', '#5d5d61', '#26262a'), dark: t('#141416', '#1d1d20', '#ecebe7', '#9b9a96', '#e7e3d8') },
  plum: { name: 'Plum', seed: '#5b3a6e', description: 'Plum twilight over a fine, drifting dot field.',
    light: t('#ece2ee', '#fcf9fc', '#2b1832', '#6c5673', '#6d3d85'), dark: t('#1f1427', '#2d2036', '#f1e8f4', '#baa8c2', '#dcb8ec') },
  sage: { name: 'Sage', seed: '#7b9384', description: 'Muted green behind frosted panes.',
    light: t('#d3dcd6', '#f6f8f6', '#1b2420', '#52605a', '#1d2622'), dark: t('#1a221e', '#26312b', '#e5ece7', '#a2b2a8', '#dce6df') },
  umber: { name: 'Umber', seed: '#8a5034', description: 'Warm clay and umber, late in the evening.',
    light: t('#ecdccf', '#fbf5f0', '#2f1c13', '#6f5344', '#8a4a2c'), dark: t('#1f150f', '#2c1e16', '#f3e7dd', '#c4aa99', '#e3a37d') },
});
export const LOOK_ORDER = ['coast', 'night', 'mist', 'amber', 'dusk-sea', 'fjord', 'charcoal', 'plum', 'sage', 'umber'];

export const MODE_NAMES = { system: 'Match system', light: 'Light', dark: 'Dark' };

export const IMPORT_SOURCES = [
  { id: 'chrome', name: 'Google Chrome', detail: 'Profile “Personal”, 214 bookmarks', bookmarks: 214, history: 3120 },
  { id: 'safari', name: 'Safari', detail: '86 bookmarks and Reading List', bookmarks: 86, history: 1740 },
  { id: 'firefox', name: 'Firefox', detail: 'Default profile, 41 bookmarks', bookmarks: 41, history: 610 },
];

// Space tones from workspace-store.js, drawn with the sidebar's dot colors.
export const TONES = { mint: '#3a9d84', tide: '#3b7fc4', dusk: '#7a63c7', rose: '#c9567a', pollen: '#b8901d', graphite: '#5b6170' };

export const FAVORITES = [
  { id: 'f-cal', title: 'Calendar', host: 'calendar.harbor.app', letter: 'Ca', color: '#d9534f' },
  { id: 'f-mail', title: 'Mail', host: 'mail.harbor.app', letter: 'Ma', color: '#3b7fc4' },
  { id: 'f-notes', title: 'Notes', host: 'fieldnotes.app', letter: 'No', color: '#c79a1e' },
  { id: 'f-music', title: 'Music', host: 'listen.radio', letter: 'Mu', color: '#7a63c7' },
];

// Each space: pinned folder plus loose tabs. Pages use a handful of templates.
export const SPACES = [
  {
    id: 'personal', name: 'Personal', tone: 'mint',
    folders: [{ id: 'fo-lisbon', name: 'Weekend in Lisbon', open: true, tabs: ['p-tram', 'p-alfama'] }],
    tabs: ['p-inbox', 'p-sourdough', 'p-budget'],
  },
  {
    id: 'studio', name: 'Studio', tone: 'dusk',
    folders: [{ id: 'fo-brand', name: 'Brand refresh', open: true, tabs: ['s-moodboard', 's-type'] }],
    tabs: ['s-feedback', 's-invoice'],
  },
  {
    id: 'travel', name: 'Travel', tone: 'tide',
    folders: [],
    tabs: ['t-flights', 't-hotel', 't-packing'],
  },
];

export const PAGES = {
  'p-tram': { title: 'Tram 28 timetable and stops', host: 'tramline.pt', letter: 'T', color: '#e0a526', kind: 'article',
    lede: 'Tram 28 runs every 11 minutes from Martim Moniz to Campo de Ourique. Board early: by 10 a.m. the queue reaches the corner.',
    body: ['First tram 6:00, last tram 22:45. Weekend service is the same, with extra cars on Saturday afternoons.', 'Tickets on board cost €3.10. A 24-hour card covers trams, buses and the Santa Justa lift.'] },
  'p-alfama': { title: 'An unhurried walk through Alfama', host: 'slowcity.travel', letter: 'S', color: '#2e8b74', kind: 'article',
    lede: 'Start at the cathedral and let the stairs decide. The route below takes about two hours with stops.',
    body: ['Miradouro de Santa Luzia is the first lookout. Come back at sunset when the tiles catch the light.', 'Lunch: grilled sardines on Rua de São Pedro. Most places stop serving at 3 p.m.'] },
  'p-inbox': { title: 'Inbox (3)', host: 'mail.harbor.app', letter: 'M', color: '#3b7fc4', kind: 'mail',
    rows: [['Rui Matos', 'Saturday dinner moved to 8:30', '9:41 AM'], ['Harbor Bank', 'Your December statement is ready', '8:02 AM'], ['Ana from Fieldnotes', 'Shared “Lisbon list” with you', 'Yesterday'], ['Studio Nine', 'Round 2 feedback on the logo', 'Mon']] },
  'p-sourdough': { title: 'How a sourdough starter works', host: 'kitchentable.co', letter: 'K', color: '#b5652b', kind: 'article',
    lede: 'A starter is flour, water and the wild yeast that was already on the grain. Feed it, wait, and it rises.',
    body: ['Keep it at 24 °C and feed it twice a day for the first week. Discard half before each feeding.', 'It is ready when it doubles within six hours and smells mildly sour, not like nail polish.'] },
  'p-budget': { title: 'December budget', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['Rent', '€1,150'], ['Groceries', '€310'], ['Lisbon weekend', '€420'], ['Gifts', '€180'], ['Left to plan', '€240']] },
  's-moodboard': { title: 'Moodboard — Brand refresh', host: 'board.canvasly.app', letter: 'C', color: '#7a63c7', kind: 'board' },
  's-type': { title: 'Type specimens for the new logo', host: 'foundry.studio', letter: 'F', color: '#2b2b33', kind: 'article',
    lede: 'Three candidates for the wordmark, each tested at 12 px and on a delivery van.',
    body: ['The humanist sans holds up best at small sizes. The geometric option looks sharper on signage.', 'Client preference from round 1: warmer, less corporate, keep the lowercase b.'] },
  's-feedback': { title: 'Client feedback — round 2', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['Logo', 'Prefers option B, tighter spacing'], ['Colors', 'Keep the green, drop the orange'], ['Website', 'Hero photo feels too dark'], ['Next review', 'Thursday, 3 p.m.']] },
  's-invoice': { title: 'Invoice #0142 — Studio Nine', host: 'ledger.harbor.app', letter: 'L', color: '#3a9d84', kind: 'list',
    rows: [['Brand workshop', '€1,200'], ['Logo exploration', '€2,400'], ['Revisions (2 rounds)', '€800'], ['Total due Jan 15', '€4,400']] },
  't-flights': { title: 'Lisbon flights · Fri 9 Jan', host: 'skyfare.travel', letter: 'S', color: '#3b7fc4', kind: 'list',
    rows: [['07:40 → 10:15', 'Direct · €96'], ['12:05 → 16:50', '1 stop · €71'], ['18:30 → 21:05', 'Direct · €128']] },
  't-hotel': { title: 'Casa do Largo — your booking', host: 'stays.harbor.app', letter: 'H', color: '#c9567a', kind: 'article',
    lede: 'Two nights, Friday 9 to Sunday 11 January. Check-in from 3 p.m.; the key box code arrives the day before.',
    body: ['Free cancellation until 7 January. Breakfast is served on the terrace from 8 to 10:30.'] },
  't-packing': { title: 'Packing list', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['Passport', 'Packed'], ['Walking shoes', 'Packed'], ['Rain jacket', 'To buy'], ['Adapter (type F)', 'Packed']] },
  // Favorites open these.
  'f-cal': { title: 'Calendar — December', host: 'calendar.harbor.app', letter: 'C', color: '#d9534f', kind: 'list',
    rows: [['Mon 22', 'Dentist, 9:30'], ['Wed 24', 'Dinner at Rui’s, 8:30'], ['Fri 26', 'Studio closed'], ['Fri 9 Jan', 'Flight to Lisbon, 7:40']] },
  'f-mail': { ref: 'p-inbox' },
  'f-notes': { title: 'Fieldnotes', host: 'fieldnotes.app', letter: 'F', color: '#c79a1e', kind: 'list',
    rows: [['Lisbon list', 'Shared with Ana'], ['December budget', 'Edited today'], ['Gift ideas', '6 items'], ['Reading', '3 books']] },
  'f-music': { title: 'Listening now', host: 'listen.radio', letter: 'L', color: '#7a63c7', kind: 'article',
    lede: 'Late-night jazz, live from Porto. 1,204 people are listening.', body: ['Next up: a set recorded at Hot Clube in 1986.'] },
};

export function page(id) {
  const value = PAGES[id];
  return value?.ref ? PAGES[value.ref] : value;
}

export const ORGANATO_TASKS = [
  { title: 'Essay draft', due: 'Due Friday', tone: '#d9534f' },
  { title: 'Chem quiz', due: 'Monday', tone: '#c79a1e' },
  { title: 'Lab report', due: 'Next Wednesday', tone: '#3a9d84' },
];

export const AI_SUGGESTIONS = ['Summarize this page', 'Find an answer here', 'Help me do something'];
