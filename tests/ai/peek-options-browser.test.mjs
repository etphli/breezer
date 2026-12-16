import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();

test('Organize tabs persists pinned Peek across sidebar reloads, including closed folders', { skip }, async () => {
  const initial = seed();
  initial.local['workspace.v1'].spaces[0].pinned[0].open = false;
  const page = await (await suite.browser()).newPage({ viewport: { width: 235, height: 700 } });
  page.setDefaultTimeout(4500);
  const errors = collectErrors(page);
  await page.addInitScript({ content: `
    (${installFixture})({ seed: ${JSON.stringify(initial)}, bridge: true });
    chrome.breezerPrivate.setPeekSources = async ids => fx.calls.push(['peek', ids]);
  ` });
  const toggle = async name => {
    await page.getByRole('button', { name: 'Organize tabs' }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const expectSources = async expected => {
    await page.waitForFunction(ids => fx.calls.filter(([name]) => name === 'peek').at(-1)?.[1].join() === ids.join(), expected);
  };
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await expectSources([8]);
  await toggle('Enable Peek for pinned tabs');
  await expectSources([1, 2, 8]);
  await page.reload();
  await expectSources([1, 2, 8]);
  await toggle('Disable Peek for pinned tabs');
  await expectSources([8]);
  assert.deepEqual(errors, []);
});
