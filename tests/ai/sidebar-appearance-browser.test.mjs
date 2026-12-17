import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';
import { appearanceKey } from '../../features/ai/extension/sidebar-appearance.js';

const suite = browserSuite();

async function fixture(width, colorScheme = 'light') {
  const page = await (await suite.browser()).newPage({
    viewport: { width, height: 820 }, colorScheme, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(4000);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  return page;
}

test('live gradient, textures and independent preset edits persist only on save', { skip }, async () => {
  const page = await fixture(960);
  const errors = collectErrors(page);
  const base = await suite.base();
  await page.goto(base + '/sidebar-appearance.html');
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.isChecked('#enabled'), false);
  await page.check('#enabled');
  await page.fill('#start', '#151515');
  await page.selectOption('#preset', 'Orchard');
  await page.fill('#middle', '#000000');
  await page.click('#reset');
  assert.equal(await page.inputValue('#middle'), '#ffe68d');
  await page.selectOption('#preset', 'Estuary');
  assert.equal(await page.inputValue('#start'), '#151515');
  const grains = new Set();
  for (const texture of ['fine', 'coarse', 'linen', 'paper']) {
    await page.selectOption('#texture', texture);
    const grain = await page.locator('#sidebar').evaluate(el => getComputedStyle(el, '::after').backgroundImage);
    assert.ok(grain.startsWith('url("data:image/png'));
    grains.add(grain);
  }
  assert.equal(grains.size, 4);
  await page.getByRole('slider', { name: 'Intensity', exact: true }).press('End');
  await page.locator('#blur').press('Home');
  await page.locator('#tileGap').press('End');
  await page.locator('#rowSpace').press('End');
  await page.getByRole('img', { name: /#151515.*100% intensity.*0 px blur.*paper.*12 px.*12 px/ }).waitFor();
  assert.equal(await page.evaluate(key => fx.local[key], appearanceKey), undefined);
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-appearance.png', fullPage: true });
  await page.click('[type=submit]');
  await page.getByText('Saved on this device.').waitFor();
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.inputValue('#start'), '#151515');
  assert.equal(await page.inputValue('#texture'), 'paper');
  assert.equal(await page.isChecked('#enabled'), true);
  await page.goto(base + '/workspace.html#/sidebar?w=7');
  await page.locator('#today .row').first().waitFor();
  await page.locator('#sidebar[data-sidebar-appearance]').waitFor();
  await page.setViewportSize({ width: 260, height: 820 });
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-appearance-workspace.png' });
  const layout = () => page.evaluate(() => [
    getComputedStyle(document.querySelector('#favorites')).gap,
    getComputedStyle(document.querySelector('#today .row')).height,
    getComputedStyle(document.querySelector('#sidebar'), '::before').backgroundImage,
  ]);
  const [gap, height, gradient] = await layout();
  assert.equal(gap, '12px');
  assert.equal(height, '42px');
  assert.match(gradient, /rgb\(21, 21, 21\)/);
  await page.setViewportSize({ width: 88, height: 720 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 88);
  await page.evaluate(async key => {
    await chrome.storage.local.set({ [key]: { ...fx.local[key], enabled: false } });
  }, appearanceKey);
  await page.locator('#sidebar:not([data-sidebar-appearance])').waitFor();
  assert.deepEqual(await layout(), ['6px', '34px', 'none']);
  assert.deepEqual(errors, []);
});

test('narrow dark editor respects reduced motion and keeps drafts after a storage failure', { skip }, async () => {
  const page = await fixture(320, 'dark');
  const errors = collectErrors(page);
  await page.goto(await suite.base() + '/sidebar-appearance.html');
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.equal(await page.locator('html').getAttribute('data-scheme'), 'dark');
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await page.check('#enabled');
  await page.selectOption('#preset', 'Rain');
  await captureScreenshot(page, { path: evidenceDir() + '/sidebar-appearance-narrow.png', fullPage: true });
  await page.evaluate(() => { chrome.storage.local.set = async () => { throw new Error('Unavailable'); }; });
  await page.click('[type=submit]');
  await page.getByText(/Couldn’t save/).waitFor();
  assert.equal(await page.inputValue('#preset'), 'Rain');
  assert.equal(await page.isEnabled('#enabled'), true);
  assert.deepEqual(errors, []);
});

test('without local opt-in the sidebar keeps the browser canvas and existing spacing', { skip }, async () => {
  const page = await fixture(260);
  const errors = collectErrors(page);
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('#today .row').first().waitFor();
  const sidebar = page.locator('#sidebar');
  const initial = await sidebar.evaluate(el => {
    el.style.setProperty('--native-toolbar-background', '#eeddaa');
    return [el.hasAttribute('data-sidebar-appearance'), getComputedStyle(el).backgroundColor];
  });
  assert.deepEqual(initial, [false, 'rgb(238, 221, 170)']);
  await page.evaluate(key => chrome.storage.local.set({ [key]: { enabled: true } }), appearanceKey);
  await page.locator('#sidebar[data-sidebar-appearance]').waitFor();
  await page.evaluate(key => chrome.storage.local.remove(key), appearanceKey);
  await page.locator('#sidebar:not([data-sidebar-appearance])').waitFor();
  assert.equal(await sidebar.evaluate(el => getComputedStyle(el).backgroundColor), initial[1]);
  assert.deepEqual(errors, []);
});
