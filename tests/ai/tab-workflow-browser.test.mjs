import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, skip, collectErrors } from './browser-test-utils.mjs';

test('record one tab with consent, export and confirm each replay navigation', { skip, timeout: 30000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-workflow-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['tab-workflow.html', 'tab-workflow.js', 'tab-workflow-page.js', 'tab-workflow.css', 'link-routing.css']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Workflow fixture', version: '1.0', manifest_version: 3, permissions: ['tabs', 'storage'],
  }));
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'], viewport: { width: 360, height: 760 },
  });
  context.setDefaultTimeout(4000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const first = 'https://en.wikipedia.org/wiki/Wind';
  const second = 'https://web.dev/articles/breeze';
  const other = 'https://docs.python.org/3/tutorial/index.html';
  await context.route(/^https?:/, route => route.fulfill({ contentType: 'text/html', body: '<title>Private title</title>' }));
  const source = await context.newPage();
  const unrelated = await context.newPage();
  await source.goto(first);
  await unrelated.goto('https://web.dev/checkout');
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto('chrome-extension://' + id + '/tab-workflow.html');
  const choose = async () => {
    await page.waitForFunction(() => document.querySelector('#source').length === 2);
    await page.selectOption('#source', { index: 1 });
  };
  const addresses = () => page.locator('li').allTextContents();
  assert.equal(await page.isDisabled('#record'), true);
  await choose();
  await source.goto(second);
  await page.click('#record');
  await page.getByText(/Tab changed/).waitFor();
  assert.deepEqual(await addresses(), []);
  await page.click('#refresh');
  await choose();
  await page.click('#record');
  await page.waitForSelector('li');
  await unrelated.goto(other);
  await source.goto(first + '?token=private');
  await source.goto(first);
  await page.waitForSelector('li:nth-child(2)');
  await page.click('#stop');
  await source.goto(other);
  assert.deepEqual(await addresses(), [second, first]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const download = page.waitForEvent('download');
  await page.click('#export');
  assert.equal(await readFile(await (await download).path(), 'utf8'), 'Step,Address\r\n1,' + second + '\r\n2,' + first + '\r\n');
  async function begin() {
    const opened = context.waitForEvent('page');
    await page.click('#open');
    const replay = await opened;
    await replay.waitForURL(second);
    await page.bringToFront();
    await page.getByText('Confirm and open address 2').waitFor();
    return replay;
  }
  const interrupted = await begin();
  await interrupted.goto(other);
  await page.getByText(/Stopped because/).waitFor();
  assert.equal(interrupted.url(), other);
  const replay = await begin();
  await page.click('#open');
  await replay.waitForURL(first);
  await page.getByText('Replay finished.').waitFor();
  assert.equal(source.url(), other);
  await page.click('#clear');
  assert.deepEqual(await addresses(), []);
  await page.waitForFunction(() => document.querySelector('#source').length > 1);
  await page.selectOption('#source', { index: 1 });
  const selected = await page.evaluate(() => Number(document.querySelector('#source').value));
  await page.click('#record');
  await page.waitForSelector('li');
  await page.evaluate(id => chrome.tabs.remove(id), selected);
  await page.getByText(/Stopped because/).waitFor();
  await page.reload();
  await page.waitForSelector('#setup');
  assert.deepEqual(await addresses(), []);
  await page.waitForFunction(() => document.querySelector('#source').length > 1);
  await page.selectOption('#source', { index: 1 });
  await page.click('#record');
  await page.waitForSelector('li');
  await page.evaluate(() => chrome.storage.local.set({ breezerBrowserControlEnabled: false }));
  await page.getByText(/Browser control is off/).waitFor();
  assert.deepEqual(await addresses(), []);
  await page.reload();
  await page.getByText(/Browser control is off/).waitFor();
  assert.equal(await page.locator('#record').isVisible(), false);
  assert.deepEqual(errors, []);
});
