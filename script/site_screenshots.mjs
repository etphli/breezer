// Capture the website's product screenshots from the shipped extension pages.
//   node script/site_screenshots.mjs [OUTPUT_DIRECTORY]   (default: site/shots)
//
// Pages render in Chrome against the same chrome.* fixtures the browser tests use,
// in the Coast look. Tabs, chats and pages are made up and match the live demo.
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONNECTED, installFixture as installNewTab } from '../tests/ai/newtab-browser-fixture.mjs';
import { installFixture as installWorkspace } from '../tests/ai/workspace-browser-fixture.mjs';
import { installFixture as installSettings } from '../tests/ai/settings-browser-fixture.mjs';
import { installFixture as installSetup } from '../tests/ai/onboarding-browser-fixture.mjs';
import { installPanelFixture } from '../tests/ai/panel-browser-fixture.mjs';
import { installPanelAreaEvents } from '../tests/ai/fixtures/host-main-port/panel-storage-fixture.mjs';
import { THEME_LOOKS } from '../features/ai/extension/panel-theme.js';
import { pageContext } from '../features/ai/extension/page-context.js';
import { SITES } from '../site/demo-window.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extension = resolve(repo, 'features/ai/extension');
const output = resolve(process.argv[2] || resolve(repo, 'site/shots'));
const { chromium } = await import(resolve(repo, 'tests/ai/node_modules/playwright/index.mjs'));

const SEED = THEME_LOOKS.coast.seed;
const EXPERIMENTS = {
  version: 1, glass: true, glassOpacity: 66, sidebarSearch: false,
  newTabComposer: true, newTabRecentChats: true, newTabShortcuts: false, newTabClock: true, spaceDock: true,
};
const LOOK = { name: 'Coast', theme: SEED, colorMode: 'light', preset: 'coast' };
const LOCAL = { breezerExperiments: EXPERIMENTS, 'theme.artwork.v1': LOOK };
const APPEARANCE = {
  layout: 'sidebar', sidebarMode: 'expanded', theme: SEED, colorMode: 'light', showBookmarks: true, sidebarWidth: 260,
  sidebarFontSize: 15, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true,
  alwaysShowSidebar: false, alwaysShowTopBar: true, themeCanRestore: true,
};
// The sidebar's tabs, and the conversation beside the tram page.
const ICON = art => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${SITES[art]}</svg>`;
const TABS = [
  ['cal', 'https://calendar.example/', 'Calendar', 'calendar'], ['mail', 'https://mail.example/', 'Mail', 'mail'],
  ['notes', 'https://fieldnotes.example/', 'Notes', 'note'], ['music', 'https://radio.example/', 'Music', 'music'],
  ['tram', 'https://lisbonwalks.example/tram-28', 'Tram 28: a slow loop through Lisbon', 'tram'], ['alfama', 'https://lisbonwalks.example/alfama', 'Alfama on foot', 'walk'],
  ['news', 'https://harbourpost.example/ferry', 'Harbour Post: the slow ferry is back', 'news'], ['bread', 'https://kitchentable.example/sourdough', 'Sourdough, second try', 'bread'],
  ['budget', 'https://fieldnotes.example/budget', 'December budget', 'note'], ['new', 'chrome://newtab/', 'New Tab', 'wind'],
];
function sidebarSeed() {
  const personal = 'space-personal', [entries, tabs] = [{}, []];
  const store = { version: 1, rev: 1, prefs: { newTabPosition: 'bottom', closeButton: 'hover' },
    spaces: [['space-personal', 'Personal', 'mint'], ['space-studio', 'Studio', 'violet'], ['space-travel', 'Travel', 'blue']].map(([id, name, tone]) => ({ id, name, tone, pinned: [] })) };
  TABS.forEach(([id, url, title, art], index) => {
    entries[id] = { kind: 'entry', id: `e-${id}`, url, title };
    tabs.push({ id: index + 1, windowId: 7, index, url, title, favIconUrl: `data:image/svg+xml,${encodeURIComponent(ICON(art))}`, active: id === 'new', pinned: index < 6, incognito: false, status: 'complete' });
  });
  store.favorites = ['cal', 'mail', 'notes', 'music'].map(id => entries[id]);
  store.spaces[0].pinned = [{ kind: 'folder', id: 'f-lisbon', name: 'Weekend in Lisbon', open: true, children: [entries.tram, entries.alfama] }];
  const members = { version: 1, session: 'S1', prev: '', tabs: Object.fromEntries(tabs.map((tab, i) => [tab.id, { s: personal, u: tab.url, k: 'S1', ...(i < 6 ? { e: `e-${TABS[i][0]}` } : {}) }])) };
  return { tabs, local: { 'workspace.v1': store, 'workspace.members.v1': members }, session: { 'workspace.session': 'S1' } };
}
const CHAT = [
  { id: 'c1', role: 'user', text: 'We have one morning. What should we not miss?', contextTitle: 'Tram 28: a slow loop through Lisbon' },
  { id: 'c1-reply', role: 'assistant', text: 'Ride the tram early, then walk back down.\n\n1. **Before 9:00** Board at Martim Moniz, where you can still get a window seat.\n2. **9:30** Get off at Portas do Sol for the view.\n3. **10:00** Walk down through Alfama to the river.' },
  { id: 'c2', role: 'user', text: 'Where should we sit?', contextTitle: 'Tram 28: a slow loop through Lisbon' },
  { id: 'c2-reply', role: 'assistant', text: 'On the right. The page says that side has the better view on the climb.' },
  { id: 'c3', role: 'user', text: 'Write Marta a note with the plan.', contextTitle: 'Tram 28: a slow loop through Lisbon' },
  { id: 'c3-reply', role: 'assistant', text: 'Meet me at Martim Moniz at 8:45. We’ll ride the 28 up to Portas do Sol for the view, then walk down through Alfama to the river.' },
];

// Copied from tests/ai/experiments-browser.test.mjs: the APIs the New Tab experiments use.
function extendNewTab() {
  const fx = window.fx;
  Object.assign(fx, { searches: [], panels: [], focused: [], updated: [] });
  const session = structuredClone(window.fxSeed.conversations);
  const listeners = [];
  const notify = (changes) => setTimeout(() => listeners.forEach((fn) => fn(structuredClone(changes), 'session')), 0);
  chrome.storage.session = {
    async get(key) { return key == null ? structuredClone(session) : Object.fromEntries([key].flat().filter((k) => k in session).map((k) => [k, structuredClone(session[k])])); },
    async set(values) { const changes = {}; for (const [k, v] of Object.entries(values)) { changes[k] = { oldValue: session[k], newValue: structuredClone(v) }; session[k] = structuredClone(v); } notify(changes); },
    async remove(keys) { const changes = {}; for (const k of [keys].flat()) if (k in session) { changes[k] = { oldValue: session[k] }; delete session[k]; } notify(changes); },
    onChanged: { addListener: (fn) => listeners.push(fn), removeListener() {} },
  };
  fx.session = session;
  chrome.search = { async query(options) { fx.searches.push(options); } };
  chrome.sidePanel = { open(options) { fx.panels.push(options); return Promise.resolve(); } };
  fx.chatTabs = window.fxSeed.chatTabs.map(tab => ({ url: chrome.runtime.getURL('panel.html?view=chat'), ...tab }));
  chrome.tabs.getCurrent = async () => ({ id: 7, windowId: 1 });
  chrome.tabs.get = async id => structuredClone(fx.chatTabs.find(tab => tab.id === id));
  chrome.tabs.update = async (id, changes) => {
    fx.updated.push([id, changes]);
    if (fx.failNavigation) throw new Error('synthetic navigation failure');
    if (changes.url) location.assign(changes.url);
    return { id, windowId: fx.chatTabs.find(tab => tab.id === id)?.windowId ?? 1 };
  };
  const query = chrome.tabs.query;
  chrome.tabs.query = async (options) => options?.url ? fx.chatTabs.filter(tab => tab.url === options.url) : query(options);
  chrome.windows = {
    async getAll({ populate } = {}) {
      return [1, 2].map(id => ({ id, type: 'normal', ...(populate ? { tabs: fx.chatTabs.filter(tab => tab.windowId === id) } : {}) }));
    },
    async getCurrent() { return { id: 1, state: window.fxSeed.windowState }; },
    async update(id, props) { fx.focused.push([id, props]); return { id }; },
  };
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/_favicon/') {
      const tab = TABS.find(([, address]) => address === url.searchParams.get('pageUrl'));
      response.setHeader('Content-Type', 'image/svg+xml');
      return response.end(tab ? ICON(tab[3]) : '');
    }
    // /site/ serves the sample page's photo; everything else is the extension.
    const [root, name] = url.pathname.startsWith('/site/') ? [resolve(repo, 'site'), url.pathname.slice(5)] : [extension, url.pathname];
    const path = resolve(root, `.${name}`);
    if (!path.startsWith(`${root}${sep}`)) throw new Error('Outside the extension');
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp3': 'audio/mpeg' })[extname(path)] || 'application/octet-stream');
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BREEZER_TEST_BROWSER || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined),
});
const failures = [];
async function shoot(name, { viewport, init, path, ready, settle = 600, clock = false, body }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce', locale: 'en-US' });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.fulfill({ status: 204 }));
  await context.addInitScript({ content: init });
  const page = await context.newPage();
  if (clock) await page.clock.setFixedTime(new Date(2026, 11, 22, 9, 41));
  page.on('pageerror', (error) => failures.push(`${name}: ${error.message}`));
  if (body) await page.route(`${base}${path}`, route => route.fulfill({ contentType: 'text/html', body }));
  await page.goto(`${base}${path}`);
  await ready(page);
  await page.waitForTimeout(settle);
  const png = await page.screenshot({ type: 'png', animations: 'disabled' });
  // The site serves WebP: the full capture plus, for wide captures, a 1280px copy for srcset.
  // newtab.jpg stays as the og:image because some link previews lack WebP.
  const sizes = png.readUInt32BE(16) > 1280 ? [['', 0], ['-1280', 1280]] : [['', 0]];
  for (const [suffix, width] of sizes) {
    const file = resolve(output, `${name}${suffix}.webp`);
    await writeFile(file, await encodeWebp(page, png, width));
    console.log(`Saved ${file}`);
  }
  if (name === 'newtab') {
    const file = resolve(output, 'newtab.jpg');
    await page.screenshot({ path: file, type: 'jpeg', quality: 86, scale: 'css', animations: 'disabled' });
    console.log(`Saved ${file}`);
  }
  await context.close();
}

async function encodeWebp(page, png, width) {
  const base64 = await page.evaluate(async ({ data, width }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const scale = width ? width / bitmap.width : 1;
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, { data: png.toString('base64'), width });
  return Buffer.from(base64, 'base64');
}

try {
  await shoot('newtab', {
    viewport: { width: 1280, height: 800 }, clock: true, path: '/newtab.html',
    init: `
      localStorage.setItem('shortcut-fixture', JSON.stringify(${JSON.stringify(LOCAL)}));
      (${installNewTab})(${JSON.stringify({ view: { ...CONNECTED, topSites: [], organato: { enabled: false } }, appearance: APPEARANCE })});
      window.fxSeed = { conversations: {}, chatTabs: [], windowState: 'normal' };
      (${extendNewTab})();
    `,
    ready: (page) => page.waitForFunction(() => document.documentElement.dataset.loaded === 'true' && document.documentElement.dataset.look === 'coast'),
  });

  // A finished conversation about the tram page.
  await shoot('assistant', {
    viewport: { width: 400, height: 850 }, path: '/panel.html',
    init: `
      localStorage.setItem('breezer-fixture-local', JSON.stringify(${JSON.stringify(LOCAL)}));
      sessionStorage.setItem('breezer-fixture-session', JSON.stringify(${JSON.stringify({ 'breezer-conversation-7': CHAT })}));
      (${installPanelFixture})(); (${installPanelAreaEvents})();
      chrome.breezerPrivate.getAppearance = async () => (${JSON.stringify(APPEARANCE)});
      testProviders[0].models = [{ ...testProviders[0].models[0], id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }];
      testProviders[0].defaultModel = 'gpt-6.2-sol';
      const send = emit;
      window.emit = message => send(message.type === 'context' ? { ...message, context: { title: ${JSON.stringify(CHAT[0].contextTitle)}, url: 'https://lisbonwalks.example/tram-28', tabId: 11 } } : message);
    `,
    ready: async (page) => {
      await page.getByRole('button', { name: /GPT-6.2 Sol/ }).waitFor();
      await page.getByText('Meet me at Martim Moniz').waitFor();
      await page.evaluate(() => document.activeElement?.blur());
    },
  });

  await shoot('sidebar', {
    viewport: { width: 300, height: 820 }, path: '/workspace.html#/sidebar?w=7',
    init: `
      localStorage.setItem('fx-appearance', JSON.stringify(${JSON.stringify(APPEARANCE)}));
      (${installWorkspace})(${JSON.stringify({ seed: (() => { const seed = sidebarSeed(); Object.assign(seed.local, LOCAL); return seed; })(), bridge: true, splitView: true })});
      const manifest = chrome.runtime.getManifest?.bind(chrome.runtime) ?? (() => ({}));
      chrome.runtime.getManifest = () => ({ ...manifest(), permissions: ['favicon'] });
    `,
    ready: (page) => page.getByText('Sourdough, second try').first().waitFor(),
  });

  // The setup steps for the look and for moving in from another browser.
  for (const [name, step] of [['welcome', 'look'], ['import', 'import']]) {
    await shoot(name, {
      viewport: { width: 1280, height: 800 }, path: '/first-run.html', settle: 1500, clock: true,
      init: `(${installSetup})(${JSON.stringify({ bridge: true, layout: 'sidebar', local: { ...LOCAL, 'breezer.setup.v1': { step, completed: false } } })});`,
      ready: (page) => page.locator('#welcome[data-ready="true"]').waitFor({ state: 'attached' }),
    });
  }

  await shoot('settings', {
    viewport: { width: 1280, height: 860 }, path: '/workspace.html#/settings/appearance',
    init: `
      localStorage.setItem('fx-appearance', JSON.stringify(${JSON.stringify(APPEARANCE)}));
      (${installSettings})(${JSON.stringify({ colorMode: 'light', theme: SEED, initialLocal: LOCAL })});
      chrome.breezerPrivate ??= {};
      chrome.breezerPrivate.getAppearance = async () => JSON.parse(localStorage.getItem('fx-appearance'));
    `,
    // Low enough to show all six seas.
    ready: async (page) => {
      await page.locator('#theme-swatches').waitFor();
      await page.locator('#theme-swatches').getByText('Sage', { exact: true }).evaluate(name => name.closest('button, label').scrollIntoView({ block: 'start' }));
    },
  });

  await shoot('whats-new', {
    viewport: { width: 1280, height: 800 }, path: '/whats-new.html', init: '',
    ready: (page) => page.getByRole('heading', { level: 1 }).waitFor(),
  });

  // The shipped control frame over a made-up booking page.
  await shoot('browser-control', {
    viewport: { width: 1100, height: 850 }, path: '/table.html', init: 'window.chrome = { runtime: { sendMessage: async () => {} } };',
    body: await readFile(resolve(repo, 'script/site_booking_page.html'), 'utf8'),
    ready: async (page) => {
      await page.waitForLoadState('networkidle');
      await page.evaluate(`(${pageContext})('overlay-start', { sessionId: 'shot' })`);
      const box = await page.getByRole('button', { name: 'Reserve' }).boundingBox();
      await page.evaluate(`(${pageContext})('pointer', ${JSON.stringify({ sessionId: 'shot', x: box.x + box.width * .62, y: box.y + box.height * .55 })})`);
    },
  });
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
