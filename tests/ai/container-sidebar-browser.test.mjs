import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture, seed } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
test('packaged sidebar mounts the account picker and keeps narrow layouts usable', { skip }, async t => {
  const page = await (await suite.browser()).newPage({ viewport: { width: 245, height: 720 } });
  const errors = collectErrors(page);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(6000);
  await page.addInitScript(installFixture, { seed: seed(), bridge: true });
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      Object.assign(chrome.breezerPrivate, {
        getTabContainer(done) {
          done({ tabId: 3, documentId: 'doc-3', containerId: '', url: 'https://example.test/?token=synthetic' });
        },
        openTabContainer(...args) {
          const done = args.pop();
          window.opened = args;
          done();
        },
      });
    });
  });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  const button = page.locator('#tab-containers');
  // Off until someone asks for it in Settings, and hidden again when turned off.
  await button.waitFor({ state: 'attached' });
  const show = tabContainers => page.evaluate(value =>
    chrome.storage.local.set({ breezerExperiments: { tabContainers: value } }), tabContainers);
  assert.equal(await button.isVisible(), false);
  await show(true);
  await button.waitFor();
  await show(false);
  await button.waitFor({ state: 'hidden' });
  await show(true);
  await button.focus();
  await page.keyboard.press('Enter');
  const name = page.getByRole('textbox', { name: 'Container name' });
  await name.fill('Work');
  await name.press('Enter');
  await page.getByText('Destination · Work').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Move this tab' }).isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Open a copy' }).isDisabled());
  assert.ok(await page.getByRole('checkbox', { name: /include the query/i }).isVisible());
  await captureScreenshot(page, { path: evidenceDir() + '/container-picker.png' });
  const dialog = page.locator('#container-editor');
  for (const width of [245, 190]) {
    await page.setViewportSize({ width, height: 600 });
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await page.getByRole('button', { name: 'New blank tab' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const [id, ...args] = await page.evaluate(() => window.opened);
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(args, ['blank', 3, 'doc-3', '']);
  await page.setViewportSize({ width: 90, height: 550 });
  assert.equal(await button.getAttribute('aria-label'), 'Tab containers · Regular tabs');
  assert.ok(await button.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
});
