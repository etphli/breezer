import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { installFixture } from './settings-browser-fixture.mjs';

const suite = browserSuite();
const key = 'helium.browser.vertical_right_aligned';

test('Layout exposes sidebar placement only for the native boolean preference', { skip }, async () => {
  const browser = await suite.browser();
  const context = await browser.newContext();
  await context.addInitScript(installFixture, { colorMode: 'light', theme: 'mint', browserPreferences: true });
  const page = await context.newPage();
  await page.goto(`${await suite.base()}/workspace.html#/settings`);
  page.setDefaultTimeout(4000);
  const openLayout = async () => {
    await page.getByRole('link', { name: 'Layout', exact: true }).click();
    await page.locator('#layout-preview').waitFor();
  };
  const sidebar = page.getByRole('combobox', { name: 'Sidebar position' });
  await openLayout();
  assert.equal(await sidebar.count(), 0);

  const loadPref = async pref => {
    await page.evaluate(({ key, pref }) => {
      fx.nativePrefs[key] = pref;
      fx.setNativePref(key, pref.value);
    }, { key, pref });
    await page.reload();
    await openLayout();
  };
  await loadPref({ type: 'NUMBER', value: 1 });
  assert.equal(await sidebar.count(), 0);
  await loadPref({ type: 'BOOLEAN', value: false });
  const rightAligned = () => page.evaluate(() =>
    document.querySelector('.layout-preview-tabs').getBoundingClientRect().left >
    document.querySelector('.layout-preview-content').getBoundingClientRect().left);
  assert.equal(await sidebar.inputValue(), 'left');
  assert.equal(await rightAligned(), false);
  await sidebar.selectOption('right');
  assert.equal(await page.evaluate(key => fx.nativePrefs[key].value, key), true);
  assert.ok(await rightAligned());
  await page.reload();
  await openLayout();
  assert.equal(await sidebar.inputValue(), 'right');
  await captureScreenshot(page.locator('[data-page="layout"]'), { path: evidenceDir() + '/sidebar-position.png' });
  await sidebar.selectOption('left');
  assert.equal(await page.evaluate(key => fx.nativePrefs[key].value, key), false);
  await page.evaluate(key => fx.setNativePref(key, true), key);
  assert.equal(await sidebar.inputValue(), 'right');
  await page.evaluate(key => { fx.failPreference = key; }, key);
  await sidebar.selectOption('left');
  await page.getByText('Couldn’t save this setting.').waitFor();
  assert.equal(await sidebar.inputValue(), 'right');
  assert.ok(await rightAligned());
  await loadPref({ type: 'BOOLEAN', value: true, enforcement: 'ENFORCED' });
  assert.equal(await sidebar.isDisabled(), true);
});
