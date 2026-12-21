// Run against the packaged desktop browser, with two empty user data roots.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const executablePath = resolve(process.argv[2]);
const root = await mkdtemp(join(tmpdir(), 'breezer-archive-'));
const origin = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/';
async function inProfile(name, run) {
  const context = await chromium.launchPersistentContext(join(root, name), {
    executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    const page = await context.newPage();
    await page.goto(origin + 'history-view.html');
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '1.4.1');
    await page.click('#imported');
    await run(page);
    assert.equal(await page.evaluate(() => chrome.permissions.contains({ permissions: ['history'] })), false);
  } finally {
    await context.close();
  }
}
try {
  await inProfile('first', async page => {
    await page.getByText('No imported visits yet.').waitFor();
    const visits = Array.from({ length: 100000 }, (_, i) => ({
      url: 'https://old.test/' + i, title: 'Record ' + i, time_usec: Date.UTC(2017, 0, 1) * 1000 + i,
    }));
    const file = { name: 'BrowserHistory.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ 'Browser History': visits })) };
    await page.setInputFiles('#file', file);
    await page.getByText(/100000 new visits/).waitFor();
    assert.equal(await page.locator('.entry').count(), 250);
    await page.click('#save');
    await page.getByText('Imported 100000 visits.').waitFor();
    await page.focus('#query');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('PageDown');
    await page.getByText('251–500').waitFor();
    assert.equal(await page.locator('.entry small').first().textContent(), 'https://old.test/99749');
    await page.fill('#query', 'Record 0');
    await page.getByText('Record 0', { exact: true }).waitFor();
    assert.equal(await page.locator('.entry').count(), 1);
    console.log('PASS 100,000 visits from 2017, bounded DOM, keyboard paging and search');
  });
  await inProfile('other', page => page.getByText('No imported visits yet.').waitFor());
  await inProfile('first', async page => {
    await page.getByText('100000 imported visits').waitFor();
    await page.locator('.entry').first().waitFor();
    await page.click('#erase');
    await page.click('#keep');
    assert.equal(await page.locator('.entry').count(), 250);
    await page.click('#erase');
    await page.click('#eraseConfirm');
    await page.getByText('Cleared imported history.').waitFor();
  });
  await inProfile('first', page => page.getByText('No imported visits yet.').waitFor());
  console.log('PASS profile isolation, restart retention, cancel and confirmed clearing without history grants');
} finally {
  await rm(root, { recursive: true, force: true });
}
