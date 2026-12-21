import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureScreenshot, chromium, evidenceDir, extensionRoot, launch, serve, skip } from './browser-test-utils.mjs';

test('capture previews use Chromium PNGs and copy only on request', { skip, timeout: 90000 }, async t => {
  const site = await serve({ handle(url, response) {
    if (url.pathname !== '/fixture') return false;
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><style>body{margin:0;height:2000px;background:linear-gradient(white 760px,blue 760px 840px,white 840px)}button{position:absolute;left:40px;top:600px;width:160px;height:80px;background:red}</style><button onclick="window.activated=true"></button>');
    return true;
  } });
  t.after(site.close);
  const folder = await mkdtemp(join(tmpdir(), 'breezer-capture-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['page-capture.js', 'page-capture.html', 'page-capture-preview.js']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Breezer capture fixture', version: '1.0', manifest_version: 3, incognito: 'not_allowed',
    permissions: ['activeTab', 'contextMenus', 'debugger', 'scripting', 'tabs'], action: {},
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  // Substitute the menu gesture, keeping activeTab, isolated selection,
  // chrome.debugger, preview window and one-shot messaging real.
  await writeFile(join(folder, 'worker.js'), `
    import { registerPageCapture } from './page-capture.js';
    chrome.action.onClicked.addListener(() => {});
    registerPageCapture({ runtime: chrome.runtime, scripting: chrome.scripting, tabs: chrome.tabs,
      debugger: chrome.debugger, windows: chrome.windows,
      contextMenus: { remove: chrome.contextMenus.remove, create: chrome.contextMenus.create,
        onClicked: { addListener(fn) { globalThis.clickMenu = fn; } } } });
  `);
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder,
      '--enable-unsafe-extension-debugging', '--force-device-scale-factor=2', '--window-size=800,740'],
    viewport: null,
  });
  context.setDefaultTimeout(10000);
  const cdp = await context.browser().newBrowserCDPSession();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(site.base + '/fixture');
  await page.evaluate(() => new Promise(resolve => { scrollTo(0, 500); requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const { targetId } = targetInfos.find(info => info.url === page.url());
  await cdp.send('Extensions.triggerAction', { id, targetId });
  const captureMode = mode => worker.evaluate(async ([url, mode]) => {
    const [tab] = await chrome.tabs.query({ url });
    await globalThis.clickMenu({ menuItemId: 'breezer-page-capture-' + mode, pageUrl: url, frameId: 0 }, tab);
  }, [page.url(), mode]);
  // Intercept the clipboard before preview code runs. Never read or write the
  // system clipboard, even if the page starts copying without a user gesture.
  await context.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:') return;
    window.copies = [];
    // Keep the browser's own canShare check. Cancel before handing the
    // reviewed file to any native destination.
    window.shared = [];
    if (typeof navigator.share === 'function') navigator.share = async payload => {
      const [file] = payload.files;
      const bitmap = await createImageBitmap(file);
      window.shared.push({ keys: Object.keys(payload), files: payload.files.length,
        type: file.type, dimensions: bitmap.width + ' × ' + bitmap.height });
      bitmap.close();
      throw new DOMException('', 'AbortError');
    };
    navigator.clipboard.write = async items => {
      if (window.denyCopy) throw new DOMException('', 'NotAllowedError');
      for (const item of items) {
        const bitmap = await createImageBitmap(await item.getType('image/png'));
        const context = new OffscreenCanvas(1, 1).getContext('2d');
        context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
        window.copies.push({ types: item.types, dimensions: bitmap.width + ' × ' + bitmap.height,
          pixel: Array.from(context.getImageData(0, 0, 1, 1).data) });
        bitmap.close();
      }
    };
  });
  const previews = [];
  context.on('page', preview => previews.push(preview));
  for (const mode of ['region', 'element', 'visible', 'full', 'scaled']) {
    if (mode === 'scaled') await page.evaluate(() => { document.body.style.height = '15000px'; });
    await page.bringToFront();
    const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
    const dimensions = {
      region: '200 × 80', element: '320 × 160', visible: width * 2 + ' × ' + height * 2,
      full: width * 2 + ' × 4000', scaled: '800 × 15000',
    }[mode];
    const capture = captureMode(mode === 'scaled' ? 'full' : mode);
    if (['region', 'element'].includes(mode)) {
      await page.locator('html > div').waitFor({ timeout: 3000 });
      if (mode === 'element') await page.mouse.click(100, 140);
      if (mode === 'region') {
        await page.mouse.move(160, 160);
        await page.mouse.down();
        await page.mouse.move(60, 120);
        await page.mouse.up();
      }
    }
    await capture;
    assert.equal(await page.locator('html > div').count(), 0);
    assert.equal(await page.evaluate(() => window.activated), undefined);
    assert.equal(await page.evaluate(() => scrollY), 500);
    const preview = previews.shift() || await context.waitForEvent('page');
    await preview.waitForURL('chrome-extension://' + id + '/page-capture.html?*');
    await preview.waitForFunction(() => !document.querySelector('output').textContent.includes('Preparing'));
    assert.equal(await preview.locator('output').textContent(), dimensions + ' px', mode);
    await captureScreenshot(preview, { path: join(evidenceDir(), 'page-capture-' + mode + '.png') });
    assert.deepEqual(await preview.evaluate(() => window.shared), []);
    if (await preview.locator('#share').isVisible()) {
      await preview.locator('#share').click();
      await preview.getByText('Sharing canceled').waitFor();
      assert.deepEqual(await preview.evaluate(() => window.shared), [
        { keys: ['files'], files: 1, type: 'image/png', dimensions },
      ]);
    }
    assert.deepEqual(await preview.evaluate(() => window.copies), []);
    if (mode === 'visible') {
      await preview.evaluate(() => { window.denyCopy = true; });
      await preview.locator('#copy').click();
      await preview.getByText(/Couldn’t copy/).waitFor();
      assert.deepEqual(await preview.evaluate(() => window.copies), []);
      await preview.evaluate(() => { window.denyCopy = false; });
    }
    await preview.locator('#copy').click();
    await preview.getByText('Copied to clipboard').waitFor();
    const copies = await preview.evaluate(() => window.copies);
    assert.equal(copies.length, 1);
    const [copied] = copies;
    assert.deepEqual(copied.types, ['image/png']);
    assert.equal(copied.dimensions, dimensions);
    if (['region', 'element'].includes(mode)) assert.deepEqual(copied.pixel, [255, 0, 0, 255]);
    if (mode === 'visible') assert.deepEqual(copied.pixel, [0, 0, 255, 255]);
    if (mode === 'full' || mode === 'scaled') assert.deepEqual(copied.pixel, [255, 255, 255, 255]);
    // Chromium can close the preview before acknowledging the key event.
    // Still require its close event and a working source page.
    assert.equal(preview.isClosed(), false);
    const closed = preview.waitForEvent('close');
    await Promise.all([closed, preview.keyboard.down('Escape').catch(error => {
      if (!/Target page, context or browser has been closed/.test(error.message)) throw error;
    })]);
    assert.equal(await page.evaluate(() => document.readyState), 'complete');
    previews.length = 0;
  }
  await page.bringToFront();
  for (const [mode, cancel] of [
    ['region', () => page.keyboard.press('Escape')],
    ['element', () => page.keyboard.press('Escape')],
    ['region', () => page.mouse.click(100, 140)],
    ['element', () => page.evaluate(() => scrollBy(0, 50))],
  ]) {
    const capture = captureMode(mode);
    await page.locator('html > div').waitFor();
    await cancel();
    await capture;
    assert.equal(await page.locator('html > div').count(), 0);
    assert.equal(await page.evaluate(() => window.activated), undefined);
    assert.equal(previews.length, 0);
  }
});

test('only explicit actions share or download the reviewed PNG', { skip }, async t => {
  const site = await serve();
  t.after(site.close);
  const folder = await mkdtemp(join(tmpdir(), 'breezer-capture-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const browser = await launch({ downloadsPath: folder });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 540, height: 450 } });
  await page.setContent('<style>body { background: #ff0000 }</style>');
  const png = await page.screenshot();
  const unexpected = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === site.base && request.method() === 'GET' &&
        ['/page-capture.html', '/page-capture-preview.js', '/favicon.ico'].includes(url.pathname)) {
      return route.continue();
    }
    unexpected.push(request.url());
    return route.abort();
  });
  const downloads = [];
  page.on('download', download => downloads.push(download));
  await page.addInitScript(data => {
    window.chrome ??= {};
    window.chrome.runtime = { sendMessage: async () => ({ data }) };
    window.shares = [];
    navigator.clipboard.write = async () => { window.unexpectedCopy = true; };
    navigator.canShare = payload => {
      if (location.search === '?blocked') throw new Error('Blocked');
      window.checked = payload.files[0];
      return location.search !== '?unsupported';
    };
    navigator.share = location.search === '?absent' ? undefined : async payload => {
      const [file] = payload.files;
      window.shares.push({
        keys: Object.keys(payload), count: payload.files.length, checked: file === window.checked,
        name: file.name, type: file.type, active: navigator.userActivation.isActive,
        bytes: new Uint8Array(await file.arrayBuffer()).toBase64(),
      });
      if (window.failure) throw new DOMException('', window.failure);
    };
  }, png.toString('base64'));

  const share = page.locator('#share');
  const save = page.locator('#save');
  for (const capability of ['supported', 'blocked', 'absent', 'unsupported']) {
    await page.goto(site.base + '/page-capture.html?' + capability);
    await page.locator('#copy').waitFor({ timeout: 3000 });
    assert.ok(await save.isVisible());
    assert.equal(await page.evaluate(() => window.unexpectedCopy), undefined);
    assert.equal(await share.isVisible(), capability === 'supported');
    assert.deepEqual(await page.evaluate(() => window.shares), []);
    assert.equal(downloads.length, 0);
    if (capability !== 'supported') continue;

    for (const [failure, message] of [['AbortError', 'Sharing canceled'],
      ['NotAllowedError', 'Couldn’t share. Try Save PNG.'], [null, 'Shared screenshot']]) {
      await page.evaluate(value => { window.failure = value; }, failure);
      await share.click();
      await page.getByText(message).waitFor({ timeout: 3000 });
      assert.ok(await share.isEnabled());
      assert.equal(downloads.length, 0);
    }
    assert.deepEqual(await page.evaluate(() => window.shares), Array(3).fill({
      keys: ['files'], count: 1, checked: true, name: 'Breezer screenshot.png',
      type: 'image/png', active: true, bytes: png.toString('base64'),
    }));
  }

  const pending = page.waitForEvent('download', { timeout: 3000 });
  await save.click();
  const download = await pending;
  assert.equal(download.suggestedFilename(), 'Breezer screenshot.png');
  const path = join(folder, download.suggestedFilename());
  await download.saveAs(path);
  const saved = await readFile(path);
  assert.deepEqual(saved, png);
  const pixel = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: 'image/png' }));
    const context = new OffscreenCanvas(1, 1).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, saved.toString('base64'));
  assert.deepEqual(pixel, [255, 0, 0, 255]);
  assert.deepEqual(unexpected, []);
  assert.equal(downloads.length, 1);
  assert.deepEqual(await page.evaluate(() => window.shares), []);
});
