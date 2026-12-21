import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stage } from './optional-ai-fixture.mjs';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture } from './settings-browser-fixture.mjs';
import { CONNECTED, NOW, installFixture as installNewTab } from './newtab-browser-fixture.mjs';

const staged = stage();
const suite = browserSuite({ root: staged.root });
after(staged.dispose);
const { component } = await import(pathToFileURL(join(staged.directory, 'host/assistant.mjs')));
const key = 'breezer.assistant.component.v1';

async function open(route, local = {}) {
  const context = await (await suite.browser()).newContext({ reducedMotion: 'reduce', viewport: { width: 1140, height: 760 } });
  await context.addInitScript(installFixture, { initialLocal: local, theme: 'mint', colorMode: 'light' });
  await context.addInitScript(({ key, bundle }) => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      const native = chrome.runtime.sendNativeMessage;
      chrome.runtime.sendMessage = async () => Boolean(fx.local[key]);
      chrome.runtime.sendNativeMessage = async (host, message) => {
        if (message.type !== 'assistant-package') return native(host, message);
        fx.packages = (fx.packages || 0) + 1;
        if (fx.hold) await new Promise(resolve => { fx.release = resolve; });
        return fx.corrupt ? { ...bundle, payload: 'damaged' } : bundle;
      };
    });
  }, { key, bundle: component() });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = collectErrors(page);
  await page.goto((await suite.base()) + '/workspace.html#/' + route);
  return { page, errors };
}

test('setup offers an offline installation, cancellation, integrity failure and retry', { skip }, async () => {
  const { page, errors } = await open('welcome', { 'breezer.setup.v1': { step: 'assistant' } });
  const install = page.locator('#wl-install button');
  await install.waitFor();
  assert.equal(await page.locator('#wl-next').innerText(), 'Continue without AI');
  await captureScreenshot(page, { path: join(evidenceDir(), 'optional-ai.png') });
  await page.context().setOffline(true);
  await page.evaluate(() => { fx.hold = true; });
  await install.click();
  await page.waitForFunction(() => fx.release);
  assert.ok(await page.locator('#wl-next').isDisabled());
  await install.click();
  await page.evaluate(() => { fx.release(); fx.hold = false; fx.corrupt = true; });
  await install.click();
  await page.getByText(/Couldn’t verify/).waitFor();
  assert.equal(await page.evaluate(key => fx.local[key], key), undefined);
  await page.evaluate(() => { fx.corrupt = false; });
  await install.click();
  await page.getByText('Breezer AI is installed', { exact: true }).first().waitFor();
  assert.equal(await page.evaluate(key => fx.local[key].payload, key), component().payload);
  await page.locator('#wl-next').click();
  await page.locator('#wl-organato-later').click();
  for (let i = 0; i < 3; i++) await page.locator('#wl-next').click();
  assert.match(await page.locator('#wl-h-tour').innerText(), /Breezer AI/);
  assert.deepEqual(errors, []);
});

test('Continue without AI finishes the regular tour without installing or saving a name', { skip }, async () => {
  const { page, errors } = await open('welcome', {
    'breezer.setup.v1': { step: 'assistant' }, 'breezer.releaseNotesSeen': '1.4.0',
  });
  await page.getByRole('button', { name: 'Continue without AI' }).click();
  await page.locator('#wl-organato-later').click();
  for (let i = 0; i < 3; i++) {
    assert.doesNotMatch(await page.locator('#wl-h-tour').innerText(), /AI|assistant/i);
    await page.locator('#wl-next').click();
  }
  await page.locator('#wl-h-done').waitFor();
  assert.doesNotMatch(await page.locator('#wl-summary').innerText(), /Breezer AI/);
  await page.locator('#wl-next').click();
  await page.waitForFunction(() => fx.local['breezer.setup.v1']?.completed);
  assert.deepEqual(await page.evaluate(key => [fx.packages, fx.local[key], fx.local.breezerProfile], key),
    [undefined, undefined, undefined]);
  assert.deepEqual(errors, []);
});

test('skip leaves no assistant, Settings installs later and restores model controls', { skip }, async () => {
  const { page, errors } = await open('welcome');
  await page.locator('#wl-start').click();
  await page.waitForFunction(() => fx.local['breezer.setup.v1']?.skipped);
  assert.equal(await page.evaluate(() => fx.packages), undefined);
  await page.goto((await suite.base()) + '/workspace.html#/settings/assistant');
  await page.locator('#assistant-install button').waitFor();
  assert.ok(await page.locator('#default-ai-model').isHidden());
  assert.equal(await page.evaluate(() => fx.calls.some(call => call[0] === 'sendNativeMessage')), false);
  await captureScreenshot(page, { path: join(evidenceDir(), 'optional-ai-settings.png') });
  await page.locator('#assistant-install button').click();
  await page.locator('#default-ai-model').waitFor();
  await page.waitForFunction(() => fx.calls.some(call => call[2]?.type === 'init'));
  assert.equal(await page.evaluate(key => fx.local[key].payload, key), component().payload);
  assert.deepEqual(errors, []);
});

test('Assistant settings can clear chats without a working component', { skip }, async () => {
  const { page, errors } = await open('settings/assistant', {
    [key]: { sha256: 'old' }, breezerChats: { version: 1, chats: [{ title: 'previous' }] },
  });
  await page.locator('#assistant-install button.primary').waitFor();
  const clear = page.locator('#clear-saved-chats');
  await clear.click();
  await clear.click();
  await page.waitForFunction(() => !fx.local.breezerChats.chats.length);
  assert.equal(await page.evaluate(() => fx.packages), undefined);
  assert.deepEqual(errors, []);
});

test('New Tab keeps search, sites and Organato and follows installation live', { skip }, async () => {
  const context = await (await suite.browser()).newContext({ reducedMotion: 'reduce' });
  await context.addInitScript(installNewTab, { view: CONNECTED });
  await context.addInitScript(() => document.addEventListener('readystatechange', () => {
    if (document.readyState === 'interactive') chrome.tabs.update = async () => {};
  }));
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.clock.setFixedTime(NOW);
  await page.goto((await suite.base()) + '/newtab.html');
  await page.locator('#organato[data-state="ready"]').waitFor();
  await page.evaluate(bundle => { chrome.runtime.sendNativeMessage = async () => bundle; }, component());
  const input = page.locator('#composer-input');
  await input.press('Tab');
  assert.ok(await page.locator('#composer-modes').isHidden());
  assert.ok(await page.locator('#recent-chats').isHidden());
  assert.ok(await page.locator('.site-name').count());
  assert.equal(await page.evaluate(() => fx.requests.some(r => r.name === 'breezer-ask')), false);
  await input.focus();
  await captureScreenshot(page, { path: join(evidenceDir(), 'optional-ai-search.png') });
  await page.evaluate(() => { chrome.search = { query: async ({ text }) => { fx.searched = text; } }; });
  await input.fill('weather in Melbourne');
  await input.press('Enter');
  await page.waitForFunction(() => fx.searched === 'weather in Melbourne');
  await page.evaluate(async () => {
    const { installAssistant } = await import('./assistant-component.js');
    await installAssistant(chrome);
  });
  await page.locator('#composer-modes').waitFor({ timeout: 4000 });
  assert.deepEqual(errors, []);
});
