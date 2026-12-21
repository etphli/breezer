import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, serve } from './browser-test-utils.mjs';

test('compact window round trip retains the live document and typed text', { skip: !chromium, timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'breezer-compact-'));
  const { base, close } = await serve({ handle(_, res) {
    res.setHeader('content-type', 'text/html');
    res.end('<input value="initial">');
    return true;
  } });
  let context;
  t.after(async () => { await context?.close(); await close(); await rm(dir, { recursive: true, force: true }); });
  await copyFile(join(extensionRoot, 'link-actions.js'), join(dir, 'link-actions.js'));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    name: 'Breezer windows fixture', manifest_version: 3, version: '1.0', permissions: ['tabs', 'storage'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(dir, 'worker.js'), "import { toggleCompact } from './link-actions.js'; self.toggleCompact = toggleCompact;");
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  await cdp.send('Extensions.loadUnpacked', { path: dir });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(base + '/form');
  await page.fill('input', 'Keep this draft');
  const original = await worker.evaluate(async url => {
    const tab = (await chrome.tabs.query({})).find(t => t.url === url);
    await chrome.tabs.create({ windowId: tab.windowId, active: false, url: 'about:blank' });
    return tab;
  }, page.url());
  const toggle = () => worker.evaluate(async id => {
    await self.toggleCompact(chrome, await chrome.tabs.get(id));
    const tab = await chrome.tabs.get(id);
    return { ...tab, type: (await chrome.windows.get(tab.windowId)).type };
  }, original.id);

  assert.equal((await toggle()).type, 'popup');
  assert.equal(await page.inputValue('input'), 'Keep this draft');
  const returned = await toggle();
  assert.equal(returned.type, 'normal');
  assert.equal(returned.windowId, original.windowId);
  assert.equal(returned.index, original.index);
  assert.equal(returned.active, true);
  assert.equal(await page.inputValue('input'), 'Keep this draft');

  assert.equal((await toggle()).type, 'popup');
  await page.goto(base + '/next');
  await page.fill('input', 'New draft');
  assert.equal((await toggle()).windowId, original.windowId);
  assert.equal(await page.inputValue('input'), 'New draft');
  await page.goBack();
  assert.equal(page.url(), base + '/form');

  assert.equal((await toggle()).type, 'popup');
  await worker.evaluate(id => chrome.windows.remove(id), original.windowId);
  const fallback = await toggle();
  assert.equal(fallback.type, 'normal');
  assert.notEqual(fallback.windowId, original.windowId);
  assert.equal(fallback.url, page.url());
});
