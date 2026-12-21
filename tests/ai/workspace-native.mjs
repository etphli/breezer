// Compiled-app integration test for Breezer's native workspace sidebar.
//
//   node tests/ai/workspace-native.mjs /absolute/path/Breezer.app
//
// Launches the real Breezer binary headful with an isolated temporary profile and
// component extensions enabled. It drives the shipped workspace UI hosted in the
// native sidebar view (not a tab), the full-page settings tab, and the bounded
// chrome.breezerPrivate API. No AI requests are made. Evidence is written to
// $BREEZER_AI_EVIDENCE or build/arc-redesign/workspace-native-evidence/<stamp>.
//
// Exit codes: 0 all checks passed, 1 a check failed, 2 the build lacks the
// native workspace (precondition), so nothing about the feature was verified.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from './node_modules/playwright/index.mjs';

const args = process.argv.slice(2);
const app = args.shift();
assert.equal(args.length, 0, 'Pass only the absolute Breezer.app path.');
assert.ok(app?.startsWith('/') && app.endsWith('/Breezer.app'), 'Pass the absolute path of the compiled Breezer.app.');
assert.equal(
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', `${app}/Contents/Info.plist`], { encoding: 'utf8' }).trim(),
  'io.github.etphli.breezer',
);

const extensionId = 'namgcidocfgliiedlkdafcmifpdfiakj';
const origin = `chrome-extension://${extensionId}`;
const hostPrefix = `${origin}/workspace.html#/sidebar?w=`;
const settingsUrl = `${origin}/workspace.html#/settings`;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const evidence = process.env.BREEZER_AI_EVIDENCE
  || join(repo, 'build/arc-redesign/workspace-native-evidence', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'breezer-workspace-native-profile-'));
// Default run checks saved choices from v1. Set BREEZER_TEST_FRESH_PROFILE=1
// to run the same checks against fresh defaults. Neither mode uses a real profile.
const freshProfile = process.env.BREEZER_TEST_FRESH_PROFILE === '1';
const oldPreferences = freshProfile ? {} : {
  breezer: { workspace: { initialized: true } },
  helium: { browser: {
    layout: 2, vertical_right_aligned: false,
    centered_location_bar: false, minimal_location_bar: false,
    show_progress_bar: false, zen_mode: false,
    zen_mode_sidebar_pinned: true, zen_mode_top_chrome_pinned: false,
  } },
  bookmark_bar: { show_on_all_tabs: false },
  vertical_tabs: { uncollapsed_width: 300 },
};
await mkdir(join(profile, 'Default'), { recursive: true });
await writeFile(join(profile, 'Default/Preferences'), JSON.stringify(oldPreferences));

function createPdfFixture() {
  const page = '0.86 0.11 0.7 rg\n48 580 480 150 re f\n0 0 0 rg\nBT /F1 22 Tf 48 530 Td (Breezer PDF fixture) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(page)} >>\nstream\n${page}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
const pdfFixture = createPdfFixture();
const pdfPath = join(profile, 'local fixture.pdf');
await writeFile(pdfPath, pdfFixture);

const titles = { alpha: 'Workspace fixture Alpha', beta: 'Workspace fixture Beta', gamma: 'Workspace fixture Gamma' };
const server = createServer((request, response) => {
  const name = request.url.slice(1).split('?')[0];
  if (name === 'pdf-document') {
    response.setHeader('content-type', 'application/pdf');
    response.end(pdfFixture);
    return;
  }
  response.setHeader('content-type', 'text/html');
  response.end(`<title>${titles[name] || 'Workspace fixture'}</title><main>Isolated Breezer workspace fixture: ${name}</main>`);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const fixture = name => `http://127.0.0.1:${server.address().port}/${name}`;

const report = { app, profile, evidence, status: 'running', checks: {}, observations: {}, screenshots: [] };
const pass = (name, detail) => { report.checks[name] = { status: 'passed', detail }; console.log(`ok   ${name}${detail ? ` — ${detail}` : ''}`); };
const observe = (name, value) => { report.observations[name] = value; };
class Precondition extends Error {}

const sleep = ms => new Promise(done => setTimeout(done, ms));
async function waitFor(label, probe, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await probe();
      if (last) return last;
    } catch (error) { last = error; }
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${label}. Last: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
    await sleep(100);
  }
}

// Watchdog: never leave a headful browser behind if something wedges.
const watchdog = setTimeout(() => { console.error('Global deadline (8 min) exceeded.'); process.exitCode = 1; void cleanup().finally(() => process.exit(1)); }, 8 * 60 * 1000);
watchdog.unref();

let context;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  await Promise.race([context?.close().catch(() => {}), sleep(15000)]);
  spawnSync('/usr/bin/pkill', ['-f', profile]);
  await new Promise(done => server.close(done));
  await rm(profile, { recursive: true, force: true });
}

// Callback-style private call injected into extension contexts; mirrors workspace.js callBridge.
const privateCall = (name, ...callArgs) => `new Promise((resolve, reject) => {
  const fn = chrome.breezerPrivate?.[${JSON.stringify(name)}];
  if (typeof fn !== 'function') { reject(new Error('chrome.breezerPrivate.${name} is unavailable')); return; }
  fn(...${JSON.stringify(callArgs)}, value => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(value));
})`;
const settle = expression => `(${expression}).then(value => ({ ok: true, value }), error => ({ ok: false, error: String(error?.message || error) }))`;

try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: `${app}/Contents/MacOS/Breezer`,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check'],
    // No viewport emulation: geometry checks compare real native view sizes.
    viewport: null,
  });

  const worker = context.serviceWorkers().find(item => item.url() === `${origin}/background.js`)
    || await context.waitForEvent('serviceworker', { predicate: item => item.url() === `${origin}/background.js`, timeout: 30000 });
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().name), 'Breezer AI');
  const workerCall = async (name, ...callArgs) => worker.evaluate(settle(privateCall(name, ...callArgs)));

  // Hidden native views have no compositor frame to capture. Record the fresh
  // visibility default, then pin this disposable profile for the UI checks.
  const freshDefaults = freshProfile ? await workerCall('getAppearance') : null;
  if (freshProfile) {
    assert.equal(freshDefaults.ok, true);
    assert.equal(freshDefaults.value.alwaysShowSidebar, false);
    const pinned = await workerCall('setAppearance', { alwaysShowSidebar: true });
    assert.equal(pinned.ok, true);
  }

  const browserCdp = await context.browser().newBrowserCDPSession();
  await browserCdp.send('Target.setDiscoverTargets', { discover: true });
  const pending = new Map();
  const sessions = new Map();
  let nextMessageId = 1;
  browserCdp.on('Target.receivedMessageFromTarget', event => {
    const message = JSON.parse(event.message);
    const done = pending.get(`${event.sessionId}:${message.id}`);
    if (!done) return;
    pending.delete(`${event.sessionId}:${message.id}`);
    done(message);
  });
  browserCdp.on('Target.targetDestroyed', ({ targetId }) => sessions.delete(targetId));
  browserCdp.on('Target.detachedFromTarget', ({ targetId }) => targetId && sessions.delete(targetId));

  async function attach(targetId) {
    if (sessions.has(targetId)) return sessions.get(targetId);
    const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: false });
    const session = {
      targetId,
      async send(method, params = {}) {
        const id = nextMessageId++;
        const key = `${sessionId}:${id}`;
        const response = new Promise((done, reject) => {
          const timer = setTimeout(() => { pending.delete(key); reject(new Error(`Timed out waiting for ${method}.`)); }, 15000);
          pending.set(key, value => { clearTimeout(timer); done(value); });
        });
        await browserCdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) });
        const result = await response;
        if (result.error) throw new Error(result.error.message);
        return result.result;
      },
      async evaluate(expression, { userGesture = false } = {}) {
        const response = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
        return response.result?.value;
      },
      // Real renderer input: produces trusted events and a transient user activation.
      async click(finder, { button = 'left', hover = false, holdMs = 0 } = {}) {
        let previousBox;
        const box = await waitFor(`stable renderer click target: ${finder}`, async () => {
          const current = await this.evaluate(`(() => {
            const node = ${finder};
            if (!node) return null;
            node.scrollIntoView({ block: 'nearest' });
            const r = node.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height };
          })()`);
          const stable = current?.width > 0 && current.height > 0 && JSON.stringify(current) === JSON.stringify(previousBox);
          previousBox = current;
          return stable && current;
        });
        assert.ok(box && box.width > 0 && box.height > 0, `Element not visible in ${targetId}: ${finder}`);
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        if (hover) return box;
        const buttons = { left: 1, right: 2, middle: 4 }[button];
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button, buttons, clickCount: 1 });
        if (holdMs) await sleep(holdMs);
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button, buttons: 0, clickCount: 1 });
        return box;
      },
      async screenshot(name) {
        const shot = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const path = join(evidence, name);
        await writeFile(path, Buffer.from(shot.data, 'base64'));
        report.screenshots.push(path);
        return path;
      },
    };
    sessions.set(targetId, session);
    return session;
  }

  const targets = async () => (await browserCdp.send('Target.getTargets')).targetInfos;
  const hostTargets = async () => (await targets())
    .filter(target => target.url.startsWith(hostPrefix))
    .map(target => ({ ...target, windowId: Number(/[?&]w=(\d+)/.exec(target.url)?.[1]) }));
  const normalWindows = () => worker.evaluate(async () => (await chrome.windows.getAll({ windowTypes: ['normal'] })).map(item => item.id).sort((a, b) => a - b));
  const windowTabs = windowId => worker.evaluate(id => chrome.tabs.query({ windowId: id }), windowId);

  // Exactly one hosted document per normal window, each scoped to its own window ID.
  async function hostsByWindow(label) {
    return waitFor(`one workspace host per window (${label})`, async () => {
      const [hosts, windows] = await Promise.all([hostTargets(), normalWindows()]);
      const ids = hosts.map(host => host.windowId).sort((a, b) => a - b);
      if (JSON.stringify(ids) !== JSON.stringify(windows)) return false;
      return new Map(hosts.map(host => [host.windowId, host]));
    }, 20000);
  }

  const snapshotExpression = `(() => {
    const live = node => !node.classList.contains('leaving');
    const text = node => node.querySelector('.title')?.textContent || '';
    return {
      hash: location.hash,
      sidebarVisible: !document.getElementById('sidebar').hidden,
      today: [...document.querySelectorAll('#today > [data-key^="t:"]')].filter(live).map(node => ({ id: Number(node.dataset.key.slice(2)), title: text(node), active: node.classList.contains('active') })),
      pinned: [...document.querySelectorAll('#pinned [data-kind="entry"]')].filter(live).map(node => ({ key: node.dataset.key, title: text(node), asleep: node.classList.contains('asleep'), active: node.classList.contains('active') })),
      tone: document.documentElement.dataset.tone,
      customSeed: document.documentElement.style.getPropertyValue('--custom-seed'),
      scheme: document.documentElement.dataset.scheme,
      width: innerWidth,
      height: innerHeight,
    };
  })()`;

  // The sidebar's live rows must be exactly this window's Chromium tabs.
  async function assertScoped(host, windowId, label) {
    let detail;
    try { await waitFor(`${label}: sidebar rows match window ${windowId} tabs`, async () => {
      const [view, tabs] = await Promise.all([host.evaluate(snapshotExpression), windowTabs(windowId)]);
      const expected = tabs.filter(tab => !tab.pinned).map(tab => tab.id).sort((a, b) => a - b);
      const shown = view.today.map(row => row.id).sort((a, b) => a - b);
      const livePinned = view.pinned.filter(row => !row.asleep).length;
      detail = { windowId, expected, shown, livePinned, chromiumPinned: tabs.filter(tab => tab.pinned).length };
      const activeRow = view.today.find(row => row.active)?.id ?? null;
      const activeTab = tabs.find(tab => tab.active && !tab.pinned)?.id ?? null;
      detail = { ...detail, activeRow, activeTab };
      return JSON.stringify(expected) === JSON.stringify(shown) && livePinned === detail.chromiumPinned && activeRow === activeTab;
    }); } catch (error) {
      observe('scopeFailure', { label, ...detail, view: await host.evaluate(snapshotExpression).catch(() => null) });
      await host.screenshot('scope-failure.png').catch(() => {});
      throw error;
    }
    return detail;
  }

  // ---------------------------------------------------------------- precondition
  const surface = await worker.evaluate(() => ({
    breezerPrivate: typeof chrome.breezerPrivate === 'object' && chrome.breezerPrivate
      ? Object.keys(chrome.breezerPrivate).filter(key => typeof chrome.breezerPrivate[key] === 'function').sort()
      : null,
  }));
  observe('privateApiSurface', surface.breezerPrivate);
  if (!surface.breezerPrivate) {
    observe('targetsAtPrecondition', (await targets()).map(({ type, url }) => ({ type, url })));
    throw new Precondition('chrome.breezerPrivate is absent in the Breezer AI service worker; this binary predates the native workspace.');
  }
  assert.deepEqual(surface.breezerPrivate, [
    'authorizeCurrentPage', 'captureCurrentPdfContext', 'clearRecentlyClosed', 'controlTabMedia', 'createSplitView',
    'editSplitView', 'exchangeWorkspaceSync',
    'getAppearance', 'getBrowserStats', 'getRecentlyClosedIds', 'getResearchTabs', 'getSearchEngines', 'getTabContainer', 'getTabCpu',
    'getTabMedia', 'getTabMediaArtwork', 'isCurrentPdf', 'nextOmniboxResult', 'openNetworkPanel', 'openOmnibox', 'openTabContainer',
    'queryOmnibox', 'readResearchTab', 'readWorkspaceSync', 'seekTabMedia',
    'setAppearance', 'setPeekSources', 'setSearchEngine', 'setSidebarCollapsed',
    'showExtensionsMenu', 'showFloatingBar', 'showProfileChooser', 'switchProfile', 'toggleSplitView',
  ]);
  pass('privateApiSurface', 'the IDL methods are exposed to the component extension');

  const firstHosts = await waitFor('the native workspace host', async () => (await hostTargets()).length > 0 && hostTargets(), 20000)
    .catch(async error => {
      observe('targetsAtPrecondition', (await targets()).map(({ type, url }) => ({ type, url })));
      const layout = await workerCall('getAppearance');
      observe('appearanceAtPrecondition', layout);
      throw new Precondition(`No ${hostPrefix}<id> target appeared (${error.message}).`);
    });
  observe('hostTargetType', firstHosts[0].type);

  // ---------------------------------------------------------------- window A setup
  const [windowA] = await normalWindows();
  await worker.evaluate(id => chrome.windows.update(id, { left: 40, top: 40, width: 1400, height: 900, focused: true }), windowA);
  const [initialTab] = await windowTabs(windowA);
  await worker.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: initialTab.id, url: fixture('alpha') });
  const alphaA = initialTab.id;
  await waitFor('alpha loaded in window A', async () => (await worker.evaluate(id => chrome.tabs.get(id), alphaA)).title === titles.alpha);
  // Captured before window B opens the same URL.
  const webPage = await waitFor('window A page in Playwright', () => context.pages().find(page => page.url() === fixture('alpha')));

  // ---------------------------------------------------------------- hosting
  let hosts = await hostsByWindow('single window');
  let hostA = await attach(hosts.get(windowA).targetId);
  const hostHash = await hostA.evaluate('location.href');
  assert.equal(hostHash, `${hostPrefix}${windowA}`);
  const allTabs = await worker.evaluate(() => chrome.tabs.query({}));
  assert.ok(!allTabs.some(tab => (tab.url || tab.pendingUrl || '').startsWith(`${origin}/workspace.html#/sidebar`)), 'The sidebar document must not be an ordinary tab.');
  const contexts = await worker.evaluate(() => chrome.runtime.getContexts({}));
  const hostContexts = contexts.filter(item => item.documentUrl?.startsWith(hostPrefix));
  observe('hostRuntimeContexts', hostContexts);
  assert.equal(hostContexts.length, 1, 'Expected one runtime context for the window A host.');
  assert.equal(hostContexts[0].tabId, -1, 'The workspace host must not belong to a tab.');
  if (hostContexts[0].windowId !== -1) assert.equal(hostContexts[0].windowId, windowA);
  pass('nativeHosting', `workspace.html#/sidebar?w=${windowA} runs as a ${firstHosts[0].type} target/${hostContexts[0].contextType} context with tabId -1, not a tab`);
  await assertScoped(hostA, windowA, 'window A initial');
  await hostA.screenshot('host-window-a-initial.png');

  // ---------------------------------------------------------------- second window, same URL
  const windowB = await worker.evaluate(url => chrome.windows.create({ url, left: 520, top: 80, width: 1200, height: 820 }).then(item => item.id), fixture('alpha'));
  hosts = await hostsByWindow('two windows');
  const hostB = await attach(hosts.get(windowB).targetId);
  assert.equal(await hostB.evaluate('location.href'), `${hostPrefix}${windowB}`);
  const [alphaB] = (await windowTabs(windowB)).map(tab => tab.id);
  await waitFor('alpha loaded in window B', async () => (await worker.evaluate(id => chrome.tabs.get(id), alphaB)).title === titles.alpha);
  const scopedA = await assertScoped(hostA, windowA, 'window A with B open');
  const scopedB = await assertScoped(hostB, windowB, 'window B');
  assert.ok(!scopedA.shown.includes(alphaB) && !scopedB.shown.includes(alphaA), 'Same-URL tabs leaked across windows.');
  pass('uniqueHostPerWindow', `windows ${windowA} and ${windowB} each have exactly one host; same URL ${fixture('alpha')} shows only the owning window's tab (${alphaA} vs ${alphaB})`);
  await hostB.screenshot('host-window-b.png');

  // Exercise the native strip with disposable tabs. A stale saved-pair
  // request must never turn an unrelated active tab into a pane.
  const peer = await worker.evaluate(options => chrome.tabs.create(options),
    { windowId: windowB, url: fixture('alpha'), active: false });
  const splitCommand = (method, ...args) =>
    hostB.evaluate(settle(privateCall(method, ...args)), { userGesture: true });
  try {
    assert.equal((await workerCall('createSplitView', alphaB, peer.id)).ok, false);
    assert.equal((await splitCommand('createSplitView', alphaB, alphaA)).ok, false);
    assert.equal((await splitCommand('createSplitView', peer.id, alphaB)).ok, false);
    assert.equal((await splitCommand('createSplitView', alphaB, alphaB)).ok, false);
    const created = await splitCommand('createSplitView', alphaB, peer.id);
    assert.ok(created.ok, created.error);
    const panes = await waitFor('new tabs share a split', async () => {
      const tabs = await windowTabs(windowB);
      return tabs.length === 2 && tabs[0].splitViewId >= 0 &&
        tabs[0].splitViewId === tabs[1].splitViewId && tabs;
    });
    const markerCount = () => hostB.evaluate('document.querySelectorAll("#today > .row[data-pane]:not(.leaving)").length');
    await waitFor('both split markers in window B', async () => (await markerCount()) === 2);
    await hostB.screenshot('host-window-b-split.png');
    assert.equal((await splitCommand('createSplitView', alphaB, peer.id)).ok, false);
    assert.equal((await splitCommand('editSplitView', alphaB, alphaA, 'exit')).ok, false);
    assert.equal((await splitCommand('editSplitView', alphaB, -1, 'exit')).ok, false);
    assert.equal((await splitCommand('editSplitView', alphaB, peer.id, 'unknown')).ok, false);
    for (const action of ['stack', 'equalize', 'sideBySide', 'swap']) {
      const result = await splitCommand('editSplitView', alphaB, peer.id, action);
      assert.ok(result.ok, result.error);
    }
    assert.deepEqual((await windowTabs(windowB)).map(tab => tab.id), panes.map(tab => tab.id).reverse());
    assert.ok((await splitCommand('editSplitView', alphaB, peer.id, 'exit')).ok);
    assert.ok((await windowTabs(windowB)).every(tab => !(tab.splitViewId >= 0)));
    assert.equal((await splitCommand('editSplitView', alphaB, peer.id, 'swap')).ok, false);
    await waitFor('split markers cleared', async () => (await markerCount()) === 0);
    pass('splitControls', 'Validated pair identity, swap, layout commands and exit within the owning window');
  } finally {
    await worker.evaluate(id => chrome.tabs.remove(id), peer.id);
    await assertScoped(hostB, windowB, 'after split cleanup');
  }

  await webPage.bringToFront();
  const beforeAddressMode = (await workerCall('getAppearance')).value;
  const patchAppearance = async patch => {
    const result = await workerCall('setAppearance', patch);
    assert.ok(result.ok, result.error);
  };
  await patchAppearance({ frameless: false, alwaysShowTopBar: true });
  const withToolbar = await webPage.evaluate(() => innerHeight);
  await patchAppearance({ sidebarAddressSearch: true });
  await worker.evaluate(() => chrome.storage.local.set({ breezerExperiments: { sidebarSearch: true } }));
  await waitFor('toolbar hidden by sidebar address mode', async () =>
    (await webPage.evaluate(() => innerHeight)) > withToolbar + 15);
  const address = "document.getElementById('sidebar-address')";
  await waitFor('full URL in the editable sidebar address', async () =>
    (await hostA.evaluate(`${address}.value`)) === fixture('alpha'));
  await hostA.click(address);
  assert.equal(await hostA.evaluate(`document.activeElement === ${address}`), true);
  await hostA.evaluate(`${address}.select()`);
  const editedURL = fixture('alpha') + '?from=sidebar';
  await hostA.send('Input.insertText', { text: editedURL });
  await hostA.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await hostA.send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
  await hostA.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await webPage.waitForURL(editedURL);
  assert.equal((await windowTabs(windowB)).find(tab => tab.active).url, fixture('alpha'));
  await worker.evaluate(() => chrome.storage.local.remove('breezerExperiments'));
  await patchAppearance({ sidebarAddressSearch: false });
  await waitFor('toolbar restored', async () => (await webPage.evaluate(() => innerHeight)) === withToolbar);
  await patchAppearance({
    frameless: beforeAddressMode.frameless, alwaysShowTopBar: beforeAddressMode.alwaysShowTopBar,
  });
  await webPage.goBack();
  await webPage.waitForURL(fixture('alpha'));
  pass('nativeSidebarAddress', 'the sidebar edits the real active tab, hides and restores the toolbar, and leaves the other window alone');

  // A real popup is a separate target that must never appear in chrome.tabs.
  assert.equal(beforeAddressMode.floatingBar, false);
  const popupUrl = `${origin}/floating-bar.html?w=${windowA}`;
  const popupTarget = async () => (await targets()).find(item => item.url === popupUrl);
  async function openBar() {
    const target = await waitFor('floating bar target', popupTarget);
    const bar = await attach(target.targetId);
    await waitFor('focused floating bar', () => bar.evaluate("document.hasFocus() && document.activeElement.id === 'address'"));
    return bar;
  }
  async function cancelBar(bar) {
    await bar.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor('floating bar dismissed', async () => !await popupTarget());
  }
  await patchAppearance({ floatingBar: true });
  const originalIds = (await windowTabs(windowA)).map(tab => tab.id);
  await hostA.click("document.getElementById('new-tab')");
  const cancelled = await openBar();
  await cancelled.send('Input.insertText', { text: 'uncommitted draft' });
  assert.deepEqual((await windowTabs(windowA)).map(tab => tab.id), originalIds);
  await cancelBar(cancelled);
  assert.deepEqual((await windowTabs(windowA)).map(tab => tab.id), originalIds);
  await waitFor('focus returns to the browser', async () =>
    await hostA.evaluate('document.hasFocus()') || await webPage.evaluate(() => document.hasFocus()));
  await hostA.click("document.getElementById('new-tab')");
  const committed = await openBar();
  await committed.send('Input.insertText', { text: fixture('gamma') });
  await committed.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const destination = await waitFor('new tab at the committed address', async () =>
    (await windowTabs(windowA)).find(tab => tab.active && tab.url === fixture('gamma')));
  assert.equal((await windowTabs(windowA)).length, originalIds.length + 1);
  assert.equal((await worker.evaluate(id => chrome.tabs.get(id), alphaA)).url, fixture('alpha'));
  await worker.evaluate(id => chrome.tabs.remove(id), destination.id);
  await patchAppearance({ floatingBar: false });
  pass('floatingBar', 'Escape restores focus without creating a tab and Enter opens one destination');

  // ---------------------------------------------------------------- create / switch / pin / close via shipped UI
  const countB = (await windowTabs(windowB)).length;
  const beforeA = new Set((await windowTabs(windowA)).map(tab => tab.id));
  await hostA.click(`document.getElementById('new-tab')`);
  const betaA = await waitFor('UI-created tab in window A', async () => (await windowTabs(windowA)).find(tab => !beforeA.has(tab.id))?.id);
  assert.equal((await windowTabs(windowB)).length, countB, 'New tab in A changed window B.');
  await worker.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: betaA, url: fixture('beta') });
  await waitFor('beta loaded', async () => (await worker.evaluate(id => chrome.tabs.get(id), betaA)).title === titles.beta);
  await assertScoped(hostA, windowA, 'after create');
  await assertScoped(hostB, windowB, 'B after A create');
  pass('createTabViaUi', `New tab button in window A's host created tab ${betaA} in window ${windowA} only`);

  await hostA.click(`document.querySelector('#today [data-key="t:${alphaA}"]')`);
  await waitFor('alpha activated via sidebar row', async () => (await worker.evaluate(id => chrome.tabs.get(id), alphaA)).active);
  await assertScoped(hostA, windowA, 'after switch');
  assert.ok((await worker.evaluate(id => chrome.tabs.get(id), alphaB)).active, 'Switching in A changed B.');
  pass('switchTabViaUi', `clicking the row activated tab ${alphaA}; window B's active tab unchanged`);

  // Real component document and Chromium tabs, with trusted renderer input.
  // This does not exercise macOS's physical-pointer hit-testing path.
  const tabBox = id => hostA.evaluate(`(() => {
    const r = document.querySelector('#today [data-key="t:${id}"]').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  assert.equal(await hostA.evaluate(`document.querySelector('#favorites').hidden`), true);
  await hostA.evaluate(`(() => {
    globalThis.__breezerDragTrace = [];
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      document.addEventListener(type, event => {
        const line = document.getElementById('drag-line');
        __breezerDragTrace.push({ type, x: event.clientX, y: event.clientY,
          buttons: event.buttons, trusted: event.isTrusted,
          dragging: document.getElementById('sidebar').classList.contains('dragging'),
          lineHidden: line.hidden, lineTop: line.style.top });
      }, { passive: true });
    }
  })()`);
  const dragSource = await tabBox(betaA);
  const dragTarget = await tabBox(alphaA);
  const dragX = dragSource.x + dragSource.width / 2;
  const dragY = dragSource.y + dragSource.height / 2;
  await hostA.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX, y: dragY });
  await hostA.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragX, y: dragY, button: 'left', buttons: 1, clickCount: 1 });
  await hostA.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX, y: dragY - 6, buttons: 1 });
  await waitFor('drag started in native host', () => hostA.evaluate(`document.querySelector('#sidebar').classList.contains('dragging')`));
  assert.deepEqual(await tabBox(alphaA), dragTarget, 'Empty Favorites must not move native hosted rows during a drag');
  const dropX = dragTarget.x + dragTarget.width / 2;
  const dropY = dragTarget.y + 3;
  for (let step = 1; step <= 12; step++) {
    await hostA.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX + (dropX - dragX) * step / 12, y: dragY - 6 + (dropY - dragY + 6) * step / 12, buttons: 1 });
  }
  await hostA.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dropX, y: dropY, button: 'left', buttons: 0, clickCount: 1 });
  try { await waitFor('Chromium tab reordered by drag', async () => {
    const tabs = await windowTabs(windowA);
    return tabs.find(tab => tab.id === betaA).index < tabs.find(tab => tab.id === alphaA).index;
  }); } catch (error) {
    observe('dragFailure', {
      source: dragSource, target: dragTarget, drop: { x: dropX, y: dropY },
      events: await hostA.evaluate('globalThis.__breezerDragTrace').catch(() => null),
      tabs: (await windowTabs(windowA).catch(() => [])).map(({ id, index, active, pinned }) => ({ id, index, active, pinned })),
    });
    await hostA.screenshot('drag-failure.png').catch(() => {});
    throw error;
  }
  assert.equal((await worker.evaluate(id => chrome.tabs.get(id), betaA)).pinned, false);
  await assertScoped(hostA, windowA, 'after drag reorder');
  pass('dragReorderViaRenderer', 'held pointer drag kept row geometry stable and reordered the actual Chromium tab without pinning it; physical macOS pointer routing is unverified');

  await hostA.click(`document.querySelector('#today [data-key="t:${betaA}"]')`, { button: 'right' });
  await waitFor('row context menu', () => hostA.evaluate(`!document.getElementById('menu').hidden`));
  await hostA.click(`[...document.querySelectorAll('#menu [role^="menuitem"]')].find(node => node.textContent.trim() === 'Pin tab')`);
  await waitFor('Chromium pinned state', async () => (await worker.evaluate(id => chrome.tabs.get(id), betaA)).pinned);
  const pinnedView = await waitFor('pinned row in A', async () => {
    const view = await hostA.evaluate(snapshotExpression);
    return view.pinned.some(row => row.title === titles.beta && !row.asleep) && !view.today.some(row => row.id === betaA) && view;
  });
  await assertScoped(hostA, windowA, 'after pin');
  await assertScoped(hostB, windowB, 'B after A pin');
  const pinnedInB = (await hostB.evaluate(snapshotExpression)).pinned.filter(row => row.title === titles.beta);
  assert.ok(pinnedInB.every(row => row.asleep), 'Window B shows A\'s pinned tab as live.');
  observe('pinnedEntryInWindowB', pinnedInB);
  pass('pinTabViaUi', `context menu "Pin tab" pinned Chromium tab ${betaA}; window B ${pinnedInB.length ? 'shows the shared pin asleep' : 'does not show it'}`);
  await hostA.screenshot('host-window-a-pinned.png');
  observe('pinnedRowsA', pinnedView.pinned);

  const beforeGamma = new Set((await windowTabs(windowA)).map(tab => tab.id));
  await hostA.click(`document.getElementById('new-tab')`);
  const gammaA = await waitFor('second UI-created tab', async () => (await windowTabs(windowA)).find(tab => !beforeGamma.has(tab.id))?.id);
  await worker.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: gammaA, url: fixture('gamma') });
  await waitFor('gamma row', async () => (await hostA.evaluate(snapshotExpression)).today.some(row => row.id === gammaA && row.title === titles.gamma));
  await hostA.click(`document.querySelector('#today [data-key="t:${gammaA}"]')`, { hover: true });
  await hostA.click(`document.querySelector('#today [data-key="t:${gammaA}"] .row-action')`);
  await waitFor('gamma closed', async () => !(await windowTabs(windowA)).some(tab => tab.id === gammaA));
  assert.equal((await windowTabs(windowB)).length, countB, 'Closing in A changed window B.');
  await assertScoped(hostA, windowA, 'after close');
  pass('closeTabViaUi', `row close button removed tab ${gammaA}; window B untouched`);

  // ---------------------------------------------------------------- full-page settings tab
  await hostA.click(`document.getElementById('open-settings')`);
  const settingsTab = await waitFor('settings tab', async () => (await windowTabs(windowA)).find(tab => (tab.url || tab.pendingUrl) === settingsUrl));
  assert.ok(settingsTab.id >= 0 && settingsTab.windowId === windowA);
  const settings = await waitFor('settings page in Playwright', () => context.pages().find(page => page.url() === settingsUrl));
  await settings.locator('#theme-swatches [data-value="look:charcoal"]').waitFor();
  await waitFor('settings controls enabled', () => settings.evaluate(() => document.querySelector('#theme-swatches [data-value="look:charcoal"]').getAttribute('aria-disabled') === 'false'));
  assert.equal(await settings.locator('#bridge-note').isHidden(), true, 'Settings reports the native bridge as unavailable.');
  pass('settingsTab', `Settings opened as ordinary tab ${settingsTab.id} in window ${windowA}`);

  const settingsCall = (name, ...callArgs) => settings.evaluate(settle(privateCall(name, ...callArgs)));
  const appearance = async () => { const result = await settingsCall('getAppearance'); assert.ok(result.ok, result.error); return result.value; };
  const initialAppearance = await appearance();
  observe('initialAppearance', initialAppearance);
  for (const field of ['alwaysShowSidebar', 'alwaysShowTopBar', 'bookmarkBarMode', 'centeredAddressBar', 'colorMode', 'frameless', 'layout', 'minimalUrl', 'showBookmarks', 'showLoadProgress', 'sidebarAddressSearch', 'sidebarFontSize', 'sidebarMode', 'sidebarWidth', 'theme']) {
    assert.ok(Object.hasOwn(initialAppearance, field), `Appearance is missing ${field}`);
  }
  assert.equal(initialAppearance.layout, 'sidebar');
  assert.equal(initialAppearance.bookmarkBarMode, 'newTab');
  assert.equal(initialAppearance.showBookmarks, true);
  assert.equal(initialAppearance.sidebarWidth, freshProfile ? 240 : 300);
  assert.equal(initialAppearance.sidebarFontSize, 15);
  for (const field of ['centeredAddressBar', 'minimalUrl', 'showLoadProgress', 'frameless', 'alwaysShowTopBar']) {
    assert.equal(initialAppearance[field], freshProfile, `${field} must respect the profile's saved choice`);
  }
  assert.equal(initialAppearance.alwaysShowSidebar, true);
  if (freshProfile) observe('freshDefaultsBeforePinning', freshDefaults.value);
  observe('seededOldPreferences', oldPreferences);
  pass('profileDefaults', freshProfile ? 'fresh profile received requested appearance defaults' : 'v2 migration preserved explicit v1 choices');
  await settings.screenshot({ path: join(evidence, 'workspace-settings.png'), fullPage: true });
  report.screenshots.push(join(evidence, 'workspace-settings.png'));

  // Bounded: unknown keys and values are rejected by native code.
  const rejections = {
    unknownKey: await settingsCall('setAppearance', { homepage: 'https://example.com' }),
    badTheme: await settingsCall('setAppearance', { theme: 'neon' }),
    badLayout: await settingsCall('setAppearance', { layout: 'floating' }),
    empty: await settingsCall('setAppearance', {}),
    smallFont: await settingsCall('setAppearance', { theme: 'rose', sidebarFontSize: 11 }),
    largeFont: await settingsCall('setAppearance', { theme: 'rose', sidebarFontSize: 21 }),
    fractionalFont: await settingsCall('setAppearance', { theme: 'rose', sidebarFontSize: 15.5 }),
    stringFont: await settingsCall('setAppearance', { theme: 'rose', sidebarFontSize: '15' }),
    invalidFrameless: await settingsCall('setAppearance', { sidebarFontSize: 18, frameless: 1 }),
  };
  observe('boundedRejections', rejections);
  for (const [name, result] of Object.entries(rejections)) assert.equal(result.ok, false, `setAppearance accepted ${name}`);
  assert.deepEqual(await appearance(), initialAppearance, 'Rejected patches changed appearance.');
  assert.equal(await webPage.evaluate(() => typeof globalThis.chrome?.breezerPrivate), 'undefined', 'Web pages must not see breezerPrivate.');
  pass('boundedApi', 'unknown keys, bad enum values and empty patches rejected without side effects; API absent from web pages');

  async function choose(selector, field, value) {
    await settings.locator(selector).click();
    await waitFor(`${field}=${value} via native getAppearance`, async () => (await appearance())[field] === value);
    await waitFor(`${selector} reflects ${value}`, () => settings.evaluate(sel => document.querySelector(sel).getAttribute('aria-checked') === 'true', selector));
  }
  for (const theme of ['#564565', '#83955c']) {
    await settings.locator('#custom-theme-color').fill(theme);
    await settings.locator('#custom-theme-apply').click();
    await waitFor('custom theme applied', async () => (await appearance()).theme === theme);
    for (const [host, label] of [[hostA, 'A'], [hostB, 'B']]) await waitFor(`host ${label} tone ${theme}`, async () => (await host.evaluate(snapshotExpression)).customSeed === theme);
  }
  pass('themeRoundTrip', 'custom colors round-trip through native getAppearance and reach both hosted sidebars');
  for (const mode of ['dark', 'light']) {
    await choose(`.segmented[data-field="colorMode"] [data-value="${mode}"]`, 'colorMode', mode);
    for (const [host, label] of [[hostA, 'A'], [hostB, 'B']]) await waitFor(`host ${label} scheme ${mode}`, async () => (await host.evaluate(snapshotExpression)).scheme === mode);
    if (mode === 'dark') await hostA.screenshot('host-window-a-dark.png');
  }
  observe('hostPrefersDarkAfterLight', await hostA.evaluate(`matchMedia('(prefers-color-scheme: dark)').matches`));
  await choose(`.segmented[data-field="colorMode"] [data-value="system"]`, 'colorMode', 'system');
  pass('colorModeRoundTrip', 'dark, light and system round-trip through native ThemeService and both hosted sidebars');

  for (const value of [12, 20, 15]) {
    await settings.locator('#sidebar-font-size').fill(String(value));
    await waitFor(`sidebarFontSize=${value}`, async () => (await appearance()).sidebarFontSize === value);
  }
  pass('sidebarFontSize', '12, 20 and 15 px round-trip through the native appearance API');

  // Bookmark bar: cross-check the native pref through chrome://settings.
  const prefsPage = await context.newPage();
  await prefsPage.goto('chrome://settings/appearance');
  const bookmarkPref = () => prefsPage.evaluate(() => new Promise(done => chrome.settingsPrivate.getPref('bookmark_bar.visibility_state', pref => done(pref.value))));
  const startMode = (await appearance()).bookmarkBarMode;
  await settings.bringToFront();
  for (const [mode, value] of [['always', 0], ['newTab', 1], ['hidden', 2]]) {
    await settings.locator(`[data-field="bookmarkBarMode"] [data-value="${mode}"]`).click();
    await waitFor('bookmark mode via native API', async () => (await appearance()).bookmarkBarMode === mode);
    await waitFor('bookmark visibility pref', async () => (await bookmarkPref()) === value);
  }
  await settings.locator(`[data-field="bookmarkBarMode"] [data-value="${startMode}"]`).click();
  await waitFor('bookmark mode restored', async () => (await appearance()).bookmarkBarMode === startMode);
  await prefsPage.close();
  pass('bookmarkPref', 'Always, new tabs only and hidden round-trip through the real native preference');

  // Sidebar width: the hosted view should resize by the same delta.
  const widthBefore = (await hostA.evaluate(snapshotExpression)).width;
  const targetWidth = initialAppearance.sidebarWidth >= 320 ? 260 : 320;
  await settings.locator('#sidebar-width').fill(String(targetWidth));
  await waitFor('sidebarWidth via native API', async () => (await appearance()).sidebarWidth === targetWidth);
  const widthAfter = await waitFor('host A resized', async () => {
    const width = (await hostA.evaluate(snapshotExpression)).width;
    return Math.abs((width - widthBefore) - (targetWidth - initialAppearance.sidebarWidth)) <= 4 && width;
  });
  observe('sidebarWidth', { pref: [initialAppearance.sidebarWidth, targetWidth], hostInnerWidth: [widthBefore, widthAfter] });
  pass('sidebarWidth', `pref ${initialAppearance.sidebarWidth}→${targetWidth} px resized the hosted document ${widthBefore}→${widthAfter} px`);

  // ---------------------------------------------------------------- authorization
  const canScript = tabId => worker.evaluate(id => chrome.scripting.executeScript({ target: { tabId: id }, func: () => document.title })
    .then(([result]) => ({ ok: true, title: result?.result }), error => ({ ok: false, error: error.message })), tabId);
  await hostA.click(`document.querySelector('#today [data-key="t:${alphaA}"]')`);
  await waitFor('alpha active for authorization', async () => (await worker.evaluate(id => chrome.tabs.get(id), alphaA)).active);
  assert.equal((await canScript(alphaA)).ok, false, 'Baseline: extension already had access to window A page.');
  assert.equal((await canScript(alphaB)).ok, false, 'Baseline: extension already had access to window B page.');

  // Real clicks leave a ~5 s transient activation in host A; let it expire so a
  // rejection proves the gesture check rather than timing luck. Host B and the
  // worker have never received input.
  await sleep(6000);
  const scripted = {
    serviceWorker: await workerCall('authorizeCurrentPage'),
    hostAWithoutGesture: await hostA.evaluate(settle(privateCall('authorizeCurrentPage'))),
    hostBWithoutGesture: await hostB.evaluate(settle(privateCall('authorizeCurrentPage'))),
  };
  observe('authorizeWithoutGesture', scripted);
  for (const [caller, result] of Object.entries(scripted)) {
    assert.equal(result.ok, false, `${caller} granted page access without a user gesture.`);
    assert.match(result.error, /user gesture|Page access can only be granted from Breezer AI/i);
  }
  assert.equal((await canScript(alphaA)).ok, false, 'A rejected call still granted access.');
  assert.equal((await canScript(alphaB)).ok, false, 'A rejected call still granted access in B.');

  // Even a gesture in the workspace cannot grant page access. That operation
  // belongs to the assistant document, rather than every extension page.
  const grantB = await hostB.evaluate(settle(privateCall('authorizeCurrentPage')), { userGesture: true });
  assert.equal(grantB.ok, false);
  assert.equal((await canScript(alphaB)).ok, false);
  assert.equal((await canScript(alphaA)).ok, false, 'Window B grant leaked to window A.');
  pass('authorizationGesture', 'worker and workspace cannot grant access; a gesture in the workspace is also rejected');

  // ---------------------------------------------------------------- AI side panel geometry
  const openPanel = await hostA.evaluate(`chrome.sidePanel.open({ windowId: ${windowA} }).then(() => 'opened')`, { userGesture: true });
  assert.equal(openPanel, 'opened');
  const panel = await waitFor('AI side panel in window A', async () => {
    for (const target of (await targets()).filter(target => target.url === `${origin}/panel.html`)) {
      const candidate = await attach(target.targetId);
      if (await candidate.evaluate('chrome.windows.getCurrent().then(w => w.id)') === windowA) return candidate;
    }
    return null;
  });
  await waitFor('panel rendered', () => panel.evaluate(`Boolean(document.querySelector('#model-label'))`));
  observe('panelGrantContext', { panelWindow: await panel.evaluate('chrome.windows.getCurrent().then(w => w.id)'), expectedWindow: windowA, windows: await worker.evaluate(() => chrome.windows.getAll({ populate: true }).then(windows => windows.map(w => ({ id: w.id, active: w.tabs.filter(t => t.active).map(t => ({id:t.id,url:t.url})) })))) });
  const grantA = await panel.evaluate(settle(privateCall('authorizeCurrentPage')), { userGesture: true });
  assert.deepEqual(grantA, { ok: true, value: true });
  assert.equal((await canScript(alphaB)).ok, false, 'The AI panel in A granted access to B.');
  await waitFor('window A page scriptable', async () => (await canScript(alphaA)).ok);
  pass('authorizationFromPanel', 'gesture grant from the real side panel scopes activeTab to window A\'s active page');

  await webPage.bringToFront();
  await sleep(500);
  const geometry = {
    window: await worker.evaluate(id => chrome.windows.get(id).then(({ left, top, width, height, state }) => ({ left, top, width, height, state })), windowA),
    panel: await panel.evaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })'),
    page: await webPage.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    host: await hostA.evaluate('({ width: innerWidth, height: innerHeight })'),
  };
  observe('panelGeometry', geometry);
  assert.ok(geometry.panel.height <= geometry.window.height, 'Panel taller than its window.');
  assert.ok(geometry.panel.height - geometry.page.height >= 30, `Panel (${geometry.panel.height}px) is not taller than the page viewport (${geometry.page.height}px); it does not extend above the content area.`);
  pass('panelFullHeight', `panel viewport ${geometry.panel.height}px vs page viewport ${geometry.page.height}px vs window ${geometry.window.height}px: the panel extends ${geometry.panel.height - geometry.page.height}px above the web content top. This proves extent, not that the native header pixels are absent`);
  await panel.screenshot('ai-panel.png');

  // Optional window-region capture; only real if Screen Recording is granted to this terminal.
  const regionPath = join(evidence, 'window-a-region.png');
  const { left, top, width, height } = geometry.window;
  const capture = spawnSync('/usr/sbin/screencapture', ['-x', `-R${left},${top},${width},${height}`, regionPath], { encoding: 'utf8' });
  observe('windowRegionCapture', capture.status === 0
    ? { path: regionPath, note: 'Region capture of window A. Not asserted: without Screen Recording permission macOS returns only the desktop. Review manually for the hidden AI header.' }
    : { unsupported: true, status: capture.status, stderr: capture.stderr.trim() });
  if (capture.status === 0) report.screenshots.push(regionPath);

  // ---------------------------------------------------------------- current PDF context
  const pdfCall = (name, tabId, options) => panel.evaluate(settle(privateCall(name, tabId)), options);
  assert.deepEqual(await pdfCall('isCurrentPdf', alphaA), { ok: true, value: false });
  assert.deepEqual(await pdfCall('captureCurrentPdfContext', alphaA, { userGesture: true }),
    { ok: true, value: { isPdf: false } });
  assert.deepEqual(await pdfCall('isCurrentPdf', alphaB), { ok: true, value: false });
  assert.equal((await pdfCall('captureCurrentPdfContext', alphaB, { userGesture: true })).ok, false);
  for (const [label, url] of [['online', fixture('pdf-document')], ['local', pathToFileURL(pdfPath).href]]) {
    const tab = await worker.evaluate(options => chrome.tabs.create(options), { url, windowId: windowA, active: true });
    await waitFor(`${label} built-in PDF viewer`, async () => {
      const status = await pdfCall('isCurrentPdf', tab.id);
      return status.ok && status.value;
    });
    if (label === 'online') {
      await sleep(6000);
      const attempt = await pdfCall('captureCurrentPdfContext', tab.id);
      assert.equal(attempt.ok, false, 'PDF capture requires the panel’s Send gesture');
      assert.match(attempt.error, /share the current PDF/);
    }
    const image = await waitFor(`${label} PDF viewport capture`, async () => {
      const capture = await pdfCall('captureCurrentPdfContext', tab.id, { userGesture: true });
      if (!capture.ok) throw new Error(capture.error);
      return capture.value;
    });
    assert.deepEqual(Object.keys(image).sort(), ['imageDataUrl', 'isPdf']);
    assert.equal(image.isPdf, true);
    const prefix = 'data:image/jpeg;base64,';
    assert.ok(image.imageDataUrl.startsWith(prefix));
    const jpeg = Buffer.from(image.imageDataUrl.slice(prefix.length), 'base64');
    assert.ok(jpeg.length > 100 && jpeg.length <= 2 * 1024 * 1024);
    const pixels = await panel.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(image.imageDataUrl.slice(prefix.length))}), byte => byte.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      const { width, height } = bitmap;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      let fixtureColorPixels = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        if (data[offset] > 150 && data[offset + 1] < 90 && data[offset + 2] > 100) ++fixtureColorPixels;
      }
      bitmap.close();
      return { width, height, fixtureColorPixels };
    })()`);
    assert.ok(pixels.width <= 1400 && pixels.height <= 1400);
    assert.ok(pixels.fixtureColorPixels > 100, 'Capture must show the distinctive PDF fixture content');
    const path = join(evidence, `${label}-pdf-viewport.jpg`);
    await writeFile(path, jpeg);
    report.screenshots.push(path);
    await worker.evaluate(id => chrome.tabs.update(id, { active: true }), alphaA);
    const inactive = await pdfCall('captureCurrentPdfContext', tab.id, { userGesture: true });
    assert.equal(inactive.ok, false, 'Inactive PDFs must not be captured');
    await worker.evaluate(id => chrome.tabs.remove(id), tab.id);
  }
  pass('activePdfContext', 'captured actual local and extensionless HTTP PDF pixels with a panel gesture and rejected inactive or foreign tabs');

  // ---------------------------------------------------------------- layout switch round trip
  const sidebarPageWidth = geometry.page.width;
  await settings.bringToFront();
  await choose(`.segmented[data-field="layout"] [data-value="top"]`, 'layout', 'top');
  await sleep(1000);
  const topHosts = await hostTargets();
  const perWindowTop = Object.fromEntries((await normalWindows()).map(id => [id, topHosts.filter(host => host.windowId === id).length]));
  observe('hostsInTopLayout', perWindowTop);
  assert.ok(Object.values(perWindowTop).every(count => count <= 1), 'Duplicate workspace hosts in top layout.');
  assert.deepEqual(await normalWindows(), [windowA, windowB].sort((a, b) => a - b), 'A window disappeared after switching to top.');
  await webPage.bringToFront();
  const topPageWidth = await waitFor('content widens in top layout', async () => {
    const value = await webPage.evaluate(() => innerWidth);
    return value > sidebarPageWidth + 100 && value;
  });
  await webPage.screenshot({ path: join(evidence, 'page-top-layout.png') });
  report.screenshots.push(join(evidence, 'page-top-layout.png'));
  await patchAppearance({ floatingBar: true });
  const topIds = (await windowTabs(windowA)).map(tab => tab.id);
  const opened = await workerCall('showFloatingBar', alphaA);
  assert.ok(opened.ok && opened.value, opened.error);
  await cancelBar(await openBar());
  assert.deepEqual((await windowTabs(windowA)).map(tab => tab.id), topIds);
  await patchAppearance({ floatingBar: false });
  pass('layoutTop', `top layout kept both windows, ≤1 host per window ${JSON.stringify(perWindowTop)}, page width ${sidebarPageWidth}→${topPageWidth}px`);

  await settings.bringToFront();
  await choose(`.segmented[data-field="layout"] [data-value="sidebar"]`, 'layout', 'sidebar');
  hosts = await hostsByWindow('back to sidebar');
  hostA = await attach(hosts.get(windowA).targetId);
  const hostB2 = await attach(hosts.get(windowB).targetId);
  await waitFor('host A sidebar visible', async () => (await hostA.evaluate(snapshotExpression)).sidebarVisible);
  await assertScoped(hostA, windowA, 'after sidebar return');
  await assertScoped(hostB2, windowB, 'B after sidebar return');
  await webPage.bringToFront();
  await waitFor('content narrows again', async () => (await webPage.evaluate(() => innerWidth)) < topPageWidth - 100);
  await hostA.screenshot('host-window-a-after-layout-roundtrip.png');
  pass('layoutReturn', 'returning to sidebar restored exactly one correctly scoped host per window');

  // Compact and auto-hide are separate native choices, with different geometry.
  await settings.bringToFront();
  await choose('.segmented[data-field="sidebarMode"] [data-value="compact"]', 'sidebarMode', 'compact');
  const compactWidth = await waitFor('compact icon rail width', async () => {
    const width = await hostA.evaluate('innerWidth');
    return width >= 30 && width <= 60 && width;
  });
  await choose('.segmented[data-field="sidebarMode"] [data-value="autoHide"]', 'sidebarMode', 'autoHide');
  const hiddenWidth = await waitFor('auto-hide edge width', async () => {
    const width = await hostA.evaluate('innerWidth');
    return width > 0 && width <= 10 && width;
  });
  await choose('.segmented[data-field="sidebarMode"] [data-value="expanded"]', 'sidebarMode', 'expanded');
  await waitFor('expanded width restored', async () => (await hostA.evaluate('innerWidth')) >= 200);
  pass('sidebarBehaviorSettings', `compact rail ${compactWidth}px, auto-hide edge ${hiddenWidth}px, expanded restored; pointer-driven native reveal is a separate check`);

  // Settings-created empty spaces and the footer controls in the real host.
  const spaceIds = () => hostA.evaluate(`[...document.querySelectorAll('#spaces .space-dot')].map(node => node.dataset.key.slice(2))`);
  const originalSpaces = await spaceIds();
  for (let added = 1; added <= 2; added++) {
    await settings.locator('#settings-add-space').click();
    await waitFor('Settings space added to native dock', async () => (await spaceIds()).length === originalSpaces.length + added);
  }
  const addedSpaces = (await spaceIds()).filter(id => !originalSpaces.includes(id));
  for (const id of [...addedSpaces, originalSpaces[0]]) {
    await hostA.click(`document.querySelector('#spaces [data-key="s:${id}"]')`, { holdMs: 120 });
    await waitFor('native space dot selected', () => hostA.evaluate(`document.querySelector('#spaces [data-key="s:${id}"]').getAttribute('aria-selected') === 'true'`));
    await waitFor('native selected space has an active Chromium tab', async () => {
      const [shown, tabs] = await Promise.all([hostA.evaluate(snapshotExpression), windowTabs(windowA)]);
      const active = tabs.find(tab => tab.active)?.id;
      return shown.today.some(row => row.id === active && row.active);
    });
    const saved = await worker.evaluate(key => chrome.storage.session.get(key).then(values => values[key]), `workspace.window.${windowA}`);
    assert.equal(saved.activeSpaceId, id);
  }
  pass('emptySpaceDotsViaRenderer', 'held clicks selected both Settings-created empty spaces, opened real tabs, and returned to the original space; physical macOS pointer routing is unverified');
  assert.equal(await hostA.evaluate(`document.getElementById('collapse') === null`), true, 'The native toolbar owns sidebar visibility');
  await hostA.click(`document.querySelector('#spaces [aria-selected="true"]')`, { button: 'right' });
  await waitFor('space menu expanded', () => hostA.evaluate(`document.querySelector('#spaces [aria-selected="true"]').getAttribute('aria-expanded') === 'true'`));
  await hostA.click(`[...document.querySelectorAll('#menu [role="menuitem"]')].find(item => item.textContent === 'New space')`, { holdMs: 120 });
  await waitFor('space editor focuses name', () => hostA.evaluate(`document.activeElement.matches('#menu input[aria-label="Space name"]')`));
  await hostA.click(`document.querySelector('#menu input[aria-label="Code"]')`, { holdMs: 120 });
  await hostA.click(`document.querySelector('#menu button[type="submit"]')`, { holdMs: 120 });
  await waitFor('space editor created a space with the selected icon', async () => (await spaceIds()).length === originalSpaces.length + 3
    && await hostA.evaluate(`document.querySelector('#spaces [aria-selected="true"] .dot').dataset.icon === 'code'`));
  pass('spacePickerViaRenderer', 'the picker created a space and focused its name; toolbar visibility and physical pointer routing require desktop verification');

  // ---------------------------------------------------------------- window close releases its host
  await worker.evaluate(id => chrome.windows.remove(id), windowB);
  await waitFor('window B host released', async () => !(await hostTargets()).some(host => host.windowId === windowB));
  await hostsByWindow('after closing B');
  pass('hostLifetime', `closing window ${windowB} destroyed its host; window ${windowA} keeps one`);

  if (freshProfile) {
    const restored = await workerCall('setAppearance', { alwaysShowSidebar: false });
    assert.equal(restored.ok, true);
    assert.equal(restored.value.alwaysShowSidebar, false);
    pass('freshVisibilityDefault', 'sidebar was hidden by default, pinned for UI checks, then restored to hidden');
  }

  report.status = 'passed';
} catch (error) {
  report.status = error instanceof Precondition ? 'blocked-precondition' : 'failed';
  report.error = error.stack || String(error);
  process.exitCode = error instanceof Precondition ? 2 : 1;
  console.error(error instanceof Precondition
    ? `BLOCKED (nothing about the native workspace was verified): ${error.message}`
    : `FAILED: ${error.stack || error}`);
} finally {
  clearTimeout(watchdog);
  await cleanup();
  report.profileRemoved = true;
  await writeFile(join(evidence, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`status: ${report.status}\nevidence: ${evidence}`);
}
