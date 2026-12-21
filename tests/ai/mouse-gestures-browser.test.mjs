import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenshot, chromium, evidenceDir, executablePath, extensionRoot, skip } from './browser-test-utils.mjs';

test('mouse bindings require explicit site opt-in and leave ordinary clicks alone', { skip, timeout: 30000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-mouse-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['mouse-gestures.js', 'mouse-gestures-content.js', 'mouse-gestures-page.js',
    'mouse-gestures.html', 'mouse-gestures.css', 'link-routing.css']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  const { host_permissions, optional_host_permissions } = JSON.parse(await readFile(join(extensionRoot, 'manifest.json')));
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer mouse fixture', version: '1.0', manifest_version: 3,
    permissions: ['scripting', 'storage', 'tabs'], host_permissions, optional_host_permissions,
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), `
    import { registerMouseGestures } from './mouse-gestures.js';
    registerMouseGestures(chrome);
  `);
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'], viewport: { width: 850, height: 930 },
  });
  context.setDefaultTimeout(4000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const settings = await context.newPage();
  await settings.goto('chrome-extension://' + id + '/mouse-gestures.html');
  const page = await context.newPage();
  const site = 'https://en.wikipedia.org';
  await page.route('**/*', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><body style="height:5000px"><script>
      window.menus = [];
      addEventListener('contextmenu', e => { menus.push(e.defaultPrevented); e.preventDefault(); });
    </script>`,
  }));
  await page.goto(site + '/test');
  async function drag(x = 0, y = 100) {
    await page.keyboard.down('Alt');
    await page.mouse.move(300, 300);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(300 + x, 300 + y, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Alt');
  }
  await drag();
  assert.equal(await page.evaluate(() => scrollY), 0);
  await settings.bringToFront();
  await settings.evaluate(() => {
    const request = chrome.permissions.request;
    chrome.permissions.request = async params => {
      window.requested = params.origins;
      return params.origins[0].includes('example.org') ? false : request(params);
    };
  });
  const enable = async address => {
    await settings.fill('#url', address);
    await settings.click('form button');
  };
  await enable('https://*.example.org');
  assert.equal(await settings.evaluate(() => window.requested), undefined);
  await enable('https://example.org:1234/test');
  await settings.getByText(/Access declined/).waitFor();
  assert.deepEqual(await settings.evaluate(() => window.requested), ['https://example.org/*']);
  assert.deepEqual(await settings.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
  await enable(site + '/test');
  await settings.waitForSelector('#bindings select');
  await settings.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length);
  assert.deepEqual(await settings.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts())[0].matches), [site + '/*']);
  await settings.selectOption('[name=middle]', 'top');
  await settings.getByText('Bindings saved.').waitFor();
  await settings.selectOption('[name=previous]', 'bottom');
  await settings.waitForFunction(async () => (await chrome.storage.local.get(null))['breezer-mouse:https://en.wikipedia.org'].previous === 'bottom');
  await captureScreenshot(settings, { path: join(evidenceDir(), 'mouse-gestures.png') });
  await settings.setViewportSize({ width: 320, height: 780 });
  assert.equal(await settings.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.bringToFront();
  await page.reload();
  await page.mouse.click(200, 200, { button: 'right' });
  assert.deepEqual(await page.evaluate(() => menus), [false]);
  await drag(0, 10);
  await drag(100, 100);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await drag();
  await page.waitForFunction(() => scrollY > 3000);
  await page.mouse.click(200, 200, { button: 'middle' });
  await page.waitForFunction(() => scrollY === 0);
  await page.evaluate(() => history.pushState(null, '', '/second'));
  const input = await context.newCDPSession(page);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await input.send('Input.dispatchMouseEvent', { type, x: 250, y: 250, button: 'back', buttons: type === 'mousePressed' ? 8 : 0, clickCount: 1 });
  }
  await page.waitForFunction(() => scrollY > 3000);
  assert.equal(page.url(), site + '/second');
  await drag(-100, 0);
  await page.waitForURL(site + '/test');
  const stale = await context.newPage();
  await stale.goto(settings.url());
  await stale.waitForSelector('[name=middle]');
  await settings.click('#disable');
  await settings.waitForFunction(async () => !(await chrome.scripting.getRegisteredContentScripts()).length);
  await stale.selectOption('[name=middle]', 'reload');
  await stale.getByText('Gestures are off on all sites.').waitFor();
  await page.bringToFront();
  await page.evaluate(() => { scrollTo(0, 0); menus.length = 0; });
  await drag();
  assert.deepEqual(await page.evaluate(() => [scrollY, menus]), [0, [false]]);
  assert.deepEqual(await settings.evaluate(async () => (await chrome.permissions.getAll()).origins.sort()), host_permissions.sort());
});
