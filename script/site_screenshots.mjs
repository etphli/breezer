// Capture the website's product screenshots from the shipped extension pages.
//   node script/site_screenshots.mjs [OUTPUT_DIRECTORY]   (default: site/shots)
//
// Pages render in Chrome against the same chrome.* fixtures the browser tests use,
// in the Charcoal look, dark mode, with every experiment on except the sidebar
// address field. All data is disposable sample data.
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOW, CONNECTED, installFixture as installNewTab } from '../tests/ai/newtab-browser-fixture.mjs';
import { seed as workspaceSeed, installFixture as installWorkspace } from '../tests/ai/workspace-browser-fixture.mjs';
import { installFixture as installSettings } from '../tests/ai/settings-browser-fixture.mjs';
import { installPanelFixture } from '../tests/ai/panel-browser-fixture.mjs';
import { installPanelAreaEvents } from '../tests/ai/fixtures/host-main-port/panel-storage-fixture.mjs';
import { THEME_LOOKS } from '../features/ai/extension/panel-theme.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extension = resolve(repo, 'features/ai/extension');
const output = resolve(process.argv[2] || resolve(repo, 'site/shots'));
const { chromium } = await import(resolve(repo, 'tests/ai/node_modules/playwright/index.mjs'));

const SEED = THEME_LOOKS.charcoal.seed;
const EXPERIMENTS = {
  version: 1, glass: true, glassOpacity: 66, sidebarSearch: false,
  newTabComposer: true, newTabRecentChats: true, newTabShortcuts: true, spaceDock: true, personality: 'warm',
};
const LOOK = { name: 'Charcoal', theme: SEED, colorMode: 'dark', preset: 'charcoal' };
const LOCAL = { breezerExperiments: EXPERIMENTS, 'theme.artwork.v1': LOOK };
const APPEARANCE = {
  layout: 'sidebar', sidebarMode: 'expanded', theme: SEED, colorMode: 'dark', showBookmarks: true, sidebarWidth: 260,
  sidebarFontSize: 15, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true,
  alwaysShowSidebar: false, alwaysShowTopBar: true, themeCanRestore: true,
};
const CHATS = {
  'breezer-conversation-1': [{ role: 'user', text: 'Help me plan my history essay' }, { role: 'assistant', text: 'Start with a clear question about the cause.' }],
  'breezer-conversation-2': [{ role: 'user', text: 'Compare two laptops for school' }, { role: 'assistant', text: 'The lighter one wins for carrying daily.' }],
};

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

const COLORS = ['#1a73e8', '#c2410c', '#0f766e', '#7c3aed', '#be123c', '#15803d', '#b45309', '#334155'];
const favicon = (pageUrl) => {
  const host = new URL(pageUrl).hostname;
  const color = COLORS[[...host].reduce((sum, c) => sum + c.charCodeAt(0), 0) % COLORS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22" font-family="Helvetica" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">${host[0]?.toUpperCase() || '?'}</text></svg>`;
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/_favicon/') { response.setHeader('Content-Type', 'image/svg+xml'); response.end(favicon(url.searchParams.get('pageUrl'))); return; }
    const path = resolve(extension, `.${url.pathname}`);
    if (!path.startsWith(`${extension}${sep}`)) throw new Error('Outside the extension');
    response.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' })[extname(path)] || 'application/octet-stream');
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
async function shoot(name, { viewport, init, path, ready, settle = 600, clock = false }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: 'dark', reducedMotion: 'reduce', locale: 'en-US' });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.fulfill({ status: 204 }));
  await context.addInitScript({ content: init });
  const page = await context.newPage();
  if (clock) await page.clock.setFixedTime(NOW);
  page.on('pageerror', (error) => failures.push(`${name}: ${error.message}`));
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
    await page.screenshot({ path: file, type: 'jpeg', quality: 86, animations: 'disabled' });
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
  // New Tab: composer, recent chats, compact shortcuts and glass.
  await shoot('newtab', {
    viewport: { width: 1280, height: 800 }, clock: true, path: '/newtab.html',
    init: `
      localStorage.setItem('shortcut-fixture', JSON.stringify(${JSON.stringify(LOCAL)}));
      (${installNewTab})(${JSON.stringify({ view: { ...CONNECTED, organato: { enabled: false } }, appearance: APPEARANCE })});
      window.fxSeed = { conversations: ${JSON.stringify(CHATS)}, chatTabs: [], windowState: 'normal' };
      (${extendNewTab})();
    `,
    ready: (page) => page.waitForFunction(() => document.documentElement.dataset.loaded === 'true' && document.documentElement.dataset.look === 'charcoal'),
  });

  // Assistant panel with the Warm personality.
  await shoot('assistant', {
    viewport: { width: 400, height: 850 }, path: '/panel.html',
    init: `
      localStorage.setItem('breezer-fixture-local', JSON.stringify(${JSON.stringify(LOCAL)}));
      (${installPanelFixture})(); (${installPanelAreaEvents})();
    `,
    ready: async (page) => {
      await page.getByRole('button', { name: /GPT-6.1 Sol/ }).waitFor();
      await page.waitForFunction(() => document.documentElement.dataset.look === 'charcoal');
    },
  });

  // Sidebar with the alternate space dock and glass, without the address field.
  const workspace = workspaceSeed();
  Object.assign(workspace.local, LOCAL);
  await shoot('sidebar', {
    viewport: { width: 300, height: 820 }, path: '/workspace.html#/sidebar?w=7',
    init: `
      localStorage.setItem('fx-appearance', JSON.stringify(${JSON.stringify(APPEARANCE)}));
      (${installWorkspace})(${JSON.stringify({ seed: workspace, bridge: true })});
    `,
    ready: async (page) => {
      await page.getByText('Arc review notes').first().waitFor();
      await page.waitForFunction(() => document.documentElement.dataset.look === 'charcoal' || document.documentElement.dataset.scheme === 'dark');
    },
  });

  // Settings > General, where Chrome data is imported.
  await shoot('import', {
    viewport: { width: 1280, height: 860 }, path: '/workspace.html#/settings/general',
    init: `
      localStorage.setItem('fx-appearance', JSON.stringify(${JSON.stringify(APPEARANCE)}));
      (${installSettings})(${JSON.stringify({ colorMode: 'dark', theme: SEED, initialLocal: LOCAL })});
      chrome.breezerPrivate ??= {};
      chrome.breezerPrivate.getAppearance = async () => JSON.parse(localStorage.getItem('fx-appearance'));
    `,
    ready: (page) => page.getByRole('heading', { name: 'General' }).first().waitFor(),
  });

  // Settings > Appearance with Charcoal chosen.
  await shoot('settings', {
    viewport: { width: 1280, height: 860 }, path: '/workspace.html#/settings/appearance',
    init: `
      localStorage.setItem('fx-appearance', JSON.stringify(${JSON.stringify(APPEARANCE)}));
      (${installSettings})(${JSON.stringify({ colorMode: 'dark', theme: SEED, initialLocal: LOCAL })});
      chrome.breezerPrivate ??= {};
      chrome.breezerPrivate.getAppearance = async () => JSON.parse(localStorage.getItem('fx-appearance'));
    `,
    ready: (page) => page.locator('#theme-swatches').waitFor(),
  });
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
