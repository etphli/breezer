import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { browserSuite, captureScreenshot, evidenceDir, skip } from './browser-test-utils.mjs';
import { installFixture } from './settings-browser-fixture.mjs';

const suite = browserSuite();
const evidence = evidenceDir();
async function prompt(kind = 'signed', colorScheme = 'light') {
  const page = await (await suite.browser()).newPage({ colorScheme, viewport: { width: 480, height: 620 } });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.addInitScript(kind => {
    window.messages = [];
    window.close = () => { window.closedByPrompt = true; };
    // Playwright's headless shell omits the Chrome extension namespace.
    window.chrome ??= {};
    chrome.runtime = { async sendMessage(message) {
      messages.push(message);
      if (message.type === 'agent.consent.get') return {
        program: { id: 'p', name: 'Codex', kind },
        peer: { executable: '/Applications/Codex.app/Contents/MacOS/Codex', signingId: 'com.example.codex',
          verified: kind === 'signed', teamId: 'EXAMPLE123', ancestry: [{ name: 'zsh' }, { name: 'Terminal' }] },
        label: 'Workspace assistant', scopes: ['tabs'], expiresAt: Date.now() + 60000,
      };
    } };
  }, kind);
  await page.goto(`${await suite.base()}/agent-consent.html?request=abc`);
  await page.locator('main').waitFor();
  return page;
}

async function checkReply(page, decision) {
  assert.deepEqual(await page.evaluate(() => messages), [
    { type: 'agent.consent.get', request: 'abc' },
    { type: 'agent.consent.reply', request: 'abc', decision },
  ]);
  assert.ok(await page.evaluate(() => window.closedByPrompt));
}

for (const decision of ['deny', 'once', 'timed', 'always']) {
  test(`consent sends ${decision} only after the initial and refocus delays`, { skip }, async () => {
    const page = await prompt();
    const button = page.locator(`[value="${decision}"]`);
    await page.clock.runFor(799);
    assert.ok(await button.isDisabled());
    await page.clock.runFor(1);
    assert.equal(await page.evaluate(() => document.activeElement.value), 'deny');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.clock.runFor(799);
    assert.ok(await button.isDisabled());
    await page.clock.runFor(1);
    if (decision === 'always') await captureScreenshot(page, { path: join(evidence, 'consent-light.png') });
    await button.press('Enter');
    await checkReply(page, decision);
  });
}

test('unsigned programs cannot get permanent access and Escape denies', { skip }, async () => {
  const page = await prompt('unsigned', 'dark');
  await page.clock.runFor(800);
  assert.ok(await page.locator('[value="always"]').isHidden());
  assert.ok(await page.locator('#reason').isVisible());
  await captureScreenshot(page, { path: join(evidence, 'consent-dark.png') });
  await page.keyboard.press('Escape');
  await checkReply(page, 'deny');
});

test('timeout denies once at the absolute deadline', { skip }, async () => {
  const page = await prompt();
  await page.clock.fastForward(59000);
  assert.match(await page.getByRole('timer').innerText(), /1s$/);
  await page.clock.fastForward(1000);
  await checkReply(page, 'deny');
});

for (const colorMode of ['light', 'dark']) {
  test(`Automation gates external control and revokes live grants in ${colorMode} mode`, { skip }, async () => {
    const page = await (await suite.browser()).newPage({ colorScheme: colorMode });
    await page.addInitScript(installFixture, { colorMode, theme: 'mint', initialLocal: { breezerBrowserControlEnabled: false } });
    await page.goto(`${await suite.base()}/workspace.html#/settings/privacy`);
    await page.evaluate(() => {
      chrome.runtime.sendMessage = async message => {
        if (message.type !== 'agent.revoke') return;
        const grants = fx.local.breezerAgentGrants;
        await chrome.storage.local.set({ breezerAgentGrants: message.all ? [] : grants.filter(g => g.id !== message.id) });
        return { ok: true };
      };
    });
    const input = page.locator('#agent-enabled');
    await page.locator('#agent-empty').waitFor();
    assert.ok(await input.isDisabled());
    assert.ok(await page.locator('#agent-gate').isVisible());
    await page.locator('#automation-enabled').check();
    await page.waitForFunction(() => !document.querySelector('#agent-enabled').disabled);
    assert.equal(await input.isChecked(), false);
    await input.check();
    assert.equal(await page.evaluate(() => fx.local.breezerAgentControlEnabled), true);
    await page.evaluate(() => chrome.storage.local.set({ breezerAgentGrants: [
      { id: '1', program: { name: 'Codex' }, mode: 'timed', expires: Date.now() + 1200000, created: Date.now() },
      { id: '2', program: { name: 'Claude Code' }, mode: 'always', expires: null, created: Date.now() },
    ] }));
    const revoke = page.getByRole('button', { name: 'Revoke Codex' });
    await revoke.waitFor();
    await captureScreenshot(page.locator('section[aria-labelledby="automation-heading"]'), { path: join(evidence, `settings-${colorMode}.png`) });
    await revoke.click();
    await revoke.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => fx.local.breezerAgentGrants.map(g => g.id)), ['2']);
    await page.locator('#agent-revoke-all').click();
    await page.locator('#agent-empty').waitFor();
    assert.deepEqual(await page.evaluate(() => fx.local.breezerAgentGrants), []);
  });
}
