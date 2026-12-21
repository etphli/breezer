// Exercise the component's actual tabs.discard path against synthetic pages.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-sleep-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  context.setDefaultTimeout(10000);
  const requests = [];
  await context.route('https://*.test/**', route => {
    if (route.request().isNavigationRequest()) requests.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>Document</title><textarea></textarea>' });
  });
  for (const name of ['clean', 'draft']) {
    const page = await context.newPage();
    await page.goto('https://' + name + '.test/');
    if (name === 'draft') await page.locator('textarea').pressSequentially('Unsaved draft');
  }
  const sidebar = await context.newPage();
  await sidebar.goto('chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/workspace.html#/sidebar');
  await sidebar.locator('#organize-tabs').waitFor();
  const discard = host => sidebar.evaluate(async host => {
    const [tab] = await chrome.tabs.query({ url: 'https://' + host + '.test/*', currentWindow: true });
    if (!tab || tab.active || tab.discarded) throw new Error('Missing background test page');
    try {
      return (await chrome.tabs.discard(tab.id)).discarded;
    } catch (error) {
      if (!/cannot.*discard|can.t.*discard|protected/i.test(error.message)) throw error;
      return false;
    }
  }, host);
  assert.equal(await discard('clean'), true);
  assert.deepEqual(requests, ['https://clean.test/', 'https://draft.test/']);
  const discarded = await discard('draft');
  assert.equal(discarded, false, 'A tab with a user edit must survive manual Sleep');
  const draft = context.pages().find(page => page.url() === 'https://draft.test/');
  assert.equal(await draft.locator('textarea').inputValue(), 'Unsaved draft');
  await sidebar.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://clean.test/*', currentWindow: true });
    if (!tab.discarded) throw new Error('Clean page was reloaded early');
    await chrome.tabs.update(tab.id, { active: true });
  });
  await sidebar.waitForFunction(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://clean.test/*' });
    return !tab.discarded && tab.status === 'complete';
  }, null, { polling: 100 });
  assert.deepEqual(requests, ['https://clean.test/', 'https://draft.test/', 'https://clean.test/']);
  console.log('PASS retained edited page and only reloaded clean page on activation');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
