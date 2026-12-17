import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerPageCapture } from '../../features/ai/extension/page-capture.js';
import { launch, serve, skip } from './browser-test-utils.mjs';

test('capture previews use Chromium PNGs and copy only on request', { skip }, async t => {
  const site = await serve({ handle(url, response) {
    if (url.pathname !== '/fixture') return false;
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><style>body{margin:0;height:2000px;background:linear-gradient(white 760px,blue 760px 840px,white 840px)}button{position:absolute;left:40px;top:600px;width:160px;height:80px;background:red}</style><button onclick="window.activated=true"></button>');
    return true;
  } });
  t.after(site.close);
  const browser = await launch({ args: ['--force-device-scale-factor=2'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });
  await page.goto(site.base + '/fixture');
  await page.evaluate(() => new Promise(resolve => { scrollTo(0, 500); requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  const tab = { id: 3, active: true, url: page.url(), windowId: 5 };
  let click, receive, session, preview;
  const api = {
    runtime: { id: 'fixture', getURL: path => site.base + '/' + path, onMessage: { addListener(fn) { receive = fn; } } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    tabs: { get: async () => tab },
    scripting: { async executeScript({ func, args }) {
      return [{ documentId: 'current', result: await page.evaluate(func, args[0]) }];
    } },
    debugger: {
      async attach() { session = await page.context().newCDPSession(page); },
      async detach() { await session.detach(); session = null; },
      sendCommand: (_, method, params) => session.send(method, params),
    },
    windows: { async create({ url }) {
      let payload;
      receive({ type: 'breezer-page-capture' }, { id: 'fixture', url }, result => { payload = result; });
      assert.ok(payload.data, payload.error);
      preview = await browser.newPage();
      await preview.addInitScript(result => {
        window.chrome ??= {};
        window.chrome.runtime = { sendMessage: async () => result };
        navigator.clipboard.write = async ([item]) => {
          const bitmap = await createImageBitmap(await item.getType('image/png'));
          const context = document.createElement('canvas').getContext('2d');
          context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
          window.copied = Array.from(context.getImageData(0, 0, 1, 1).data);
          bitmap.close();
        };
      }, payload);
      await preview.goto(url);
    } },
  };
  registerPageCapture(api);
  for (const [mode, dimensions] of [['region', '200 × 80'], ['element', '320 × 160'], ['visible', '1600 × 1200'], ['full', '1600 × 4000'], ['cancel']]) {
    await page.bringToFront();
    const capture = click({ menuItemId: 'breezer-page-capture-' + (mode === 'cancel' ? 'region' : mode) }, tab);
    if (['region', 'element', 'cancel'].includes(mode)) {
      await page.locator('html > div').waitFor({ timeout: 3000 });
      if (mode === 'cancel') await page.keyboard.press('Escape');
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
    if (mode === 'cancel') { assert.equal(preview, null); break; }
    assert.equal(session, null);
    assert.ok(preview, mode);
    await preview.locator('#copy').waitFor({ timeout: 3000 });
    assert.equal(await preview.locator('output').textContent(), dimensions + ' px', mode);
    assert.equal(await preview.evaluate(() => window.copied), undefined);
    await preview.locator('#copy').click();
    await preview.getByText('Copied to clipboard').waitFor({ timeout: 3000 });
    if (['region', 'element'].includes(mode)) assert.deepEqual(await preview.evaluate(() => window.copied), [255, 0, 0, 255]);
    if (mode === 'visible') assert.deepEqual(await preview.evaluate(() => window.copied), [0, 0, 255, 255]);
    await preview.close();
    preview = null;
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
