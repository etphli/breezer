import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { CONNECTED, installFixture } from './newtab-browser-fixture.mjs';

const suite = browserSuite();
const CLIPPER = 'a'.repeat(32);
function fixture() {
  fx.actions = [];
  fx.granted = ['https://search.brave.com/*'];
  fx.managementReads = 0;
  fx.pending = [];
  const record = name => async (...args) => { fx.actions.push([name, ...args]); };
  chrome.tabs.getCurrent = async () => ({ id: 7, windowId: 1 });
  chrome.tabs.query = async () => [{ id: 7, windowId: 1, title: 'New Tab' }, { id: 4, windowId: 1, title: 'Inbox', url: 'https://mail.test/', lastAccessed: 6 }];
  chrome.tabs.update = record('tab');
  chrome.tabs.create = record('create');
  chrome.windows = { update: record('window') };
  fx.access = false;
  const removed = new Set();
  chrome.permissions = {
    contains: async ({ origins, permissions }) => permissions ? fx.access : origins.every(origin => fx.granted.includes(origin)),
    request: async () => (fx.access = true),
    remove: async () => { fx.access = false; return true; },
    onRemoved: { addListener: fn => removed.add(fn), removeListener: fn => removed.delete(fn) },
  };
  fx.revoke = () => { fx.access = false; removed.forEach(fn => fn({ permissions: ['management'] })); };
  const listeners = new Set();
  chrome.management = {
    async getAll() {
      fx.managementReads++;
      return [
        { id: 'a'.repeat(32), name: 'Clipper', enabled: true, type: 'extension', optionsUrl: 'chrome-extension://x/options.html' },
        { id: 'b'.repeat(32), name: 'Sleeping', enabled: false, type: 'extension', optionsUrl: 'chrome-extension://y/options.html' },
        { id: 'c'.repeat(32), name: 'Plain', enabled: true, type: 'extension', optionsUrl: '' },
        { id: 'd'.repeat(32), name: 'Dark theme', enabled: true, type: 'theme', optionsUrl: 'chrome-extension://z/o.html' },
      ];
    },
    onUninstalled: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
  };
  fx.uninstall = () => listeners.forEach(fn => fn('x'));
  chrome.breezerPrivate = {
    queryOmnibox: async ({ text }) => ({ revision: 9, done: true, matches: [{ kind: 'search', contents: text, isDefault: true, fillIntoEdit: text }] }),
    openOmnibox: record('native'),
  };
  chrome.storage.sync = {
    async get() { return JSON.parse(localStorage.getItem('sync') || '{}'); },
    async set(value) { localStorage.setItem('sync', JSON.stringify(value)); },
  };
  window.fetch = (url, options) => new Promise(resolve => fx.pending.push({
    url, options, finish: titles => resolve({ ok: true, json: async () => ['', titles, [], ['javascript:1']] }),
  }));
}

async function open(run) {
  const base = await suite.base();
  const context = await (await suite.browser()).newContext();
  try {
    await context.addInitScript({ content: `(${installFixture})(${JSON.stringify({ view: CONNECTED, experiments: { newTabComposer: true } })}); (${fixture})();` });
    const page = await context.newPage();
    const errors = collectErrors(page);
    page.setDefaultTimeout(5000);
    await page.goto(base + '/newtab.html');
    const input = page.locator('#composer-input'), rows = page.locator('#composer-suggestions li');
    await page.locator('#command-options').click();
    await page.locator('#command-enabled').check();
    await page.locator('#command-done').click();
    await rows.first().waitFor();
    await run(page, input, rows);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function save(page, fields) {
  await page.locator('#command-options').click();
  for (const [id, value] of Object.entries(fields)) {
    if (value === true) await page.check('#' + id); else await page.fill('#' + id, value);
  }
  await page.click('#command-site button[type="submit"]');
}
const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem('sync') || '{}')['commandSites.v1'] || []);

test('suggestion addresses need an existing grant and consent, stop on revoke and only supply titles', { skip }, () => open(async (page, input, rows) => {
  await save(page, { 'command-keyword': 'docs', 'command-template': 'https://docs.test/?q={q}', 'command-endpoint': 'https://other.test/?q={q}' });
  assert.match(await page.locator('#command-error').textContent(), /search\.brave\.com/);
  assert.deepEqual(await saved(page), []);
  await page.fill('#command-endpoint', 'https://search.brave.com/?q={q}');
  await page.click('#command-site button[type="submit"]');
  assert.deepEqual(await saved(page), [{ template: 'https://docs.test/?q={q}', keyword: 'docs', endpoint: 'https://search.brave.com/?q={q}' }]);
  assert.match(await page.locator('#command-sites').textContent(), /docs · docs\.test · Suggestions from search\.brave\.com/);
  await page.click('#command-done');
  // Closing the settings returns focus to the command bar.
  await page.waitForFunction(() => document.activeElement?.id === 'composer-input');

  await input.fill('docs no consent');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => fx.pending.length), 0);
  await page.click('#command-options');
  await page.check('#command-remote');
  await page.click('#command-done');
  await input.fill('docs old');
  await page.waitForFunction(() => fx.pending.length === 1);
  await input.fill('docs new');
  await page.waitForFunction(() => fx.pending.length === 2);
  const request = await page.evaluate(() => ({ url: fx.pending[1].url, credentials: fx.pending[1].options.credentials, aborted: fx.pending[0].options.signal.aborted }));
  assert.deepEqual(request, { url: 'https://search.brave.com/?q=new', credentials: 'omit', aborted: true });
  await page.evaluate(() => { fx.pending[1].finish(['New result']); fx.pending[0].finish(['Old result']); });
  await rows.filter({ hasText: 'New result' }).waitFor();
  assert.equal(await rows.filter({ hasText: 'Old result' }).count(), 0);
  assert.match(await rows.nth(1).textContent(), /search\.brave\.com/);
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://docs.test/?q=New%20result' }]);

  await page.evaluate(() => { fx.granted = []; });
  await input.fill('docs revoked');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => fx.pending.length), 2);
}));

test('named rows open by name or typed text, and a bare keyword offers keyword mode from the keyboard', { skip }, () => open(async (page, input, rows) => {
  await save(page, { 'command-template': 'https://status.test/' });
  assert.match(await page.locator('#command-error').textContent(), /keyword, a name or both/);
  await page.fill('#command-name', 'Status page');
  await page.click('#command-site button[type="submit"]');
  await page.fill('#command-name', 'Ticket');
  await page.fill('#command-template', 'https://tracker.test/browse/{q}');
  await page.check('#command-wiki');
  await page.click('#command-site button[type="submit"]');
  assert.match(await page.locator('#command-error').textContent(), /Suggestions need a keyword/);
  await page.uncheck('#command-wiki');
  await page.click('#command-site button[type="submit"]');
  await page.fill('#command-keyword', 'docs');
  await page.fill('#command-template', 'https://docs.test/?q={q}');
  await page.click('#command-site button[type="submit"]');
  assert.equal((await saved(page)).length, 3);
  await page.click('#command-done');

  await input.fill('status');
  const status = rows.filter({ hasText: 'Status page' });
  await status.waitFor();
  assert.equal(await rows.first().getAttribute('data-kind'), 'search');
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://status.test/' }]);

  await input.fill('AB-12');
  await rows.filter({ hasText: 'Ticket: AB-12' }).waitFor();
  assert.match(await rows.nth(1).textContent(), /Ticket: AB-12/);
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://tracker.test/browse/AB-12' }]);

  // Enter on a bare keyword still searches the web. The next row enters keyword mode.
  await input.fill('docs');
  await rows.filter({ hasText: 'Search docs.test' }).waitFor();
  assert.equal(await rows.first().getAttribute('data-kind'), 'search');
  assert.match(await rows.nth(1).textContent(), /Press Tab or Space/);
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'docs ');
  assert.equal(await input.getAttribute('data-keyword'), 'docs');
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  await input.pressSequentially('x');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'https://docs.test/?q=x' }]);
  await input.fill('docs y');
  await input.press('Escape');
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.getAttribute('data-keyword'), null);

  await page.click('#command-options');
  await page.getByRole('button', { name: 'Remove Status page' }).click();
  await page.click('#command-done');
  await input.fill('status');
  await rows.first().waitFor();
  assert.equal(await rows.filter({ hasText: 'Status page' }).count(), 0);
}));

test('extension options load once per typed session, skip disabled items and open from the keyboard', { skip }, () => open(async (page, input, rows) => {
  await input.fill('');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => fx.managementReads), 0);
  await input.fill('> clipper');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => fx.managementReads), 0);
  await page.click('#command-options');
  await page.check('#command-extensions');
  await page.click('#command-done');
  await input.fill('> clipper');
  const options = rows.filter({ hasText: 'Clipper options' });
  await options.waitFor();
  await input.pressSequentially(' opt');
  await input.fill('> options');
  await options.waitFor();
  assert.equal(await page.evaluate(() => fx.managementReads), 1);
  for (const name of ['Sleeping', 'Plain', 'Dark theme']) assert.equal(await rows.filter({ hasText: name }).count(), 0);
  await input.fill('> clipper');
  await options.waitFor();
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.actions.at(-1)), ['tab', 7, { url: 'chrome://extensions/?options=' + CLIPPER }]);
  await page.evaluate(() => fx.uninstall());
  await input.fill('> clipper');
  await options.waitFor();
  assert.equal(await page.evaluate(() => fx.managementReads), 2);
  await page.evaluate(() => fx.revoke());
  await options.waitFor({ state: 'detached' });
  await input.fill('> clipper options');
  assert.equal(await page.evaluate(() => fx.managementReads), 2);
}));
