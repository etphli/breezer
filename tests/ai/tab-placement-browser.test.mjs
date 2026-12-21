import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture } from './settings-browser-fixture.mjs';

const suite = browserSuite();

test('close successor offers the tab above and persists the choice', { skip }, async () => {
  const context = await (await suite.browser()).newContext({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 });
  await context.addInitScript(installFixture, {});
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto(`${await suite.base()}/workspace.html#/settings/general`);
  const group = page.getByRole('radiogroup', { name: 'After closing a tab' });
  await group.getByRole('radio', { name: 'Tab below' }).waitFor();
  await group.getByRole('radio', { name: 'Tab above' }).click();
  await page.waitForFunction(() => JSON.stringify(fx.local).includes('"closeSuccessor":"above"'));
  assert.equal(await group.getByRole('radio', { name: 'Tab above' }).getAttribute('aria-checked'), 'true');
  await group.scrollIntoViewIfNeeded();
  await captureScreenshot(page.locator('section[aria-labelledby="tabs-heading"]'), { path: join(evidenceDir(), 'tab-close-successor-above.png') });
  assert.deepEqual(errors, []);
  await context.close();
});
