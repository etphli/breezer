import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

test('switch away, move the live favorite to Today, then reopen its saved address', { skip }, async () => {
  const initial = seed();
  initial.tabs.find(tab => tab.id === 8).url += '/draft';
  const page = await (await suite.browser()).newPage({ viewport: { width: 285, height: 750 } });
  page.setDefaultTimeout(4500);
  const errors = collectErrors(page);
  await page.addInitScript(installFixture, { seed: initial, bridge: true, splitView: true });
  await page.goto(`${await suite.base()}/workspace.html#/sidebar?w=7`);
  const tile = page.locator('#favorites .tile').first();
  const choose = async name => {
    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await tile.click();
  await choose('Switch away and keep open');
  await page.waitForFunction(() => !fx.tabs.find(t => t.id === 8).active);
  await choose('Move live tab to Today');
  await page.waitForFunction(() => !fx.local['workspace.members.v1'].tabs[8].e);
  await tile.click();
  await page.waitForFunction(() => fx.tabs.length === 9);
  const tabs = await page.evaluate(() => fx.tabs);
  const original = tabs.find(t => t.id === 8);
  assert.equal(original.url, 'https://calendar.example.com/week/draft');
  assert.equal(original.pinned, false);
  assert.equal(tabs.find(t => t.active).url, 'https://calendar.example.com/week');
  assert.deepEqual(errors, []);
});
