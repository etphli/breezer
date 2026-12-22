import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserSuite, captureScreenshot, evidenceDir, evidenceEnabled, extensionRoot as root, skip } from './browser-test-utils.mjs';

// Walks the shipped launch and first-run setup (first-run.html) in a headless browser
// with fake chrome.* APIs, the way a tester would. Set BREEZER_ONBOARDING_VIDEO to a
// directory to record the walkthrough at a human pace.
const evidence = evidenceDir();
const videoDir = process.env.BREEZER_ONBOARDING_VIDEO || '';
const suite = browserSuite();

function installFixture({ bridge, layout, local = {} }) {
  const fx = { local: structuredClone(local), session: {}, opened: [], updated: [], listeners: [], writes: [], launch: [] };
  window.fx = fx;
  const areaListeners = {};
  const area = (data, name) => ({
    onChanged: { addListener(fn) { (areaListeners[name] ||= []).push(fn); }, removeListener(fn) { const listeners = areaListeners[name] || []; const index = listeners.indexOf(fn); if (index >= 0) listeners.splice(index, 1); } },
    async get(keys) { const list = keys == null ? Object.keys(data) : [keys].flat(); return structuredClone(Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]))); },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: data[key], newValue: structuredClone(value) }; data[key] = structuredClone(value); }
      setTimeout(() => {
        for (const fn of areaListeners[name] || []) fn(structuredClone(changes));
        for (const fn of fx.listeners) fn(structuredClone(changes), name);
      }, 0);
    },
  });
  const event = () => { const list = []; return { list, addListener: (fn) => list.push(fn), removeListener() {} }; };
  const appearance = { layout, sidebarMode: 'expanded', theme: 'mint', colorMode: 'light', showBookmarks: true, bookmarkBarMode: 'newTab', sidebarWidth: 240, sidebarFontSize: 15, centeredAddressBar: true, minimalUrl: true, showLoadProgress: true, frameless: true, alwaysShowSidebar: false, alwaysShowTopBar: true, sidebarAddressSearch: false, floatingBar: false, newTabComposer: false, themeCanRestore: true };
  fx.appearance = appearance;
  const prefs = fx.prefs = { 'helium.browser.vertical_right_aligned': false, 'helium.services.enabled': true, 'helium.services.user_consented': false };
  const prefChanges = event();
  const readPref = key => ({ key, type: 'BOOLEAN', value: prefs[key] });
  window.chrome = {
    runtime: {
      getURL: (path) => `${location.origin}/${path}`,
      onMessage: event(),
    },
    storage: { local: area(fx.local, 'local'), session: area(fx.session, 'session'),
      onChanged: { addListener: (fn) => fx.listeners.push(fn), removeListener() {} } },
    tabs: {
      async create(props) { fx.opened.push(props); return props; },
      async getCurrent() { return { id: 42 }; },
      async update(id, props) { fx.updated.push({ id, ...props }); return { id, ...props }; },
    },
    ...(bridge ? { settingsPrivate: {
      onPrefsChanged: prefChanges,
      getPref(key, callback) { callback(readPref(key)); },
      setPref(key, value, _pageId, callback) {
        prefs[key] = value;
        prefChanges.list.forEach(listener => listener([readPref(key)]));
        callback(true);
      },
    }, breezerPrivate: {
      async getAppearance() { return structuredClone(appearance); },
      async setAppearance(patch) { fx.writes.push(patch); Object.assign(appearance, patch); return structuredClone(appearance); },
      async beginLaunch() { fx.launch.push('begin'); return { epoch: 0 }; },
      async finishLaunch(stage) { fx.launch.push(stage); },
    } } : {}),
  };
}

const SETUP = 'breezer.setup.v1';

async function harness(t) {
  const base = await suite.base();
  const browser = await suite.browser();
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  const open = async ({ width = 1280, height = 800, reducedMotion = 'reduce', bridge = true, layout = 'sidebar', local, platform = 'mac', record = false, path = 'first-run.html', init = null } = {}) => {
    const context = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion,
      ...(record ? { recordVideo: { dir: videoDir, size: { width, height } } } : {}),
    });
    t.after(() => context.close());
    await context.addInitScript(installFixture, { bridge, layout, local });
    if (init) await context.addInitScript(init);
    const page = await context.newPage();
    if (platform === 'windows') {
      await page.route('**/platform.js', async route => route.fulfill({
        contentType: 'application/javascript',
        body: (await readFile(join(root, 'platform.js'), 'utf8')).replace("PLATFORM = 'mac'", "PLATFORM = 'windows'"),
      }));
    }
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error' && !/404/.test(message.text())) errors.push(message.text()); });
    await page.goto(`${base}/${path}`);
    return page;
  };
  const ready = async (page) => { await page.locator('#welcome[data-ready="true"]').waitFor({ state: 'attached' }); return page; };
  const setup = async ({ step = 'look', local, ...options } = {}) => ready(await open({ ...options, local: { [SETUP]: { step, completed: false }, ...local } }));
  return { open, ready, setup };
}
const pause = (ms) => new Promise((done) => setTimeout(done, videoDir ? ms : 0));
const shot = async (page, name) => { if (evidenceEnabled) await captureScreenshot(page, { path: join(evidence, `first-run-${name}.png`) }); };
const step = (page) => page.locator('.step:not([hidden])').getAttribute('data-step');
const next = (page) => page.locator('[data-act="next"]').click();
const pick = (page, group, value) => page.locator(`[data-group="${group}"] [data-value="${value}"]`).click();
const reach = async (page, name) => { await page.locator(`.step[data-step="${name}"]:not([hidden])`).waitFor(); await page.waitForFunction(() => !document.documentElement.dataset.nav); };

test('the launch plays into setup, and every choice lands where the browser reads it', { skip, timeout: 120_000 }, async (t) => {
  const { open, ready } = await harness(t);
  const page = await ready(await open({ reducedMotion: 'no-preference', record: Boolean(videoDir) }));
  assert.equal(await page.title(), 'Welcome to Breezer');
  assert.deepEqual(await page.evaluate(() => fx.launch), ['begin'], 'the browser is asked to open over the desktop');
  await page.evaluate(async () => { window.run = await breezerFirstRun; });
  await pause(9000);
  // A press skips ahead to the headline; the next one starts setup.
  await page.locator('.intro').click({ position: { x: 20, y: 20 } });
  await page.waitForFunction(() => run.wind.now() > 2.9);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => run.wind.now() > 7.8, null, { timeout: 15_000 });
  await shot(page, 'headline');
  await page.getByRole('button', { name: 'Set up Breezer' }).click();
  await page.locator('.setup').waitFor();
  assert.equal(await step(page), 'look');
  await page.waitForFunction((key) => fx.local[key]?.step === 'look', SETUP);
  await pause(2500);

  await pick(page, 'look', 'dusk-sea');
  await page.waitForFunction(() => fx.local['theme.artwork.v1']?.preset === 'dusk-sea');
  await pick(page, 'mode', 'dark');
  await page.waitForFunction(() => fx.appearance.colorMode === 'dark' && document.documentElement.dataset.scheme === 'dark');
  await shot(page, 'look-dark');
  await pick(page, 'mode', 'light');
  await pause(1500);
  await next(page);

  await reach(page, 'tabs');
  await pick(page, 'layout', 'right');
  await page.waitForFunction(() => fx.prefs['helium.browser.vertical_right_aligned'] === true);
  await pick(page, 'address', 'top');
  await page.waitForFunction(() => fx.local.breezerExperiments?.sidebarSearch === false);
  await pick(page, 'address', 'sidebar');
  await page.waitForFunction(() => fx.local.breezerExperiments?.sidebarSearch === true);
  await pick(page, 'layout', 'top');
  await page.waitForFunction(() => fx.appearance.layout === 'top');
  await page.locator('[data-address-row]').waitFor({ state: 'hidden' }); // It only matters with a sidebar.
  await page.getByRole('switch', { name: 'Floating bar for New Tab' }).click();
  await page.waitForFunction(() => fx.appearance.floatingBar === true);
  await pause(1500);
  await shot(page, 'tabs');
  await next(page);

  // Nothing is allowed to connect until this step has been read and left.
  await reach(page, 'privacy');
  assert.equal(await page.evaluate(() => fx.prefs['helium.services.user_consented']), false);
  await page.waitForFunction(() => document.querySelector('[data-blocked-count]')?.textContent === '23', null, { timeout: 15_000 });
  await page.getByRole('button', { name: 'See this page without blocking' }).click();
  assert.equal(await page.locator('[data-blocked-count]').innerText(), '0');
  await page.getByRole('switch', { name: 'Share basic usage statistics' }).click();
  await shot(page, 'privacy');
  await next(page);
  await page.waitForFunction(() => fx.prefs['helium.services.user_consented'] === true && fx.prefs['helium.services.enabled'] === true);

  await reach(page, 'import');
  for (const button of await page.locator('[data-act="import"]').all()) await button.click();
  await page.waitForFunction(() => fx.opened.length === 3);
  assert.deepEqual(await page.evaluate(() => fx.opened.splice(0).map(tab => tab.url.replace(location.origin, ''))), ['chrome://settings/importData', 'chrome://password-manager/settings?import=true', '/browser-import.html']);
  assert.doesNotMatch(await page.locator('[data-import-status]').innerText(), /imported|success|complete/i);
  await next(page);
  await reach(page, 'ai');
  await next(page);
  await reach(page, 'account');
  await next(page);

  await reach(page, 'ready');
  const summary = await page.locator('[data-summary]').innerText();
  for (const value of ['Dusk sea, light', 'Across the top', 'Blocking on, nothing shared']) assert.match(summary, new RegExp(value));
  await page.getByRole('button', { name: 'Choose Default browser' }).click();
  assert.deepEqual(await page.evaluate(() => fx.opened), [{ url: 'chrome://settings/defaultBrowser' }]);
  await shot(page, 'ready');
  await page.getByRole('button', { name: 'Open Breezer' }).click();
  await page.waitForFunction(() => fx.updated.length === 1);
  assert.deepEqual(await page.evaluate(() => fx.updated), [{ id: 42, url: 'chrome://newtab/' }]);
  assert.deepEqual(await page.evaluate((key) => fx.local[key], SETUP), { step: 'ready', completed: true, skipped: false });
  assert.deepEqual(await page.evaluate(() => fx.local['settings.onboarding.v1']), { dismissed: true });
  assert.equal(await page.evaluate(() => fx.local['breezer.usage.enabled']), false);
});

test('the desktop opening reports each stage once and can not be hurried from the hidden window', { skip, timeout: 60_000 }, async (t) => {
  const { open, ready } = await harness(t);
  const epoch = () => Date.now() - 3000;
  const overlay = await open({ reducedMotion: 'no-preference', path: `first-run.html#overlay?rect=200,120,900,600,16&epoch=${epoch()}` });
  await overlay.waitForFunction(() => fx.launch.includes('done'), null, { timeout: 15_000 });
  assert.deepEqual(await overlay.evaluate(() => fx.launch), ['handoff', 'done']);
  assert.equal(await overlay.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)');

  const page = await ready(await open({ reducedMotion: 'no-preference', init: () => { chrome.breezerPrivate.beginLaunch = async () => ({ epoch: Date.now() }); } }));
  await page.evaluate(async () => { window.run = await breezerFirstRun; });
  const before = await page.evaluate(() => run.wind.epoch);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => run.wind.epoch), before);
  await page.waitForFunction(() => run.wind.now() > 4.4, null, { timeout: 15_000 });
  await page.keyboard.press('Enter');
  assert.ok(await page.evaluate(() => run.wind.epoch) < before, 'once the window is here a press skips ahead');
});

test('skipping setup connects nothing and keeps the browser as it was', { skip }, async (t) => {
  const { open, ready } = await harness(t);
  const page = await ready(await open());
  assert.deepEqual(await page.evaluate(() => fx.launch), [], 'reduced motion has no opening');
  await page.getByRole('button', { name: 'Set up Breezer' }).click();
  await page.locator('.setup').waitFor();
  await page.getByRole('button', { name: 'Skip setup' }).click();
  await page.waitForFunction(() => fx.updated.length === 1);
  assert.deepEqual(await page.evaluate((key) => fx.local[key], SETUP), { step: 'ready', completed: true, skipped: true });
  assert.deepEqual(await page.evaluate(() => [fx.writes, fx.prefs['helium.services.user_consented'], fx.local['settings.onboarding.v1']]), [[], false, undefined]);
});

test('turning services off is saved as the choice', { skip }, async (t) => {
  const { setup } = await harness(t);
  const page = await setup({ step: 'privacy' });
  await page.getByRole('switch', { name: 'Connect to Breezer services' }).click();
  await next(page);
  await page.waitForFunction(() => fx.prefs['helium.services.user_consented'] === true);
  assert.equal(await page.evaluate(() => fx.prefs['helium.services.enabled']), false);
  // Coming back to change it counts too, even when you leave backwards.
  await reach(page, 'import');
  await page.locator('[data-act="back"]').click();
  await reach(page, 'privacy');
  await page.getByRole('switch', { name: 'Connect to Breezer services' }).click();
  await page.locator('[data-act="back"]').click();
  await page.waitForFunction(() => fx.prefs['helium.services.enabled'] === true);
});

test('a refused change is undone on the page and explained', { skip }, async (t) => {
  const { setup } = await harness(t);
  const page = await setup({ step: 'tabs' });
  await page.evaluate(() => { chrome.breezerPrivate.setAppearance = async () => { throw new Error('Managed by your organization.'); }; });
  await pick(page, 'layout', 'top');
  await page.locator('[data-error]', { hasText: 'Managed by your organization.' }).waitFor();
  assert.equal(await page.locator('[data-group="layout"] [data-value="left"]').getAttribute('aria-checked'), 'true');
});

test('a failed finish stays on the page and can be tried again', { skip }, async (t) => {
  const { setup } = await harness(t);
  const page = await setup({ step: 'ready' });
  await page.evaluate((key) => {
    const set = chrome.storage.local.set;
    chrome.storage.local.set = async (values) => { if (values[key]?.completed) { chrome.storage.local.set = set; throw new Error('Storage is full.'); } await set(values); };
  }, SETUP);
  await next(page);
  await page.locator('[data-error]', { hasText: 'Couldn’t save your setup. Storage is full.' }).waitFor();
  assert.equal(await page.evaluate(() => fx.updated.length), 0);
  await next(page);
  await page.waitForFunction(() => fx.updated.length === 1);
});

test('the name is saved in order, keeps its context, and Enter moves one step', { skip }, async (t) => {
  const { setup } = await harness(t);
  const page = await setup({ step: 'ai', local: { breezerProfile: { name: 'Original', context: 'Keep this context' } } });
  const name = page.locator('#setup-name');
  await name.fill('  Sam   Lee ');
  await name.press('Enter');
  await reach(page, 'account');
  await page.waitForFunction(() => fx.local.breezerProfile.name === 'Sam Lee');
  assert.equal(await page.evaluate(() => fx.local.breezerProfile.context), 'Keep this context');
  // A name is shown as typed, never read as markup.
  await page.locator('[data-act="back"]').click();
  await reach(page, 'ai');
  await name.fill('<img id=x>');
  await next(page);
  await reach(page, 'account');
  await next(page);
  await reach(page, 'ready');
  assert.match(await page.locator('[data-summary]').innerText(), /calls you <img id=x>/);
  assert.equal(await page.locator('#x').count(), 0);
});

test('the account step finds each tool, explains the plan limits and guides an install', { skip }, async (t) => {
  const { setup } = await harness(t);
  const missing = (id, name) => ({ id, available: false, authenticated: false, models: [], error: `${name} CLI was not found. Install it and sign in from Terminal.` });
  const page = await setup({ step: 'account' });
  // The first check has no helper to ask, so it says so and can be tried again.
  await page.locator('.accounts[data-state="failed"]').waitFor();
  const answer = async (providers) => {
    await page.evaluate((value) => { fx.asked = []; chrome.runtime.sendNativeMessage = async (host, message) => { fx.asked.push(message.type); return { type: 'status', providers: value }; }; }, providers);
    await page.getByRole('button', { name: 'Check again' }).click();
  };
  await answer([missing('codex', 'Codex'), missing('claude', 'Claude Code')]);
  await page.locator('.accounts[data-state="needed"]').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.asked), ['init'], 'checking sends no prompt');
  assert.match(await page.locator('.step[data-step="account"] .lede').innerText(), /counts towards that plan’s usage limits/);
  assert.equal(await page.locator('[data-act="next"]').innerText(), 'Do this later');
  await page.locator('[data-tool="claude"] summary').press('Enter');
  await page.getByText('curl -fsSL https://claude.ai/install.sh | bash', { exact: true }).waitFor();
  await page.getByText('~/.local/bin/claude auth login', { exact: true }).waitFor();
  await shot(page, 'account-install');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

  await answer([missing('codex', 'Codex'), { id: 'claude', available: true, authenticated: false, models: [] }]);
  await page.locator('[data-tool="claude"][data-state="signed-out"][open]').waitFor();
  await page.getByText('claude auth login', { exact: true }).waitFor();

  await answer([{ id: 'codex', available: false, authenticated: false, models: [], error: 'This Codex CLI cannot enforce browser-only tools. Update Codex.' }, { id: 'claude', available: true, authenticated: true, models: [] }]);
  await page.getByText('Breezer AI is ready to use Claude Code.').waitFor();
  await page.locator('[data-tool="codex"][data-state="problem"] summary').click();
  await page.getByText(/Update Codex\./).waitFor();
  await shot(page, 'account-ready');
  assert.equal(await page.locator('[data-act="next"]').innerText(), 'Continue');
  await next(page);
  await reach(page, 'ready');
  assert.match(await page.locator('[data-summary]').innerText(), /AI account\s+Claude Code/);
});

test('setup without the native bridge says so and still finishes', { skip }, async (t) => {
  const { setup } = await harness(t);
  const page = await setup({ bridge: false });
  assert.match(await page.locator('[data-error]').innerText(), /browser integration/);
  await page.getByRole('button', { name: 'Skip setup' }).click();
  await page.waitForFunction(() => fx.updated.length === 1);
});

test('small windows keep every step reachable', { skip }, async (t) => {
  const { setup } = await harness(t);
  for (const [width, height] of [[1000, 660], [390, 844]]) {
    const page = await setup({ width, height, platform: 'windows' });
    for (const name of ['look', 'tabs', 'privacy', 'import', 'ai', 'account']) {
      await reach(page, name);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${name} at ${width}px`);
      const box = await page.locator('[data-act="next"]').boundingBox();
      assert.ok(box.y + box.height <= height && box.x + box.width <= width, `Continue stays on screen for ${name} at ${width}px`);
      await shot(page, `${name}-${width}`);
      await next(page);
    }
  }
});
