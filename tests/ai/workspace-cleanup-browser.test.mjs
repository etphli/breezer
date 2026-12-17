import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(t) {
  const initial = seed();
  initial.tabs.sort((a, b) => b.pinned - a.pinned).forEach((tab, i) => { tab.index = i; });
  const page = await (await suite.browser()).newPage({ viewport: { width: 235, height: 700 } });
  page.setDefaultTimeout(5000);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  await page.goto(`${await suite.base()}/workspace.html#/sidebar?w=7`);
  const clear = page.locator('#clear-today');
  await clear.waitFor();
  const toast = page.locator('#toast-text');
  const undo = page.locator('#toast-action');
  const batches = () => page.evaluate(() => fx.session['workspace.cleaned.7'] || []);
  return { page, clear, toast, undo, batches };
}

test('delayed close after remove resolves counts only the closed tab, even if another moves windows', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await page.evaluate(() => {
    const remove = chrome.tabs.remove;
    chrome.tabs.remove = async () => {
      fx.tabs.find(tab => tab.id === 5).windowId = 8;
      fx.fire('tabs.onDetached', 5, { oldWindowId: 7, oldPosition: 5 });
      setTimeout(() => remove(4), 80);
    };
  });
  await clear.click();
  await toast.filter({ hasText: 'Closed 1 tab' }).waitFor();
  assert.deepEqual((await batches())[0].items.map(item => item.url), [seed().tabs[3].url]);
  assert.match(await toast.textContent(), /skipped|stayed open|left open/i);
  await undo.click();
  await page.waitForFunction(() => fx.tabs.length === 8);
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(tab => tab.url).sort()), seed().tabs.map(tab => tab.url).sort());
});

test('a rejected partial close keeps only confirmed removals and never repeats an undo', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await page.evaluate(() => {
    const remove = chrome.tabs.remove;
    chrome.tabs.remove = async () => {
      await remove(5);
      throw new Error('beforeunload cancelled');
    };
  });
  await clear.click();
  await toast.filter({ hasText: 'Closed 1 tab' }).waitFor();
  assert.deepEqual((await batches())[0].items.map(item => item.url), [seed().tabs[4].url]);
  await page.evaluate(() => {
    const repeat = document.querySelector('#toast-action').onclick;
    window.repeatUndo = repeat;
  });
  await undo.click();
  await page.waitForFunction(() => fx.tabs.length === 8);
  await page.evaluate(() => window.repeatUndo());
  await toast.filter({ hasText: /already|no longer/i }).waitFor();
  assert.equal(await page.evaluate(() => fx.calls.filter(([name]) => name === 'tabs.create').length), 1);
  assert.deepEqual(await batches(), []);
});

test('reloading during an unanswered beforeunload never exposes the candidate list for restore', { skip }, async t => {
  const { page, clear } = await sidebar(t);
  await page.evaluate(() => {
    chrome.tabs.remove = () => new Promise(() => { fx.waiting = true; });
  });
  await clear.click();
  await page.waitForFunction(() => fx.waiting);
  await page.reload();
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  assert.equal(await page.getByRole('menuitem', { name: 'Recently Cleaned' }).getAttribute('aria-disabled'), 'true');
});

test('a cancelled close has no Undo and releases the action lock even if remove never settles', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await page.evaluate(() => { chrome.tabs.remove = () => new Promise(() => {}); });
  await clear.click();
  await toast.filter({ hasText: /no tabs closed|no confirmed/i }).waitFor();
  assert.equal(await undo.isVisible(), false);
  assert.deepEqual(await batches(), []);
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  await page.getByRole('menuitem', { name: 'Recently Cleaned' }).waitFor();
});

test('a manual reopen consumes one matching item without suppressing the rest of the batch', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await clear.click();
  await toast.filter({ hasText: 'Closed 2 tabs.' }).waitFor();
  await page.evaluate(url => chrome.tabs.create({ url, active: false }), seed().tabs[3].url);
  await page.waitForFunction(() => document.querySelectorAll('#today .row').length >= 2);
  await undo.click();
  await page.waitForFunction(url => fx.tabs.some(tab => tab.url === url), seed().tabs[4].url);
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(tab => tab.url).sort()), seed().tabs.map(tab => tab.url).sort());
  assert.deepEqual(await batches(), []);
});

test('retry after a partial restore opens only the failed item', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await clear.click();
  await toast.filter({ hasText: 'Closed 2 tabs.' }).waitFor();
  await page.evaluate(() => {
    const create = chrome.tabs.create;
    chrome.tabs.create = async props => {
      chrome.tabs.create = create;
      throw new Error('Failed once');
    };
  });
  await undo.click();
  await toast.filter({ hasText: 'Couldn’t restore 1 tab' }).waitFor();
  assert.deepEqual((await batches())[0].items.map(item => item.url), [seed().tabs[3].url]);
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  await page.getByRole('menuitem', { name: 'Recently Cleaned' }).click();
  await page.getByRole('menuitem', { name: /Restore 1 tab/ }).click();
  await page.waitForFunction(() => fx.tabs.length === 8);
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(tab => tab.url).sort()), seed().tabs.map(tab => tab.url).sort());
  assert.deepEqual(await batches(), []);
});

test('failed reservation prevents closing and a failed final write cannot expose unconfirmed items', { skip }, async t => {
  const { page, clear, toast, undo } = await sidebar(t);
  await page.evaluate(() => {
    const set = chrome.storage.session.set;
    let writes = 0;
    chrome.storage.session.set = async patch => {
      if ('workspace.cleaned.7' in patch && ++writes !== 2) throw new Error('Session storage full');
      await set(patch);
    };
  });
  await clear.click();
  await toast.filter({ hasText: 'Session storage full' }).waitFor();
  assert.equal(await page.evaluate(() => fx.calls.some(([name]) => name === 'tabs.remove')), false);
  await clear.click();
  await toast.filter({ hasText: 'Couldn’t save Undo' }).waitFor();
  assert.equal(await undo.isVisible(), false);
  await page.reload();
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  assert.equal(await page.getByRole('menuitem', { name: 'Recently Cleaned' }).getAttribute('aria-disabled'), 'true');
});

test('revalidation skips changed tabs and leaves all ten older batches intact', { skip }, async t => {
  const { page, clear, toast, batches } = await sidebar(t);
  const older = await page.evaluate(async () => {
    const key = 'workspace.cleaned.7';
    const previous = Array.from({ length: 10 }, (_, i) => ({
      id: 'old-' + i, spaceId: 'space-work', time: Date.now() - i,
      items: [{ url: 'https://example.test/' + i, index: i, groupId: -1, sessionId: '' }],
    }));
    await chrome.storage.session.set({ [key]: previous });
    const set = chrome.storage.session.set;
    chrome.storage.session.set = async patch => {
      await set(patch);
      if (key in patch) {
        fx.tabs.find(tab => tab.id === 4).audible = true;
        fx.tabs.find(tab => tab.id === 5).url = 'https://example.test/new';
      }
    };
    return previous;
  });
  await clear.click();
  await toast.filter({ hasText: 'No confirmed closures' }).waitFor();
  assert.deepEqual(await batches(), older);
  assert.equal(await page.evaluate(() => fx.calls.some(([name]) => name === 'tabs.remove')), false);
});

test('a failed baseline read cannot claim a stale browser session and cleanup expires with session storage', { skip }, async t => {
  const { page, clear, toast, batches } = await sidebar(t);
  await page.evaluate(() => {
    let first = true;
    chrome.sessions = { getRecentlyClosed: async () => {
      if (first) { first = false; throw new Error('History unavailable'); }
      return [{ tab: { ...fx.oldTab, sessionId: 'stale' } }];
    } };
    fx.oldTab = structuredClone(fx.tabs.find(tab => tab.id === 4));
  });
  await clear.click();
  await toast.filter({ hasText: 'Closed 2 tabs.' }).waitFor();
  assert.deepEqual((await batches())[0].items.map(item => item.sessionId), ['', '']);
  assert.equal(await page.evaluate(() => 'workspace.cleaned.7' in fx.local), false);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  assert.equal(await page.getByRole('menuitem', { name: 'Recently Cleaned' }).getAttribute('aria-disabled'), 'true');
});

test('an empty restore response keeps a retry and a late tab is never duplicated', { skip }, async t => {
  const { page, clear, toast, undo, batches } = await sidebar(t);
  await page.evaluate(() => {
    const tab = { ...fx.tabs.find(t => t.id === 4), sessionId: 'late' };
    chrome.sessions = {
      getRecentlyClosed: async () => fx.tabs.some(t => t.id === 4) ? [] : [{ tab }],
      restore: async () => ({}),
    };
  });
  await clear.click();
  await toast.filter({ hasText: 'Closed 2 tabs.' }).waitFor();
  assert.equal((await batches())[0].items[0].sessionId, 'late');
  await undo.click();
  await toast.filter({ hasText: 'Couldn’t restore 1 tab' }).waitFor();
  assert.equal(await page.evaluate(() => fx.tabs.length), 7);
  const [batch] = await batches();
  assert.equal(batch.items.length, 1);
  await page.evaluate(url => chrome.tabs.create({ windowId: 7, url, active: false }), batch.items[0].url);
  await page.waitForFunction(() => document.querySelectorAll('#today .row:not(.leaving)').length >= 3);
  await page.getByRole('button', { name: 'Organize tabs' }).click();
  await page.getByRole('menuitem', { name: 'Recently Cleaned' }).click();
  await page.getByRole('menuitem', { name: /Restore 1 tab/ }).click();
  await toast.filter({ hasText: 'already open' }).waitFor();
  assert.equal(await page.evaluate(() => fx.tabs.length), 8);
  assert.deepEqual(await batches(), []);
});
