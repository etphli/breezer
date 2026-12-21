import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, collectErrors, executablePath, extensionRoot, skip } from './browser-test-utils.mjs';

test('shortcut settings read real extension commands and refresh after editing', { skip, timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'breezer-keys-'));
  let context;
  t.after(async () => {
    await context?.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (const file of ['shortcut-guide.html', 'shortcut-guide.css', 'shortcut-guide.js',
    'shortcut-guide-page.js', 'assistant-build.js', 'assistant-component.js', 'numbered-slots.js', 'link-routing.css', 'platform.js']) {
    await copyFile(join(extensionRoot, file), join(dir, file));
  }
  const { commands } = JSON.parse(await readFile(join(extensionRoot, 'manifest.json')));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Shortcut fixture', version: '1', commands,
  }));
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', executablePath, headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'], viewport: { width: 340, height: 800 },
  });
  context.setDefaultTimeout(4000);
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: dir });
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto('chrome-extension://' + id + '/shortcut-guide.html');
  await page.locator('#extension dt').first().waitFor();
  assert.equal(await page.locator('#extension dt').count(), Object.keys(commands).length);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('summary').click();
  await page.locator('#slots select').first().selectOption('8');
  assert.equal(await page.locator('#slots select').last().inputValue(), '1');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.reload();
  await page.locator('#extension dt').first().waitFor();
  assert.equal(await page.locator('#slots select').first().inputValue(), '8');
  await page.locator('summary').click();
  await page.click('#reset-slots');
  assert.equal(await page.locator('#slots select').first().inputValue(), '1');
  await page.selectOption('.filters select', 'unassigned');
  await page.getByText('Translate page', { exact: true }).waitFor();
  const opened = context.waitForEvent('page');
  await page.click('#edit');
  const editor = await opened;
  await editor.waitForURL('chrome://extensions/shortcuts');
  await editor.close();

  // Simulate a conflicting assignment that Chromium may refuse to save.
  await page.evaluate(() => {
    chrome.commands.getAll = async () => [{ name: 'translate-page', description: 'Translate page', shortcut: 'Command+8' }];
    window.dispatchEvent(new Event('focus'));
  });
  await page.selectOption('.filters select', 'conflicts');
  await page.fill('input', 'translate');
  await page.getByText('Also used by Open saved slot 8').waitFor();
  await page.fill('input', '⌘8');
  assert.equal(await page.locator('dt').count(), 2);
  await page.evaluate(() => {
    chrome.commands.getAll = async () => { throw Error('Unavailable'); };
    window.dispatchEvent(new Event('focus'));
  });
  await page.getByText(/Current assignments unavailable/).waitFor();
  assert.equal(await page.locator('dt').count(), 0);
  assert.deepEqual(errors, []);
});
