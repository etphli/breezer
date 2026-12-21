import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, executablePath, extensionRoot, browserSuite, captureScreenshot, collectErrors, evidenceDir, serve, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

async function installLinkRouting() {
  const { registerLinkRouting } = await import('/link-routing.js');
  let click;
  registerLinkRouting({
    storage: chrome.storage, tabs: chrome.tabs,
    // The sidebar fixture models one regular window.
    windows: { get: async id => ({ id, type: 'normal', incognito: false }) },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    runtime: { onInstalled: { addListener() {} }, async sendMessage(message) { fx.fire('runtime.onMessage', message); } },
  });
  fx.routeLink = async linkUrl => {
    const tab = fx.tabs.find(tab => tab.active);
    await click({ menuItemId: 'breezer-route-link', linkUrl, pageUrl: tab.url }, tab);
  };
}

test('recover both links routed before sidebar startup and ignore delayed duplicate messages', { skip }, async () => {
  const page = await (await suite.browser()).newPage();
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  const initial = seed();
  initial.local['linkRouting.v1'] = {
    rules: [{ pattern: 'travel.example.org', target: 'space:space-personal' }],
    fallback: 'space:space-work',
  };
  initial.session['workspace.open-space.7'] = { spaceId: 'space-work', tabId: 3 };
  initial.session['workspace.open-space.7.999'] = { spaceId: 'space-personal', tabId: 999 };
  initial.session['workspace.open-space.70.12'] = { spaceId: 'space-work', tabId: 12 };
  await page.addInitScript({ content: `
    (${installFixture})({ seed: ${JSON.stringify(initial)}, bridge: true });
    chrome.storage.session.getKeys = async () => Object.keys(fx.session).sort();
  ` });
  const base = await suite.base();
  await page.goto(base + '/link-routing.html');
  await page.evaluate(installLinkRouting);
  const signals = await page.evaluate(async () => {
    const signals = [];
    fx.fire = (event, message) => signals.push(message);
    await fx.routeLink('https://travel.example.org/');
    await fx.routeLink('https://research.example.org/');
    return signals;
  });
  assert.equal(signals.length, 2);
  await page.goto(base + '/workspace.html#/sidebar?w=7');
  await page.locator('#sidebar').waitFor();
  const assignments = () => page.evaluate(() => [9, 10].map(id => fx.local['workspace.members.v1'].tabs[id]?.s));
  assert.deepEqual(await assignments(), ['space-personal', 'space-work']);
  const activations = () => page.evaluate(() => fx.calls.filter(([name, , change]) =>
    name === 'tabs.update' && change.active).map(([, id]) => id));
  assert.deepEqual(await activations(), [3, 9, 10]);
  assert.deepEqual(await page.evaluate(() => Object.keys(fx.session).filter(key => key.startsWith('workspace.open-space.'))),
    ['workspace.open-space.70.12']);
  await page.evaluate(signals => {
    fx.sessionReads.length = 0;
    for (const message of signals.reverse()) fx.fire('runtime.onMessage', message);
  }, signals);
  await page.waitForFunction(() => fx.sessionReads.includes('workspace.open-space.7.10')
    && fx.sessionReads.includes('workspace.open-space.7.9'));
  assert.deepEqual(await activations(), [3, 9, 10]);
  await page.reload();
  await page.locator('#sidebar').waitFor();
  assert.deepEqual(await assignments(), ['space-personal', 'space-work']);
  assert.deepEqual(await activations(), []);
  assert.deepEqual(errors, []);
});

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
  await check('Rule 1 → Compact popup. Also matches rule 2, which is skipped.');
  await page.click('li:last-child [aria-label="Move up"]');
  await check('Rule 1 → Space · Personal. Also matches rule 2, which is skipped.');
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
  await page.evaluate(installLinkRouting);
  await page.evaluate(() => fx.routeLink('https://example.org/docs/start'));
  await page.waitForFunction(() => fx.local['workspace.members.v1'].tabs[9]?.s === 'space-personal');
  await page.locator('#today [data-key="t:9"]').waitFor();
  // A second request must move the new tab out of the now-active space.
  await page.waitForFunction(() => !fx.session['workspace.open-space.7.9']);
  await page.evaluate(async () => {
    await chrome.storage.local.set({ 'linkRouting.v1': { fallback: 'space:space-work' } });
    await fx.routeLink('https://research.example.org/notes');
  });
  await page.waitForFunction(() => fx.local['workspace.members.v1'].tabs[10]?.s === 'space-work'
    && !fx.session['workspace.open-space.7.10']);
  await page.locator('#today [data-key="t:10"]').waitFor();
  assert.equal(await page.locator('#today [data-key="t:9"]').count(), 0);
  await captureScreenshot(page, { path: evidenceDir() + '/link-routing-repeat-space.png', settle: 300 });
  // Both live notifications arrive after the second request is stored.
  await page.evaluate(async () => {
    await chrome.storage.local.set({ 'linkRouting.v1': {
      rules: [{ pattern: 'travel.example.org', target: 'space:space-personal' }],
      fallback: 'space:space-work',
    } });
    await fx.routeLink('https://travel.example.org/');
    await fx.routeLink('https://research.example.org/next');
  });
  await page.waitForFunction(() => fx.local['workspace.members.v1'].tabs[11]?.s === 'space-personal'
    && fx.local['workspace.members.v1'].tabs[12]?.s === 'space-work'
    && !fx.session['workspace.open-space.7.11'] && !fx.session['workspace.open-space.7.12']);
  await page.locator('#today [data-key="t:12"]').waitFor();
  // A queued request for a tab that has already closed must not focus a
  // different tab in the destination space.
  await page.evaluate(async () => {
    const request = { spaceId: 'space-personal', tabId: 999 };
    await chrome.storage.session.set({ 'workspace.open-space.7.999': request });
    fx.fire('runtime.onMessage', { type: 'breezer.workspace.open-space', windowId: 7, tabId: request.tabId });
  });
  await page.waitForFunction(() => !fx.session['workspace.open-space.7.999']);
  assert.equal(await page.evaluate(() => fx.tabs.find(tab => tab.active).id), 12);
  assert.deepEqual(errors, []);
});

test('simulate and open a rule in a named Chromium group, blocking duplicates and missing groups', { skip, timeout: 30000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-routing-'));
  let context;
  t.after(async () => { await context?.close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['link-routing.html', 'link-routing.js', 'link-routing-page.js', 'link-routing.css', 'compact-window.js',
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
  // The settings page is now a background tab, so animation-frame polling stalls.
  await page.waitForFunction(async url => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url === url, url, { polling: 100 });
  const [opened] = await page.evaluate(url => chrome.tabs.query({ url }), url);
  assert.equal(opened.groupId, duplicate);
  assert.deepEqual(requests, [url]);
  assert.deepEqual(errors, []);
});

test('tester agrees with real dispatch for catch-all and overlapping rules, and compact links promote mid-load', { skip, timeout: 45000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-routing-compact-'));
  let context, release;
  const slow = new Promise(resolve => { release = resolve; });
  // Popups from windows.create bypass context.route, so serve every page locally.
  const { base, close } = await serve({ async handle(url, response) {
    if (url.pathname === '/slow') await slow;
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${url.pathname}</title><input value="${url.pathname}">`);
    return true;
  } });
  const other = base.replace('127.0.0.1', 'localhost');
  t.after(async () => { release(); await context?.close(); await close(); await rm(folder, { recursive: true, force: true }); });
  for (const file of ['link-routing.html', 'link-routing.js', 'link-routing-page.js', 'link-routing.css', 'compact-window.js',
    'link-actions.js', 'workspace-store.js', 'workspace-recovery.js', 'workspace-sync-model.js']) {
    await copyFile(join(extensionRoot, file), join(folder, file));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    name: 'Routing fixture', version: '1.0', manifest_version: 3, permissions: ['tabs', 'storage', 'tabGroups'],
  }));
  context = await chromium.launchPersistentContext(join(folder, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'],
  });
  context.setDefaultTimeout(8000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto('chrome-extension://' + id + '/link-routing.html');
  await page.waitForSelector('#otherwise option', { state: 'attached' });
  const rules = [
    [base + '/docs/', 'popup'],
    ['*', 'window'],
    ['127.0.0.1', 'tab'],
  ];
  for (const [pattern, target] of rules) {
    await page.click('#add');
    await page.fill('li:last-child input', pattern);
    await page.selectOption('li:last-child .target', target);
  }
  await page.locator('li:nth-child(3) .note', { hasText: 'Never used: rule 2 always matches first.' }).waitFor();
  assert.equal(await page.locator('.note:not([hidden])').count(), 1);
  await captureScreenshot(page, { path: evidenceDir() + '/link-routing-catch-all.png', fullPage: true });
  await page.selectOption('li:nth-child(2) .source', 'Breezer');
  // A source-specific catch-all no longer hides a rule for any source.
  await page.waitForFunction(() => document.querySelector('li:nth-child(3) .note').hidden);
  await page.click('#save');
  await page.getByText('Saved on this device').waitFor();

  const simulate = async (url, source = 'Breezer') => {
    await page.fill('.test input', url);
    await page.selectOption('.test select', source);
    await page.click('#tester button');
    return page.textContent('output');
  };
  // Both paths call resolveRoute. Dispatch must open what the tester names.
  const dispatch = linkUrl => page.evaluate(async ({ linkUrl, source }) => {
    const { registerLinkRouting } = await import('./link-routing.js');
    let click;
    registerLinkRouting({
      tabs: chrome.tabs, windows: chrome.windows, tabGroups: chrome.tabGroups, storage: chrome.storage,
      runtime: { onInstalled: { addListener() {} } },
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    });
    const tab = await chrome.tabs.get(source);
    const before = new Set((await chrome.windows.getAll()).map(win => win.id));
    await click({ menuItemId: 'breezer-route-link', linkUrl, pageUrl: tab.url }, tab);
    for (let i = 0; i < 50; i++) {
      const opened = (await chrome.tabs.query({})).find(item => (item.pendingUrl || item.url) === linkUrl);
      if (opened) {
        const win = await chrome.windows.get(opened.windowId);
        return { tabId: opened.id, windowId: win.id, type: win.type, newWindow: !before.has(win.id), index: opened.index };
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  }, { linkUrl, source: sourceTab.id });

  const source = await context.newPage();
  await source.goto(other + '/source');
  const sourceTab = await page.evaluate(url => chrome.tabs.query({}).then(tabs => tabs.find(tab => tab.url === url)), other + '/source');

  assert.equal(await simulate(base + '/docs/a'), 'Rule 1 → Compact popup. Also matches rules 2, 3, which are skipped.');
  const popup = await dispatch(base + '/docs/a');
  assert.equal(popup.type, 'popup');
  assert.equal(await simulate(other + '/news'), 'Rule 2 → New window');
  assert.deepEqual(await dispatch(other + '/news').then(r => [r.type, r.newWindow]), ['normal', true]);
  assert.equal(await simulate(base + '/x'), 'Rule 2 → New window. Also matches rule 3, which is skipped.');
  assert.equal(await simulate(base + '/x', ''), 'Rule 3 → New tab');
  assert.equal(await simulate(other + '/x', ''), 'Fallback → New tab');

  // A link routed from inside the compact window lands in its origin window.
  const fromPopup = await page.evaluate(async ({ popupTab, linkUrl }) => {
    const { registerLinkRouting } = await import('./link-routing.js');
    await chrome.storage.local.set({ 'linkRouting.v1': { rules: [{ pattern: '*', target: 'tab' }], fallback: 'tab' } });
    let click;
    registerLinkRouting({
      tabs: chrome.tabs, windows: chrome.windows, storage: chrome.storage,
      runtime: { onInstalled: { addListener() {} } },
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    });
    const tab = await chrome.tabs.get(popupTab);
    await click({ menuItemId: 'breezer-route-link', linkUrl, pageUrl: tab.url }, tab);
    for (let i = 0; i < 50; i++) {
      const opened = (await chrome.tabs.query({})).find(item => (item.pendingUrl || item.url) === linkUrl);
      if (opened) return opened.windowId;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }, { popupTab: popup.tabId, linkUrl: other + '/child' });
  assert.equal(fromPopup, sourceTab.windowId);

  // Build history in the compact window, then promote while a load is pending.
  const compact = context.pages().find(p => p.url() === base + '/docs/a');
  await compact.fill('input', 'typed draft');
  await compact.goto(base + '/docs/b');
  const loading = compact.goto(base + '/slow').catch(() => {});
  await page.waitForFunction(async ({ tabId, url }) => (await chrome.tabs.get(tabId)).pendingUrl === url, { tabId: popup.tabId, url: base + '/slow' }, { polling: 100 });
  const promoted = await page.evaluate(async tabId => {
    const { promoteCompact } = await import('./compact-window.js');
    const result = await promoteCompact(chrome, await chrome.tabs.get(tabId));
    const tab = await chrome.tabs.get(tabId);
    return { result, windowId: tab.windowId, index: tab.index, pendingUrl: tab.pendingUrl };
  }, popup.tabId);
  assert.equal(promoted.windowId, sourceTab.windowId);
  assert.equal(promoted.index, sourceTab.index + 1);
  assert.equal(promoted.pendingUrl, base + '/slow');
  release();
  await loading;
  await compact.waitForURL(base + '/slow');
  await compact.goBack();
  assert.equal(compact.url(), base + '/docs/b');
  await compact.goBack();
  assert.equal(compact.url(), base + '/docs/a');
  assert.equal(await compact.inputValue('input'), 'typed draft');
  assert.equal(await page.evaluate(id => chrome.windows.get(id).then(() => true, () => false), popup.windowId), false);
  assert.deepEqual((await page.evaluate(() => chrome.storage.session.get('compactTabOrigins'))).compactTabOrigins, []);

  // The existing compact toggle reads the same return record once loading ends.
  await page.evaluate(async id => {
    await chrome.storage.local.set({ 'linkRouting.v1': { rules: [{ pattern: '*', target: 'popup' }] } });
    await chrome.tabs.update(id, { active: true });
  }, sourceTab.id);
  const second = await dispatch(base + '/docs/c');
  assert.equal(second.type, 'popup');
  await page.waitForFunction(async tabId => (await chrome.tabs.get(tabId)).status === 'complete', second.tabId, { polling: 100 });
  // The direct compact menu inherits the routed parent's original home.
  const child = await page.evaluate(async ({ parentId, linkUrl }) => {
    const { registerLinkActions, toggleCompact } = await import('./link-actions.js');
    let click;
    registerLinkActions({
      tabs: chrome.tabs, windows: chrome.windows, storage: chrome.storage,
      runtime: { onInstalled: { addListener() {} } },
      commands: { onCommand: { addListener() {} } },
      contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    });
    const parent = await chrome.tabs.get(parentId);
    const popup = await click({ menuItemId: 'breezer-compact-link', linkUrl, pageUrl: parent.url }, parent);
    const tab = await chrome.tabs.get(popup.tabs[0].id);
    return toggleCompact(chrome, tab);
  }, { parentId: second.tabId, linkUrl: base + '/docs/child' });
  assert.deepEqual(child, { windowId: sourceTab.windowId, index: sourceTab.index + 1 });
  const toggled = await page.evaluate(async tabId => {
    const { toggleCompact } = await import('./link-actions.js');
    await toggleCompact(chrome, await chrome.tabs.get(tabId));
    return chrome.tabs.get(tabId);
  }, second.tabId);
  const sourceNow = await page.evaluate(id => chrome.tabs.get(id), sourceTab.id);
  assert.equal(toggled.windowId, sourceTab.windowId);
  assert.equal(toggled.index, sourceNow.index + 1);
  assert.deepEqual(errors, []);
});
