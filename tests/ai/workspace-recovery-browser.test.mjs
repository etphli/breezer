import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
test('an open sidebar repairs damaged storage without painting a replacement workspace', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 250, height: 700 } });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('[data-key="e:e-linear"]').waitFor();
  await page.evaluate(async () => {
    const container = document.querySelector('#pinned');
    window.lostPin = false;
    new MutationObserver(() => {
      if (!container.querySelector('[data-key="e:e-linear"]:not(.leaving)')) window.lostPin = true;
    }).observe(container, { childList: true, attributes: true, subtree: true });
    await chrome.storage.local.set({ 'workspace.v1': 'unreadable' });
  });
  await page.waitForFunction(() => fx.local['workspace.damaged.v1'] === 'unreadable' || window.lostPin,
    undefined, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.lostPin), false);
  await page.waitForFunction(() => fx.local['workspace.v1'].spaces?.[0]?.name === 'Work', undefined, { timeout: 3000 });
  assert.equal(await page.evaluate(() => fx.local['workspace.damaged.v1']), 'unreadable');
});
