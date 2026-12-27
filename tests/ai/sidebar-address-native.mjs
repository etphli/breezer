// node tests/ai/sidebar-address-native.mjs /path/to/Breezer.app-or-chrome.exe
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

assert.equal(process.argv.length, 3, 'Pass the packaged Breezer app or executable.');
const target = resolve(process.argv[2]);
const executablePath = target.endsWith('.app') ? join(target, 'Contents/MacOS/Breezer') : target;
const playwright = process.env.BREEZER_PLAYWRIGHT_MODULE;
const { chromium } = await import(playwright ? pathToFileURL(resolve(playwright)) : 'playwright');
const origin = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj';
const profile = await mkdtemp(join(tmpdir(), 'breezer-native-sidebar-address-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: false, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND', '--window-size=1080,750'],
  });
  // First-run setup has the whole window until it is finished.
  const setup = context.pages().find(page => page.url().endsWith('/first-run.html'))
    ?? await context.waitForEvent('page', { predicate: page => page.url().endsWith('/first-run.html'), timeout: 15000 });
  await setup.evaluate(async () => {
    const { saveSetup } = await import('./setup-state.js');
    await saveSetup(chrome.storage.local, { step: 'ready', completed: true, skipped: true });
  });
  const settings = await context.newPage();
  await setup.close();
  settings.setDefaultTimeout(15000);
  await settings.goto(`${origin}/workspace.html#/settings/layout`);
  await settings.evaluate(() => chrome.breezerPrivate.setAppearance({
    layout: 'sidebar', frameless: true, alwaysShowSidebar: true,
    alwaysShowTopBar: true, bookmarkBarMode: 'hidden',
  }));
  const toggle = settings.locator('#experiment-sidebarSearch');
  const appearance = patch => settings.evaluate(patch => chrome.breezerPrivate.setAppearance(patch), patch);
  const setSidebarAddress = async on => {
    await toggle.setChecked(on);
    await settings.waitForFunction(async expected =>
      (await chrome.breezerPrivate.getAppearance()).sidebarAddressSearch === expected, on);
  };
  const height = () => settings.evaluate(() => innerHeight);
  await setSidebarAddress(false);
  await settings.waitForTimeout(800);
  const withTopBar = await height();
  await setSidebarAddress(true);
  // The page reaches the window's top edge, whatever the saved top bar pin says.
  // Elsewhere a strip for the window controls takes about the same height.
  if (process.platform === 'darwin') await settings.waitForFunction(value => innerHeight > value + 15, withTopBar);
  await settings.waitForTimeout(800);
  const full = await height();
  const stays = async reason => {
    await settings.waitForTimeout(800);
    assert.equal(await height(), full, reason);
  };
  // A fixed point can land on a settings row and change it.
  const leaveSidebar = () => settings.getByRole('heading', { level: 1 }).click();
  await appearance({ alwaysShowTopBar: false });
  await stays('An unpinned top bar changes nothing.');
  await appearance({ alwaysShowTopBar: true });
  await stays('A pinned top bar stays replaced.');

  // Attach to the embedded workspace, with no sidebar document in any tab.
  const browser = await context.browser().newBrowserCDPSession();
  const hostPrefix = `${origin}/workspace.html#/sidebar?w=`;
  const deadline = Date.now() + 15000;
  let host;
  while (!host && Date.now() < deadline) {
    const targets = (await browser.send('Target.getTargets')).targetInfos;
    host = targets.find(target => target.url.startsWith(hostPrefix));
    if (!host) await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(host, 'The browser has an embedded workspace sidebar.');
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId: host.targetId, flatten: false });
  let nextId = 0;
  const send = async (method, params) => {
    const id = ++nextId;
    let receive, timer;
    try {
      const response = new Promise((resolve, reject) => {
        receive = event => {
          if (event.sessionId !== sessionId) return;
          const data = JSON.parse(event.message);
          if (data.id !== id) return;
          if (data.error) reject(new Error(data.error.message));
          else resolve(data.result);
        };
        timer = setTimeout(() => reject(new Error(`Timed out on ${method}`)), 5000);
        browser.on('Target.receivedMessageFromTarget', receive);
      });
      await browser.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) });
      return await response;
    } finally {
      clearTimeout(timer);
      browser.off('Target.receivedMessageFromTarget', receive);
    }
  };
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  const press = async selector => {
    const point = await evaluate(`(() => {
      const { x, y, width, height } = document.querySelector('${selector}').getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, width, height };
    })()`);
    assert.ok(point?.width && point.height, `${selector} is visible in the embedded sidebar.`);
    const { x, y } = point;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  assert.equal(await evaluate(`document.querySelector('.sidebar-address-display').textContent`), 'Breezer Settings');
  await press('#sidebar-address');
  assert.equal(await evaluate('document.activeElement.id'), 'sidebar-address', 'The address field takes focus inside the sidebar.');
  await stays('Editing the address keeps the top bar away.');
  await leaveSidebar();

  // The window controls keep a band at the top, with the page buttons in it.
  const band = await evaluate(`parseFloat(getComputedStyle(document.getElementById('sidebar')).paddingTop)`);
  const back = await evaluate(`document.getElementById('sidebar-back').getBoundingClientRect().top`);
  if (process.platform !== 'linux') assert.ok(band >= 28, `The band is ${band}px high.`);
  assert.ok(back >= 0 && back < 40, `Back sits ${back}px from the top.`);

  // The extensions menu opens without the toolbar it normally hangs from.
  const pages = context.pages().length;
  await press('#sidebar-extensions');
  await stays('The extensions menu keeps the top bar away.');
  assert.equal(context.pages().length, pages, 'The native menu opens instead of the extensions page.');
  await leaveSidebar();

  // Page buttons act on the selected tab.
  await settings.evaluate(() => { location.hash = '#/settings/general'; });
  await press('#sidebar-back');
  await settings.waitForFunction(() => location.hash === '#/settings/layout');
  await press('#sidebar-forward');
  await settings.waitForFunction(() => location.hash === '#/settings/general');
  await press('#sidebar-back');
  await settings.waitForFunction(() => location.hash === '#/settings/layout');
  await press('#sidebar-toggle');
  await settings.waitForFunction(async () => (await chrome.breezerPrivate.getAppearance()).alwaysShowSidebar === false);
  await appearance({ alwaysShowSidebar: true });
  await browser.send('Target.detachFromTarget', { sessionId });

  await appearance({ frameless: false });
  await stays('The top bar stays replaced without frameless mode.');
  await appearance({ layout: 'top' });
  await settings.waitForFunction(value => innerHeight < value - 15, full);
  await appearance({ layout: 'sidebar', frameless: true });
  await settings.waitForFunction(value => innerHeight === value, full);
  await setSidebarAddress(false);
  await settings.waitForFunction(value => Math.abs(innerHeight - value) <= 2, withTopBar);
  console.log('PASS: the sidebar address replaces the top bar until it is turned off, and carries its buttons.');
} finally {
  try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
}
