import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

test('edit, reorder, test and save rules, then route into the live sidebar', { skip, timeout: 30000 }, async () => {
  const page = await (await suite.browser()).newPage();
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  const base = await suite.base();
  await page.goto(base + '/link-routing.html');
  await page.waitForSelector('#otherwise option', { state: 'attached' });
  await page.selectOption('#otherwise', 'window');
  await page.click('#add');
  await page.fill('li input', 'example.org');
  await page.selectOption('.target', 'popup');
  await page.click('#add');
  await page.fill('li:last-child input', 'https://example.org/docs/');
  await page.selectOption('li:last-child .target', 'space:space-personal');
  await page.selectOption('li:last-child .source', 'Breezer');
  await page.fill('.test input', 'https://example.org/docs/start');
  const check = async expected => {
    await page.click('#tester button');
    assert.equal(await page.textContent('output'), expected);
  };
  await check('Rule 1 → Compact popup');
  await page.click('li:last-child [aria-label="Move up"]');
  await check('Rule 1 → Space · Personal');
  await captureScreenshot(page, { path: evidenceDir() + '/link-routing.png', fullPage: true });
  await page.selectOption('.test select', '');
  await check('Rule 2 → Compact popup');
  await page.click('#save');
  await page.getByText('Saved on this device').waitFor();
  await page.reload();
  await page.waitForSelector('li');
  assert.equal(await page.inputValue('.target'), 'space:space-personal');
  assert.equal(await page.inputValue('#otherwise'), 'window');
  await page.evaluate(async () => {
    const value = structuredClone(fx.local['workspace.v1']);
    value.spaces[1].name = 'Home';
    await chrome.storage.local.set({ 'workspace.v1': value });
  });
  await page.waitForFunction(() => document.querySelector('.target').selectedOptions[0].text === 'Space · Home');
  await page.setViewportSize({ width: 320, height: 750 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.click('li:last-child [aria-label="Remove rule"]');
  await page.fill('.test input', 'https://example.org/news');
  await check('Fallback → New window');
  await page.goto(base + '/workspace.html#/sidebar?w=7');
  await page.locator('#today [data-key="t:3"]').waitFor();
  await page.evaluate(async () => {
    const { registerLinkRouting } = await import('/link-routing.js');
    let click;
    registerLinkRouting({
      storage: chrome.storage, tabs: chrome.tabs,
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
      runtime: { onInstalled: { addListener() {} }, async sendMessage(message) { fx.fire('runtime.onMessage', message); } },
    });
    const tab = fx.tabs.find(tab => tab.active);
    await click({ menuItemId: 'breezer-route-link', linkUrl: 'https://example.org/docs/start', pageUrl: tab.url }, tab);
  });
  await page.waitForFunction(() => fx.local['workspace.members.v1'].tabs[9]?.s === 'space-personal');
  await page.locator('#today [data-key="t:9"]').waitFor();
  assert.deepEqual(errors, []);
});

test('simulate and open a rule in a named Chromium group, blocking duplicates and missing groups', { skip, timeout: 30000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-routing-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['link-routing.html', 'link-routing.js', 'link-routing-page.js', 'link-routing.css',
    'workspace-store.js', 'workspace-recovery.js', 'workspace-sync-model.js']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Routing fixture', version: '1.0', manifest_version: 3, permissions: ['tabs', 'storage', 'tabGroups'],
  }));
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'],
  });
  context.setDefaultTimeout(5000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const requests = [];
  await context.route(/^https?:/, route => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' });
  });
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto('chrome-extension://' + id + '/link-routing.html');
  const createGroup = () => page.evaluate(async () => {
    const tab = await chrome.tabs.create({ active: false, url: 'about:blank' });
    const groupId = await chrome.tabs.group({ tabIds: tab.id });
    await chrome.tabGroups.update(groupId, { title: 'Research' });
    return groupId;
  });
  const groupId = await createGroup();
  await page.waitForSelector('#otherwise option[value="group:Research"]', { state: 'attached' });
  await page.click('#add');
  await page.fill('li input', 'example.org');
  await page.selectOption('.target', 'group:Research');
  await page.selectOption('#otherwise', 'window');
  const url = 'https://example.org/paper';
  const simulate = async label => {
    await page.fill('.test input', url);
    await page.click('#tester button');
    await page.getByText('Rule 1 → ' + label, { exact: true }).waitFor();
    assert.equal(await page.locator('li.match').count(), 1);
    assert.deepEqual(requests, []);
  };
  await simulate('Tab group · Research');
  await captureScreenshot(page, { path: evidenceDir() + '/link-routing-group.png', fullPage: true });
  await page.click('#save');
  await page.getByText('Saved on this device').waitFor();
  await page.reload();
  await simulate('Tab group · Research');
  const route = () => page.evaluate(async linkUrl => {
    const { registerLinkRouting } = await import('./link-routing.js');
    let click;
    registerLinkRouting({
      tabs: chrome.tabs, windows: chrome.windows, tabGroups: chrome.tabGroups, storage: chrome.storage,
      runtime: { onInstalled: { addListener() {} } },
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    });
    const tab = await chrome.tabs.getCurrent();
    const pageUrl = 'https://source.example/';
    await click({ menuItemId: 'breezer-route-link', linkUrl, pageUrl }, { ...tab, url: pageUrl });
  }, url);
  const duplicate = await createGroup();
  await simulate('Duplicate group name · Research — link won’t open');
  assert.ok(await page.isDisabled('.target option[value="group:Research"]'));
  const count = context.pages().length;
  await route();
  assert.equal(context.pages().length, count);
  await page.evaluate(async ids => {
    for (const id of ids) await chrome.tabGroups.update(id, { title: 'Other' });
  }, [groupId, duplicate]);
  await simulate('Unavailable group · Research — link won’t open');
  await route();
  assert.equal(context.pages().length, count);
  await page.evaluate(id => chrome.tabGroups.update(id, { title: 'Research' }), duplicate);
  await simulate('Tab group · Research');
  await route();
  await page.waitForFunction(async url => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url === url, url);
  const [opened] = await page.evaluate(url => chrome.tabs.query({ url }), url);
  assert.equal(opened.groupId, duplicate);
  assert.deepEqual(requests, [url]);
  assert.deepEqual(errors, []);
});
