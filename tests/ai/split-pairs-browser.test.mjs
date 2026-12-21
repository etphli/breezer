import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
const key = 'workspace.splitPairs.v1';

test('save a named split locally, reopen on demand, retry a rejected gesture and remove safely', { skip }, async () => {
  const initial = seed();
  initial.tabs[2].splitViewId = initial.tabs[3].splitViewId = 0;
  const urls = initial.tabs.slice(2, 4).map(tab => tab.url);
  const page = await (await suite.browser()).newPage({ viewport: { width: 255, height: 720 } });
  page.setDefaultTimeout(5000);
  const errors = collectErrors(page);
  await page.addInitScript(installFixture, { seed: initial, bridge: true, splitView: true });
  await page.addInitScript(() => {
    chrome.breezerPrivate.createSplitView = async (first, second) => {
      fx.calls.push(['createSplitView', first, second]);
      if (!fx.retry) { fx.retry = true; throw new Error('Gesture expired'); }
      for (const tab of fx.tabs.filter(t => t.id === first || t.id === second)) tab.splitViewId = 1;
    };
  });
  await page.goto(`${await suite.base()}/workspace.html#/sidebar?w=7`);
  const choose = name => page.getByRole('menuitem', { name, exact: true }).click();
  const open = async () => {
    await page.locator('#organize-tabs').click();
    await choose('Saved splits…');
  };
  await open();
  page.once('dialog', dialog => dialog.accept('Review'));
  await choose('Save current split…');
  await page.waitForFunction(key => fx.local[key]?.length === 1, key);
  assert.deepEqual(await page.evaluate(key => fx.local[key][0].urls, key), urls);
  await page.reload();
  await open();
  assert.equal(await page.evaluate(() => fx.tabs.length), 8);
  await choose('Review');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.waitForFunction(() => fx.tabs.filter(tab => tab.splitViewId === 1).length === 2);
  // The bridge fixture emits no update or move events for a split.
  await page.locator('#today .row[data-pane]').nth(3).waitFor();
  assert.deepEqual(await page.evaluate(() => fx.tabs.slice(-2).map(t => t.url)), urls);
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => /SplitView/.test(name))),
    [['createSplitView', 9, 10], ['createSplitView', 9, 10]]);
  for (const cancel of [true, false]) {
    await open();
    await choose('Remove a saved split…');
    page.once('dialog', dialog => cancel ? dialog.dismiss() : dialog.accept());
    await choose('Review');
    await page.waitForFunction(({ key, count }) => fx.local[key].length === count, { key, count: Number(cancel) });
  }
  assert.equal(await page.evaluate(() => fx.tabs.length), 10);
  assert.deepEqual(errors, []);
});
