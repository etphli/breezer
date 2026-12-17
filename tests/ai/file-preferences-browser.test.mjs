import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

async function open(t, bridge = true) {
  const page = await (await suite.browser()).newPage({ viewport: { width: 375, height: 800 } });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installFixture, { seed: seed(), bridge });
  await page.addInitScript(() => {
    window.contents = '{"theme":"rose","sidebarWidth":240}';
    window.reads = 0;
    window.showOpenFilePicker = async () => [{
      name: 'prefs.json',
      async getFile() {
        ++window.reads;
        if (window.delay) await new Promise(resolve => { window.resume = resolve; });
        return new File([window.contents], 'prefs.json');
      },
    }];
  });
  await page.goto(await suite.base() + '/file-preferences.html');
  return page;
}

test('disabled without browser support', { skip }, async t => {
  const page = await open(t, false);
  assert.equal(await page.locator('button:enabled,input:enabled').count(), 0);
  assert.match(await page.locator('[role=status]').innerText(), /unavailable/);
});

test('requires a fresh review for file and browser conflicts, writes only the approved diff', { skip }, async t => {
  const page = await open(t);
  await page.click('#choose');
  await page.waitForSelector('#apply:enabled');
  assert.equal(await page.locator('tbody tr').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.evaluate(() => { window.contents = '{"theme":"tide"}'; });
  await page.click('#apply');
  await page.getByText('tide', { exact: true }).waitFor();
  await page.evaluate(() => { fx.appearance.theme = 'dusk'; });
  await page.click('#apply');
  await page.getByText('dusk', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
  await page.click('#apply');
  await page.getByText('Changes applied.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls), [['setAppearance', { theme: 'tide' }]]);
  assert.equal(await page.evaluate(() => window.contents), '{"theme":"tide"}');
  assert.equal(await page.locator('#apply').isDisabled(), true);
});

test('watch is opt-in, recovers from malformed edits and Stop discards pending reads', { skip }, async t => {
  const page = await open(t);
  await page.clock.install();
  await page.click('#choose');
  await page.waitForSelector('#apply:enabled');
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.reads), 1);
  await page.evaluate(() => { window.contents = '{'; });
  await page.check('#watch');
  await page.getByText(/valid UTF-8/).waitFor();
  assert.equal(await page.locator('#apply').isDisabled(), true);
  await page.evaluate(() => { window.contents = '{"sidebarWidth":310}'; });
  await page.clock.fastForward(2100);
  await page.getByText('310').waitFor();
  await page.evaluate(() => { window.delay = true; });
  await page.clock.fastForward(2100);
  await page.click('#stop');
  await page.evaluate(() => window.resume());
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.reads), 4);
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
  assert.equal(await page.locator('button:enabled,input:enabled').count(), 1);
  assert.equal(await page.locator('tbody tr').count(), 0);
});

test('leaving the page ends watching and forgets the selected file', { skip }, async t => {
  const page = await open(t);
  await page.clock.install();
  await page.click('#choose');
  await page.check('#watch');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await page.clock.fastForward(6000);
  assert.equal(await page.evaluate(() => window.reads), 2);
  assert.equal(await page.locator('#watch').isChecked(), false);
  assert.equal(await page.locator('#name').textContent(), '');
  assert.equal(await page.locator('#apply').isDisabled(), true);
});

const key = 'sidebar.appearance.v1';
const theme = { colors: ['#264653', '#2a9d8f', '#e9c46a'], texture: 'paper' };

test('reviews watched themes, preserves custom presets, reuses the imported slot and restores after reload', { skip }, async t => {
  const page = await open(t);
  await page.clock.install();
  const original = await page.evaluate(async ({ key, theme }) => {
    const { normalizeSidebarAppearance } = await import('./sidebar-appearance.js');
    const settings = normalizeSidebarAppearance({ tileGap: 11, gradients: [{ blur: 31 }] });
    fx.local[key] = settings;
    window.contents = JSON.stringify({ sidebarTheme: theme, theme: 'rose' });
    return settings;
  }, { key, theme });
  assert.equal(await page.evaluate(() => window.reads), 0);
  await page.click('#choose');
  await page.getByText('Orchard colors').waitFor();
  await page.check('#watch');
  await page.evaluate(theme => { window.contents = JSON.stringify({ sidebarTheme: { ...theme, blur: 42 }, theme: 'rose' }); }, theme);
  await page.clock.fastForward(2100);
  await page.getByText('42', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(key => fx.local[key], key), original);
  await page.evaluate(key => { fx.local[key].gradients[1].blur = 8; }, key);
  original.gradients[1].blur = 8;
  await page.click('#apply');
  await page.getByText('Glacier colors').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
  await page.click('#apply');
  await page.getByText('Changes applied.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls), [['setAppearance', { theme: 'rose' }]]);
  await page.evaluate(theme => { window.contents = JSON.stringify({ sidebarTheme: theme }); }, theme);
  await page.clock.fastForward(2100);
  await page.waitForSelector('#apply:enabled');
  await page.click('#apply');
  await page.getByText('Changes applied.').waitFor();
  const expected = structuredClone(original);
  expected.enabled = true;
  expected.selected = 2;
  Object.assign(expected.gradients[2], theme);
  assert.deepEqual(await page.evaluate(key => fx.local[key], key), expected);
  await page.reload();
  await page.click('#undo');
  await page.getByText(/Previous sidebar restored/).waitFor();
  assert.deepEqual(await page.evaluate(key => fx.local[key], key), original);
  assert.equal(await page.evaluate(() => window.reads), 0);
});

test('lost read permission stops watching and undo refuses to overwrite newer edits', { skip }, async t => {
  const page = await open(t);
  await page.clock.install();
  await page.evaluate(theme => {
    window.contents = JSON.stringify({ sidebarTheme: theme });
    const picker = window.showOpenFilePicker;
    window.showOpenFilePicker = async () => [{
      ...(await picker())[0],
      queryPermission: async ({ mode }) => mode === 'read' && !window.revoked ? 'granted' : 'denied',
    }];
  }, theme);
  await page.click('#choose');
  await page.click('#apply');
  await page.getByText('Changes applied.').waitFor();
  await page.check('#watch');
  await page.evaluate(() => { window.revoked = true; });
  await page.clock.fastForward(2200);
  await page.getByText(/access ended/).waitFor();
  assert.equal(await page.isChecked('#watch'), false);
  assert.equal(await page.locator('#name').textContent(), '');
  const reads = await page.evaluate(() => window.reads);
  await page.clock.fastForward(6000);
  assert.equal(await page.evaluate(() => window.reads), reads);
  await page.evaluate(key => { fx.local[key].rowSpace = 9; }, key);
  await page.click('#undo');
  await page.getByText(/edits were kept/).waitFor();
  assert.equal(await page.evaluate(key => fx.local[key].rowSpace, key), 9);
  assert.deepEqual(await page.evaluate(() => fx.calls), []);
});

test('a Chromium file handle drives live sidebar styling only after review and remains read-only', { skip }, async t => {
  const page = await open(t);
  const contents = JSON.stringify({ sidebarTheme: theme });
  await page.evaluate(async contents => {
    const { installSidebarAppearance } = await import('./sidebar-appearance.js');
    const sidebar = document.body.appendChild(document.createElement('aside'));
    await installSidebarAppearance({ sidebar });
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle('theme.json', { create: true });
    const writer = await file.createWritable();
    await writer.write(contents);
    await writer.close();
    window.showOpenFilePicker = async () => [file];
    window.fileContents = async () => (await file.getFile()).text();
  }, contents);
  await page.click('#choose');
  await page.waitForSelector('#apply:enabled');
  assert.equal(await page.locator('aside[data-sidebar-appearance]').count(), 0);
  assert.equal(await page.locator('td:last-child .swatches span').count(), 3);
  await page.click('#apply');
  await page.waitForSelector('aside[data-sidebar-appearance]', { state: 'attached' });
  assert.deepEqual(await page.locator('aside').evaluate(el =>
    ['start', 'middle', 'end'].map(stop => el.style.getPropertyValue('--wash-' + stop))), theme.colors);
  await page.click('#undo');
  await page.getByText(/Previous sidebar restored/).waitFor();
  await page.waitForSelector('aside[data-sidebar-appearance]', { state: 'detached' });
  assert.equal(await page.evaluate(() => window.fileContents()), contents);
});
