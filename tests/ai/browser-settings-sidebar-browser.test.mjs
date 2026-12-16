import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, skip } from './browser-test-utils.mjs';
import { installFixture } from './settings-browser-fixture.mjs';

const suite = browserSuite();
const key = 'helium.browser.vertical_right_aligned';

test('Browser tools exposes sidebar placement only for the native boolean preference', { skip }, async () => {
  const browser = await suite.browser();
  const context = await browser.newContext();
  await context.addInitScript(installFixture, { colorMode: 'light', theme: 'mint', browserPreferences: true });
  const page = await context.newPage();
  await page.goto(`${await suite.base()}/workspace.html#/settings`);
  const openTools = async () => {
    await page.getByRole('link', { name: 'Browser tools', exact: true }).click();
    await page.getByRole('combobox', { name: 'Default page zoom' }).waitFor();
  };
  const sidebar = page.getByRole('checkbox', { name: /Show sidebar on the right/ });
  await openTools();
  assert.equal(await sidebar.count(), 0);

  const loadPref = async pref => {
    await page.evaluate(({ key, pref }) => {
      fx.nativePrefs[key] = pref;
      fx.setNativePref(key, pref.value);
    }, { key, pref });
    await page.reload();
    await openTools();
  };
  await loadPref({ type: 'NUMBER', value: 1 });
  assert.equal(await sidebar.count(), 0);
  await loadPref({ type: 'BOOLEAN', value: false });
  await sidebar.waitFor({ timeout: 3000 });
  assert.equal(await sidebar.isChecked(), false);
  await sidebar.check();
  assert.equal(await page.evaluate(key => fx.nativePrefs[key].value, key), true);
  await page.reload();
  await openTools();
  assert.equal(await sidebar.isChecked(), true);
  await sidebar.uncheck();
  assert.equal(await page.evaluate(key => fx.nativePrefs[key].value, key), false);
  await page.evaluate(key => fx.setNativePref(key, true), key);
  assert.equal(await sidebar.isChecked(), true);
  await loadPref({ type: 'BOOLEAN', value: true, enforcement: 'ENFORCED' });
  assert.equal(await sidebar.isDisabled(), true);
});
