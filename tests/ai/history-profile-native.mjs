// Run with a packaged Breezer executable. Both profiles live in one disposable root.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { captureScreenshot, evidenceDir } from './browser-test-utils.mjs';

const executablePath = resolve(process.argv[2]);
const root = await mkdtemp(join(tmpdir(), 'breezer-closed-'));
const history = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/history-view.html';
const origin = 'https://history.test/';
const profiles = ['Work', 'Personal'];

async function checkProfile(name, restart) {
  const context = await chromium.launchPersistentContext(root, {
    executablePath, headless: true, viewport: { width: 800, height: 520 },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--profile-directory=' + (name === 'Work' ? 'Default' : 'Profile 1')],
  });
  try {
    context.setDefaultTimeout(10000);
    await context.route(/^https?:/, route => {
      if (!route.request().url().startsWith(origin)) return route.abort();
      const title = new URL(route.request().url()).pathname.slice(1).replace('/', ' ');
      return route.fulfill({ contentType: 'text/html', body: '<title>' + title + '</title>' });
    });
    const page = await context.newPage();
    await page.goto(history);
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '1.4.1');
    await page.locator('#allow').waitFor();
    const base = origin + name + '/';
    const older = base + 'Notes', newer = base + 'Calendar';
    const sessions = () => page.evaluate(async () => (await chrome.sessions.getRecentlyClosed())
      .flatMap(({ tab }) => tab?.url.startsWith('https://') ? [tab.url] : []));
    if (!restart) {
      await page.click('#closed');
      await page.getByText('No recently closed web tabs.').waitFor();
      assert.deepEqual(await sessions(), []);
      for (const url of [older, newer]) {
        const tab = await context.newPage();
        // Keep a previous navigation so a fresh tab opened at the URL cannot pass as a restore.
        await tab.goto(history);
        await tab.goto(url);
        assert.equal(await tab.title(), url.split('/').slice(-2).join(' '));
        await tab.close();
      }
      await page.bringToFront();
      await page.click('#visited');
    }
    await page.click('#closed');
    await page.getByRole('button', { name: 'Restore ' + name + ' Notes' }).waitFor();
    assert.deepEqual(await sessions(), [newer, older]);
    const entries = page.locator('.entry small');
    assert.deepEqual(await entries.allTextContents(), [newer, older]);
    if (restart) {
      await captureScreenshot(page, { path: join(evidenceDir(), 'closed-' + name + '.png') });
      // Restore the older session. A blind restore of the latest tab would pick Calendar.
      await page.fill('#query', 'NOTES');
      await page.getByRole('button', { name: 'Restore ' + name + ' Notes' }).waitFor();
      assert.deepEqual(await entries.allTextContents(), [older]);
      await page.locator('#query').press('ArrowDown');
      assert.equal(await page.locator('.entry:focus').getAttribute('title'), older);
      await page.keyboard.press('Enter');
      await page.waitForFunction(async url => (await chrome.tabs.query({ currentWindow: true, active: true }))
        .some(tab => tab.url === url && tab.status === 'complete'), older);
      assert.deepEqual(await sessions(), [newer]);
      await page.evaluate(async () => {
        const [restored] = await chrome.tabs.query({ currentWindow: true, active: true });
        await chrome.tabs.goBack(restored.id);
      });
      await page.waitForFunction(async url => (await chrome.tabs.query({ currentWindow: true, active: true }))
        .some(tab => tab.url === url && tab.status === 'complete'), history);
      await page.bringToFront();
      await page.getByText('No matches. Try another search.').waitFor();
      await page.fill('#query', '');
      await page.getByRole('button', { name: 'Restore ' + name + ' Calendar' }).waitFor();
      assert.deepEqual(await entries.allTextContents(), [newer]);
      await captureScreenshot(page, { path: join(evidenceDir(), 'restored-' + name + '.png') });
    }
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['history'] })), false);
    console.log('PASS', name, restart ? 'isolated after restart, searched and restored older session by keyboard' :
      'empty profile, two local sessions in newest-first order');
  } finally {
    await context.close();
  }
}

try {
  for (const profile of profiles) await checkProfile(profile, false);
  for (const profile of profiles) await checkProfile(profile, true);
} finally {
  await rm(root, { recursive: true, force: true });
}
