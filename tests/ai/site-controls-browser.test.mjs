import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureScreenshot, chromium, evidenceDir, executablePath, extensionRoot, serve, skip } from './browser-test-utils.mjs';

test('site controls in a disposable extension isolate Find entry, preserve focus and require trusted clicks',
  { skip, timeout: 30000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'breezer-site-controls-'));
    const { base, close } = await serve({ handle(_, res) {
      res.setHeader('content-type', 'text/html');
      res.end('<input value="draft"><p id="one">Needle</p><p id="two">Needle</p>');
      return true;
    } });
    let context;
    t.after(async () => { await context?.close(); await close(); await rm(dir, { recursive: true, force: true }); });
    for (const file of ['site-controls.js', 'link-actions.js']) {
      await copyFile(join(extensionRoot, file), join(dir, file));
    }
    // Stand in for Chromium's native menu grant only on the loopback fixture.
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({
      name: 'Site controls fixture', manifest_version: 3, version: '1.0',
      permissions: ['tabs', 'scripting', 'contextMenus', 'activeTab'], host_permissions: ['http://127.0.0.1/*'],
      background: { service_worker: 'worker.js', type: 'module' },
    }));
    await writeFile(join(dir, 'worker.js'), `
      import { registerSiteControls } from './site-controls.js';
      registerSiteControls({ ...chrome, contextMenus: {
        ...chrome.contextMenus, onClicked: { addListener(fn) { self.invoke = fn; } }
      }, scripting: { executeScript(options) { return self.injection = chrome.scripting.executeScript(options); } } });
    `);
    context = await chromium.launchPersistentContext(join(dir, 'profile'), {
      channel: 'chromium', executablePath, headless: true,
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    });
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked', { path: dir });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(base + '/?utm_source=ad&id=5#here');
    await page.focus('input');
    await page.evaluate(() => {
      window.captured = [];
      for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input']) {
        window.addEventListener(type, event => captured.push(event.key ?? event.data), true);
      }
      window.prompt = () => { throw new Error('Page prompt called'); };
    });
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    assert.ok(await page.evaluate(() => window.captured.includes('x')));
    await page.evaluate(() => { window.captured.length = 0; });
    await worker.evaluate(async url => {
      const tab = (await chrome.tabs.query({})).find(t => t.url === url);
      self.run = async (func, ...args) => (await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func, args,
      }))[0].result;
      self.openPanel = async () => {
        self.invoke({ menuItemId: 'breezer-site-controls', pageUrl: url }, tab);
        await self.injection;
      };
      await self.run(() => {
        self.shares = [];
        Object.defineProperty(navigator, 'share', { value: async data => shares.push(data), configurable: true });
        Object.defineProperty(navigator, 'canShare', { value: () => true });
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => self.copied = text } });
        self.panel = () => chrome.dom.openOrClosedShadowRoot(document.documentElement.lastElementChild);
      });
    }, page.url());
    const open = () => worker.evaluate(() => self.openPanel());
    const click = async label => {
      const [x, y] = await worker.evaluate(label => self.run(name => {
        const { x, y, width, height } = panel().querySelector('[aria-label="' + name + '"]').getBoundingClientRect();
        return [x + width / 2, y + height / 2];
      }, label), label);
      await page.mouse.click(x, y);
    };
    assert.equal(await page.locator('html > div').count(), 0);
    await open();
    await open();
    assert.equal(await page.locator('html > div').count(), 1);
    await captureScreenshot(page, { path: join(evidenceDir(), 'site-controls.png'),
      clip: { x: page.viewportSize().width - 350, y: 0, width: 350, height: 280 } });
    const search = async value => {
      const dialog = page.waitForEvent('dialog', { timeout: 3000 });
      const clicked = click('Find on page…');
      const prompt = await dialog;
      assert.equal(prompt.type(), 'prompt');
      assert.equal(prompt.message(), 'Find on page');
      if (value === null) await prompt.dismiss();
      else await prompt.accept(value);
      await clicked;
    };
    assert.equal(await worker.evaluate(() => self.run(() => {
      panel().querySelector('[aria-label="Find on page…"]').click();
      return panel().querySelector('input') === null && panel().activeElement.textContent === 'Find on page…';
    })), true);
    const match = () => page.evaluate(() => getSelection().anchorNode?.parentElement?.id);
    await search('Needle');
    assert.deepEqual(await page.evaluate(() => window.captured), []);
    assert.equal(await match(), 'one');
    await click('Next match');
    assert.equal(await match(), 'two');
    await click('Previous match');
    assert.equal(await match(), 'one');
    await search(null);
    await click('Next match');
    assert.equal(await match(), 'two');
    await page.keyboard.press('Shift+Enter');
    assert.equal(await match(), 'one');
    await page.keyboard.press('Enter');
    assert.equal(await match(), 'two');
    await search('Unmatched private query');
    assert.equal(await worker.evaluate(() => self.run(() => panel().querySelector('output').textContent)), 'No matches');
    assert.equal(await worker.evaluate(() => self.run(() => panel().textContent.includes('Unmatched private query'))), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
    await open();
    await click('Copy clean link');
    const link = base + '/?id=5#here';
    assert.equal(await worker.evaluate(() => self.run(() => self.copied)), link);
    assert.deepEqual(await worker.evaluate(() => self.run(() => {
      panel().querySelector('[aria-label="Share…"]').click();
      return shares;
    })), []);
    await click('Share…');
    assert.deepEqual(await worker.evaluate(() => self.run(() => shares)), [{ url: link }]);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('html > div').count(), 0);
    assert.equal(await page.inputValue('input'), 'draft');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
    await worker.evaluate(() => self.run(() => { Object.defineProperty(navigator, 'share', { value: undefined }); }));
    await open();
    assert.equal(await worker.evaluate(() => self.run(() => !!panel().querySelector('[aria-label="Share…"]'))), false);
    const next = context.waitForEvent('page');
    await click('Site settings');
    const settings = await next;
    await settings.waitForURL('chrome://settings/content/siteDetails?site=' + encodeURIComponent(base));
  });
