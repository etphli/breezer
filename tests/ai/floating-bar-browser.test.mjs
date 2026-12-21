import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, evidenceEnabled, skip } from './browser-test-utils.mjs';
import { installFixture as settings } from './settings-browser-fixture.mjs';
import { installFixture as sidebar, seed } from './workspace-browser-fixture.mjs';
import { installFixture } from './newtab-browser-fixture.mjs';

const suite = browserSuite();

test('floating bar preference is off by default and persists in Settings', { skip }, async () => {
  const page = await (await suite.browser()).newPage();
  await page.addInitScript(settings, { colorMode: 'light', theme: 'mint' });
  await page.goto(await suite.base() + '/workspace.html#/settings/general');
  const toggle = page.getByRole('switch', { name: 'Floating bar for New Tab' });
  await page.locator('#theme-swatches button').first().waitFor({ state: 'attached' });
  assert.equal(await toggle.isChecked(), false);
  await toggle.press('Space');
  await page.waitForFunction(() => fx.appearance.floatingBar === true);
  await page.reload();
  await page.locator('#floating-bar[aria-checked="true"]').waitFor();
  await captureScreenshot(page.locator('section[aria-labelledby="tabs-heading"]'), { path: join(evidenceDir(), 'floating-settings.png') });
  await toggle.click();
  await page.waitForFunction(() => fx.appearance.floatingBar === false);
});

test('sidebar New Tab and double click defer tab creation only when handled', { skip }, async () => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 260, height: 950 } });
  const state = seed();
  state.local['workspace.v1'].prefs.newTabPosition = 'top';
  await page.addInitScript(sidebar, { seed: state, bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('#new-tab').waitFor();
  const before = await page.evaluate(() => {
    fx.opens = [];
    chrome.breezerPrivate.showFloatingBar = async id => { fx.opens.push(id); return fx.opens.length <= 2; };
    return fx.tabs.length;
  });
  await page.locator('#new-tab').press('Enter');
  await page.locator('#empty-hit').dispatchEvent('dblclick');
  assert.deepEqual(await page.evaluate(() => [fx.opens, fx.tabs.length]), [[-1, -1], before]);
  assert.deepEqual(await page.evaluate(() => {
    let plan;
    for (const handle of fx.listeners['runtime.onMessage']) {
      handle({ type: 'breezer.workspace.new-tab-placement', windowId: 7 }, {}, value => { plan = value; });
    }
    return JSON.parse(JSON.stringify(plan));
  }), { tabIndex: 2 });
  await page.locator('#new-tab').click();
  await page.waitForFunction(before => fx.tabs.length === before + 1, before);
});

function popupFixture(commands) {
  fx.calls = [];
  chrome.runtime.sendMessage = async message =>
    message.type === 'breezer.workspace.new-tab-placement' && message.windowId === 3 ? { tabIndex: 2, tabId: 7 } : undefined;
  window.close = () => fx.calls.push('close');
  chrome.tabs.query = async query => query.active ? [{ id: 7, windowId: 3 }] : [
    { id: 7, windowId: 3, title: 'Current page' }, { id: 4, windowId: 3, title: 'Calendar', url: 'https://calendar.test/' },
  ];
  chrome.tabs.update = async (...args) => fx.calls.push(['update', ...args]);
  chrome.tabs.create = async props => fx.calls.push(['create', props]);
  chrome.breezerPrivate = {
    getAppearance: async () => ({ theme: 'mint', floatingBar: true }),
    queryOmnibox: async ({ text }) => ({ revision: 5, done: true, matches: [
      { kind: 'search', contents: text, description: 'Search the web', fillIntoEdit: text, isDefault: true },
      { kind: 'url', contents: 'docs.example.com', description: 'Documentation', fillIntoEdit: 'docs.example.com' },
    ] }),
    openOmnibox: async request => fx.calls.push(['open', request]),
  };
  void chrome.storage.local.set({ 'commandBar.v1': { enabled: commands } });
}

async function popup(t, commands = false, colorScheme = 'light', windowId = 3) {
  const page = await (await suite.browser()).newPage({ colorScheme, viewport: { width: 640, height: 550 } });
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript({ content: `(${installFixture})({}); (${popupFixture})(${commands});` });
  await page.goto(await suite.base() + '/floating-bar.html?w=' + windowId);
  await page.locator('#command-options').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'address');
  assert.deepEqual(await page.evaluate(() => [fx.requests, fx.calls]), [[], []]);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /newtab|organato/.test(r.name))), false);
  return { page, input: page.getByRole('combobox'), calls: () => page.evaluate(() => fx.calls) };
}

test('Escape cancels with results open, empty Enter and IME Enter do nothing', { skip }, async t => {
  const { input, calls } = await popup(t);
  await input.press('Enter');
  await input.fill('example.org');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.deepEqual(await calls(), []);
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  await input.press('Escape');
  assert.deepEqual(await calls(), ['close']);
});

test('without a sidebar the native omnibox uses normal foreground placement', { skip }, async t => {
  const { input, calls } = await popup(t, false, 'light', 4);
  await input.fill('first search');
  await input.press('Enter');
  assert.deepEqual(await calls(), [['open', { text: 'first search', revision: 5, index: 0 }], 'close']);
});

test('typing hides stale matches while the new query is pending', { skip }, async t => {
  const { page, input, calls } = await popup(t);
  await input.fill('docs');
  await page.getByRole('option').first().waitFor();
  await page.evaluate(() => { chrome.breezerPrivate.queryOmnibox = () => new Promise(() => {}); });
  await input.fill('example');
  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('option').count(), 0);
  assert.equal(await input.inputValue(), 'example');
  assert.deepEqual(await calls(), []);
});

test('keyboard commits the visible native suggestion once', { skip }, async t => {
  const { page, input, calls } = await popup(t);
  await input.fill('docs');
  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'), 'results-1');
  if (evidenceEnabled) {
    // A contrasting background makes alpha visible in fixture screenshots.
    // Native positioning, shadows and compositing require a packaged build.
    await page.setViewportSize({ width: 840, height: 390 });
    await page.addStyleTag({ content: `
      html { background: url("coast.webp") center 58% / cover; min-height: 100%; }
      body { margin: 88px auto; }
    ` });
    await page.evaluate(() => document.fonts.ready);
    await captureScreenshot(page, { path: join(evidenceDir(), 'floating-bar.png'), settle: 200 });
  }
  await input.press('Enter');
  assert.deepEqual(await calls(), [['open', { text: 'docs.example.com', revision: 5, index: 1, tabIndex: 2, tabId: 7 }], 'close']);
});

test('commands can switch tabs and open keyword destinations without replacing the current page', { skip }, async t => {
  const { page, input, calls } = await popup(t, true);
  await page.getByText('Calendar', { exact: true }).waitFor();
  await input.press('Enter');
  assert.deepEqual(await calls(), []);
  await input.fill('@calendar');
  await input.press('Enter');
  assert.deepEqual(await calls(), [['update', 4, { active: true }], 'close']);
  await input.fill('!w cloud');
  await page.getByRole('option').first().click();
  const result = await calls();
  assert.equal(result[2][0], 'create');
  assert.equal(result[2][1].windowId, 3);
  assert.equal(result[2][1].index, 2);
  assert.equal(result[2][1].openerTabId, 7);
  assert.match(result[2][1].url, /^https:\/\/en.wikipedia.org\//);
  assert.equal(result[3], 'close');
});

test('the bar itself is translucent, with opaque text and a high-contrast fallback', { skip }, async t => {
  const { page, input } = await popup(t, false, 'dark');
  await input.fill('documentation');
  assert.equal(await page.locator('html').getAttribute('data-scheme'), 'dark');
  if (evidenceEnabled) {
    await page.setViewportSize({ width: 840, height: 390 });
    await page.addStyleTag({ content: `
      html { background: url("dusk-sea.webp") center 58% / cover; min-height: 100%; }
      body { margin: 88px auto; }
    ` });
    await captureScreenshot(page, { path: join(evidenceDir(), 'floating-bar-dark.png'), settle: 200 });
  }
  const surface = page.locator('main');
  const rgba = () => surface.evaluate(el => {
    const context = document.createElement('canvas').getContext('2d');
    context.fillStyle = getComputedStyle(el).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
  const [red, green, blue, alpha] = await rgba();
  assert.ok(red === green && green === blue && red < 80, 'Dark glass stays neutral even on Mint');
  assert.ok(Math.abs(alpha - 171) <= 1, 'Dark mode lets a third of the page through');
  await page.locator('html').evaluate(el => { el.dataset.scheme = 'light'; });
  const light = await rgba();
  assert.deepEqual(light.slice(0, 3), [255, 255, 255]);
  assert.ok(Math.abs(light[3] - 158) <= 1, 'Light mode lets 38% of the page through');
  assert.equal(await input.evaluate(el => getComputedStyle(el).opacity), '1');
  await page.setViewportSize({ width: 340, height: 380 });
  assert.equal(await surface.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.emulateMedia({ forcedColors: 'active' });
  assert.equal((await rgba())[3], 255);
});

test('a pending search cannot be committed twice or overwrite the active tab', { skip }, async t => {
  const { page, input, calls } = await popup(t);
  await page.evaluate(() => {
    chrome.breezerPrivate.openOmnibox = async ({ text }) => {
      fx.calls.push(text);
      await new Promise(resolve => { fx.finish = resolve; });
    };
  });
  await input.fill('a search with spaces');
  await input.press('Enter');
  await input.press('Enter');
  assert.deepEqual(await calls(), ['a search with spaces']);
  await page.evaluate(() => fx.finish());
  assert.deepEqual(await calls(), ['a search with spaces', 'close']);
});
