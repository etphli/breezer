import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

import { installFixture as installSettings } from './settings-browser-fixture.mjs';

const suite = browserSuite();

test('Browser tools lets users opt in and turn background checking back off', { skip }, async t => {
  const page = await (await suite.browser()).newPage();
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript({ content: `(${installSettings.toString()})({colorMode:'light',theme:'mint'});
    chrome.alarms = { onAlarm: {} };
    chrome.breezerPrivate.getTabCpu = async () => [];` });
  await page.goto(await suite.base() + '/workspace.html#/settings/browser');
  const checkbox = page.getByRole('checkbox', { name: /high background CPU/ });
  assert.equal(await checkbox.isChecked(), false);
  for (const value of [true, false]) {
    await checkbox.click();
    const saved = await page.evaluate(async () => (await chrome.storage.local.get('breezer.tabCost.enabled'))['breezer.tabCost.enabled']);
    assert.equal(saved, value);
  }
});

test('sidebar offers local CPU actions and rechecks the renderer on sleep', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 230, height: 680 } });
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.addInitScript(() => {
    const install = () => {
      window.chrome.alarms = { onAlarm: {} };
      window.chrome.breezerPrivate.getTabCpu = async () => [{ tabId: 4, intervalId: window.interval }];
      window.chrome.tabs.discard = async id => { window.discarded = id; return { discarded: true }; };
      window.interval = 'first';
    };
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') install();
    });
  });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('.folder').first().waitFor();
  const warn = () => page.evaluate(async () => {
    await chrome.storage.session.set({ 'breezer.tabCost.samples': { at: Date.now(), rows: [
      { tabId: 4, intervalId: 'first', windowId: 7, streak: 3, percent: 49 },
    ] } });
  });
  const notice = page.locator('.tab-cost-warning');
  await warn();
  assert.equal(await notice.count(), 0);
  await page.evaluate(() => chrome.storage.local.set({ 'breezer.tabCost.enabled': true }));
  await notice.waitFor();
  assert.match(await notice.textContent(), /docs.breezer.dev.*49%/);
  assert.equal(await notice.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.evaluate(() => { window.interval = 'replaced'; });
  await notice.getByText('Sleep', { exact: true }).click();
  await notice.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.discarded), undefined);
  await page.evaluate(() => { window.interval = 'first'; });
  await warn();
  await notice.getByText('Keep running').click();
  await page.waitForFunction(async () => (await chrome.storage.session.get('breezer.tabCost.keep'))['breezer.tabCost.keep']?.includes(4));
  await page.evaluate(() => chrome.storage.session.remove('breezer.tabCost.keep'));
  await warn();
  await notice.getByText('Disable warnings').click();
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('breezer.tabCost.enabled'))['breezer.tabCost.enabled']), false);
  assert.equal(await page.evaluate(() => window.discarded), undefined);
});
