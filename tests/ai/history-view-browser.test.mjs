import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, captureScreenshot, collectErrors, evidenceDir, skip } from './browser-test-utils.mjs';

const suite = browserSuite();
const urls = ['one', 'two', 'three', 'four'].map(name => 'https://example.test/' + name);

async function open(t, options = {}) {
  const context = await (await suite.browser()).newContext({ viewport: { width: 900, height: 720 } });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(({ urls, privateWindow, denied, readOnly }) => {
    window.chrome ??= {};
    const fx = window.fx = { searches: [], deleted: [], restored: [], opened: [], requests: [], reads: 0 };
    let granted = !denied;
    const pages = [...urls, 'javascript:alert(1)', 'https://user:secret@example.test/'].map((url, i) => ({
      title: ['Travel plans', 'Train schedule', 'Hotel', '<img src=x>'][i], url,
      lastVisitTime: Date.now() - i * 3600000,
    }));
    Object.assign(chrome, {
      extension: { inIncognitoContext: false },
      windows: { getCurrent: async () => ({ incognito: !!privateWindow }) },
      permissions: {
        contains: async () => { fx.reads++; return granted; },
        request: async value => { fx.requests.push(value); return granted = !!fx.accept; },
        onRemoved: { addListener(fn) { fx.revoke = () => { granted = false; fn({ permissions: ['history'] }); }; } },
      },
      history: {
        async search(query) {
          fx.searches.push(query);
          if (query.text === 'slow' || fx.pause) await new Promise(resolve => { fx.finish = resolve; });
          return pages.filter(page => !fx.deleted.includes(page.url) && page.lastVisitTime >= query.startTime &&
            page.lastVisitTime < query.endTime && (query.text === 'slow' || page.url.includes(query.text)))
            .slice(0, query.maxResults);
        },
        deleteUrl: readOnly ? undefined : async ({ url }) => { fx.deleted.push(url); },
      },
      tabs: { create: async ({ url }) => fx.opened.push(url) },
      sessions: {
        async getRecentlyClosed() {
          fx.reads++;
          const tab = { url: urls[0], title: 'Travel plans', sessionId: 'abc' };
          return [{ window: { tabs: [tab] } }, { tab: { ...tab, incognito: true, sessionId: 'private' } },
            { tab: { ...tab, sessionId: '' } }, ...(fx.restored.length ? [] : [{ tab }])]
            .map(item => ({ ...item, lastModified: Math.floor(Date.now() / 1000) }));
        },
        restore: async id => fx.restored.push(id),
      },
    });
  }, { urls, ...options });
  await page.goto(await suite.base() + '/history-view.html');
  return page;
}

test('keyboard and pointer ranges delete only reviewed URLs after confirmation', { skip }, async t => {
  const page = await open(t);
  await page.waitForSelector('.entry');
  assert.deepEqual(await page.locator('small').allTextContents(), urls);
  assert.equal(await page.locator('img').count(), 0);
  await page.focus('#query');
  for (const key of ['ArrowDown', 'Space', 'Shift+ArrowDown']) await page.keyboard.press(key);
  assert.equal(await page.locator(':checked[type=checkbox]').count(), 2);
  await page.click('#remove');
  assert.deepEqual(await page.locator('#addresses li').allTextContents(), urls.slice(0, 2));
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => fx.deleted), []);
  await page.click('#clear');
  await page.locator('input[type=checkbox]').nth(1).click();
  await page.locator('input[type=checkbox]').nth(3).click({ modifiers: ['Shift'] });
  await captureScreenshot(page, { path: evidenceDir() + '/history-view.png' });
  await page.click('#remove');
  await page.click('#confirm');
  await page.waitForFunction(() => document.querySelectorAll('.entry').length === 1);
  assert.deepEqual(await page.evaluate(() => fx.deleted), urls.slice(1));
  await page.focus('.entry');
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.opened), urls.slice(0, 1));
});

test('access is opt-in and revocable, closed tabs restore by explicit session ID', { skip }, async t => {
  const page = await open(t, { denied: true });
  await page.waitForSelector('#allow');
  assert.deepEqual(await page.evaluate(() => [fx.requests, fx.searches]), [[], []]);
  await page.click('#allow');
  await page.getByText(/declined/).waitFor();
  await page.click('#closed');
  await page.getByRole('button', { name: 'Restore Travel plans' }).click();
  await page.getByText('No recently closed web tabs.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.restored), ['abc']);
  await page.click('#visited');
  await page.evaluate(() => { fx.accept = true; });
  await page.click('#allow');
  await page.waitForSelector('.entry');
  assert.deepEqual(await page.evaluate(() => fx.requests.at(-1)), { permissions: ['history'] });
  await page.evaluate(() => fx.revoke());
  await page.waitForSelector('#allow');
  assert.equal(await page.locator('.entry').count(), 0);
});

test('time filter, stale results, read-only API and narrow layout', { skip }, async t => {
  const page = await open(t, { readOnly: true });
  await page.waitForSelector('.entry');
  assert.equal(await page.locator('input[type=checkbox]').count(), 0);
  await page.selectOption('#range', '7');
  await page.fill('#query', 'slow');
  await page.waitForFunction(() => !!fx.finish);
  await page.fill('#query', 'two');
  await page.waitForSelector('.entry');
  await page.evaluate(() => fx.finish());
  assert.deepEqual(await page.locator('small').allTextContents(), [urls[1]]);
  assert.equal(await page.evaluate(() => fx.searches.at(-1).startTime === new Date().setHours(-144, 0, 0, 0)), true);
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('private windows never read history, permissions or sessions', { skip }, async t => {
  const page = await open(t, { privateWindow: true });
  await page.getByText(/regular Breezer window/).waitFor();
  assert.deepEqual(await page.evaluate(() => [fx.reads, fx.searches]), [0, []]);
});

const many = Array.from({ length: 503 }, (_, i) => 'https://example.test/page-' + i);

test('paging resets ranges, focuses the first row and deletes only reviewed addresses', { skip }, async t => {
  const page = await open(t, { urls: many });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForSelector('#older');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.locator('.entry').last().focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('PageDown');
  await page.getByText('251–500').waitFor();
  assert.equal(await page.locator('.entry:focus').getAttribute('title'), many[250]);
  assert.equal(await page.locator('#selection').isVisible(), false);
  assert.deepEqual(await page.locator('small').allTextContents(), many.slice(250, 500));
  await page.keyboard.press('Shift+ArrowDown');
  await page.click('#older');
  await page.getByText('501–503').waitFor();
  assert.equal(await page.locator('#older').isDisabled(), true);
  assert.equal(await page.locator('.entry').count(), 3);
  await page.keyboard.press('PageUp');
  await page.getByText('251–500').waitFor();
  await page.locator('input[type=checkbox]').nth(2).click({ modifiers: ['Shift'] });
  await page.click('#remove');
  assert.deepEqual(await page.locator('#addresses li').allTextContents(), [many[252]]);
  await page.click('#confirm');
  await page.getByText('1–250', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => fx.deleted), [many[252]]);
  await page.click('#older');
  await page.getByText('251–500').waitFor();
  assert.deepEqual(await page.locator('small').allTextContents(), many.filter(url => url !== many[252]).slice(250, 500));
});

test('revocation discards pending older results and all cached pages', { skip }, async t => {
  const page = await open(t, { urls: many });
  await page.waitForSelector('#older');
  await page.evaluate(() => { fx.pause = true; });
  await page.click('#older');
  await page.waitForFunction(() => !!fx.finish);
  await page.evaluate(() => fx.revoke());
  await page.waitForSelector('#allow');
  await page.evaluate(() => fx.finish());
  assert.equal(await page.locator('#paging').isVisible(), false);
  assert.equal(await page.locator('.entry').count(), 0);
  assert.equal(await page.evaluate(() => fx.searches.length), 2);
});

const takeout = visits => ({
  name: 'BrowserHistory.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({ 'Browser History': visits })),
});

test('review and save distinct older visits locally without history access, then clear across tabs', { skip }, async t => {
  const page = await open(t, { denied: true });
  await page.click('#imported');
  await page.getByText('No imported visits yet.').waitFor();
  const old = Date.UTC(2018, 1, 10) * 1000;
  const first = { url: urls[0], title: '<img src=x> Railway', time_usec: old };
  const longTitle = 'Later ' + 'é'.repeat(505) + '🚆' + 'x'.repeat(16_384);
  const file = takeout([
    first, { ...first, url: 'https://EXAMPLE.test/one' },
    { ...first, time_usec: old + 1, title: longTitle },
    ...Array.from({ length: 250 }, (_, i) => ({ url: 'https://example.test/p' + i, time_usec: old + i + 2 })),
    ...['javascript:alert(1)', 'file:///private', 'https://user:pass@example.test'].map(url => ({ ...first, url })),
    { ...first, time_usec: 'bad' }, { ...first, incognito: true }, null,
  ]);
  await page.setInputFiles('#file', file);
  await page.getByText('252 new visits · 1 duplicate · 6 unsupported').waitFor();
  assert.equal(await page.locator('.entry').count(), 250);
  assert.equal(await page.locator('small').first().textContent(), 'https://example.test/p249');
  await page.click('#older');
  await page.getByText('251–252').waitFor();
  assert.deepEqual(await page.locator('.entry span').allTextContents(), [longTitle.slice(0, 512), first.title]);
  assert.equal(await page.locator('img, input[type=checkbox]').count(), 0);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => fx.opened), []);
  await captureScreenshot(page, { path: evidenceDir() + '/history-view-review.png' });
  await page.click('#discard');
  await page.getByText('No imported visits yet.').waitFor();
  await page.setInputFiles('#file', file);
  await page.click('#save');
  await page.getByText('Imported 252 visits.').waitFor();
  assert.deepEqual(await page.evaluate(() => [fx.requests, fx.searches, fx.deleted]), [[], [], []]);
  await page.reload();
  await page.click('#imported');
  await page.getByText('252 imported visits').waitFor();
  await page.setInputFiles('#file', file);
  await page.getByText('0 new visits · 253 duplicates · 6 unsupported').waitFor();
  assert.equal(await page.isVisible('#save'), false);
  await page.fill('#query', 'RAILWAY');
  await page.getByText(first.title).waitFor();
  await page.click('.entry');
  assert.deepEqual(await page.evaluate(() => fx.opened), [first.url]);
  await page.selectOption('#range', '30');
  await page.getByText(/No matches/).waitFor();
  await page.click('#erase');
  await page.click('#keep');
  const other = await page.context().newPage();
  await other.addInitScript(() => {
    window.chrome ??= {};
    Object.assign(chrome, {
      extension: { inIncognitoContext: false }, windows: { getCurrent: async () => ({ incognito: false }) },
      permissions: { contains: async () => false },
    });
  });
  await other.goto(page.url());
  await other.click('#imported');
  await other.getByText('252 imported visits').waitFor();
  await other.evaluate(async () => {
    const { archive } = await import('./history-view-import.js');
    window.beforeClear = await archive();
  });
  await page.click('#erase');
  await page.click('#eraseConfirm');
  await page.getByText('Cleared imported history.').waitFor();
  await other.getByText('No imported visits yet.').waitFor();
  assert.equal(await other.evaluate(async () => {
    const { archive } = await import('./history-view-import.js');
    try {
      await archive(beforeClear.revision, { add: beforeClear.items });
      return false;
    } catch {
      return true;
    }
  }), true);
  assert.deepEqual(await page.evaluate(() => [fx.requests, fx.searches, fx.deleted]), [[], [], []]);
  await page.reload();
  await page.click('#imported');
  await page.getByText('No imported visits yet.').waitFor();
});

test('malformed and excessive imports leave the archive empty', { skip }, async t => {
  const page = await open(t);
  await page.click('#imported');
  await page.getByText('No imported visits yet.').waitFor();
  await page.setInputFiles('#file', { ...takeout([]), buffer: Buffer.from('{') });
  await page.getByText(/Couldn’t read this file/).waitFor();
  await page.setInputFiles('#file', takeout(Array(100_001).fill(null)));
  await page.getByText(/Limit exceeded/).waitFor();
  assert.equal(await page.isVisible('#save'), false);
  assert.equal(await page.locator('.entry').count(), 0);
});

test('large v1 archives release their heap after paging and preserve sparse search order', { skip }, async t => {
  const page = await open(t, { denied: true });
  await page.waitForSelector('#allow');
  await page.evaluate(async () => {
    // Seed the original on-disk representation, independently of the import code.
    const open = indexedDB.open('breezer-imported-history', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('history');
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const time = Date.now() - 60_000;
    const items = Array.from({ length: 100_000 }, (_, i) => ({
      url: 'https://example.test/' + (i % 200 === 0 ? 'match/' : 'article/') + i,
      title: i === 99_999 ? 'Match in title only' : 'Sample article ' + i,
      usec: time * 1000 - i, time: time - Math.ceil(i / 1000),
    }));
    const tx = db.transaction('history', 'readwrite');
    tx.objectStore('history').put({ revision: 'v1 fixture', items }, 'archive');
    db.close();
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  });
  const cdp = await page.context().newCDPSession(page);
  async function heapSize() {
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize;
  }
  const baseline = await heapSize();
  await page.click('#imported');
  await page.getByText('1–250', { exact: true }).waitFor();
  await page.click('#older');
  await page.getByText('251–500').waitFor();
  const retained = (await heapSize()) - baseline;
  assert.ok(retained < 4 * 1024 * 1024, `History retained ${retained} heap bytes after paging`);

  await page.fill('#query', '  MaTcH  ');
  const urls = Array.from({ length: 500 }, (_, i) => 'https://example.test/match/' + i * 200);
  urls.push('https://example.test/article/99999');
  await page.getByText('1–250', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('small').allTextContents(), urls.slice(0, 250));
  await page.locator('input[type=checkbox]').first().click();
  await page.click('#older');
  await page.getByText('251–500').waitFor();
  assert.equal(await page.locator('#selection').isVisible(), false);
  assert.deepEqual(await page.locator('small').allTextContents(), urls.slice(250, 500));
  await page.keyboard.press('PageDown');
  await page.getByText('501–501').waitFor();
  assert.deepEqual(await page.locator('small').allTextContents(), urls.slice(500));
  assert.ok(await page.locator('#older').isDisabled());
  assert.equal(await page.locator('.entry:focus').getAttribute('title'), urls[500]);

  // Detect a change even when the other writer's broadcast has not arrived.
  await page.evaluate(async url => {
    const { archive } = await import('./history-view-import.js');
    const { items, revision } = await archive();
    await archive(revision, { remove: [items.find(item => item.url === url)] });
  }, urls[0]);
  await page.keyboard.press('PageUp');
  await page.getByText(/Imported history changed in another tab/).waitFor();
  await page.getByText('1–250', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('small').allTextContents(), urls.slice(1, 251));
});

test('selection removes exact imported visits without touching native history or other visits to the URL', { skip }, async t => {
  const page = await open(t, { denied: true });
  await page.click('#imported');
  await page.getByText('No imported visits yet.').waitFor();
  const visits = [0, 1, 2].map(i => ({
    url: urls[0], title: 'Visit ' + i, time_usec: Date.UTC(2017, 0, 1) * 1000 + i,
  }));
  await page.setInputFiles('#file', takeout(visits));
  await page.click('#save');
  await page.getByText('Imported 3 visits.').waitFor();
  await page.locator('.entry').first().waitFor();
  await page.focus('#query');
  for (const key of ['ArrowDown', 'Space', 'Shift+ArrowDown']) await page.keyboard.press(key);
  assert.equal(await page.locator(':checked[type=checkbox]').count(), 2);
  await page.click('#remove');
  assert.match(await page.textContent('#warning'), /imported visits/);
  assert.equal(await page.locator('#addresses li').count(), 2);
  await page.click('#cancel');
  assert.equal(await page.locator('.entry').count(), 3);
  await page.click('#remove');
  await page.click('#confirm');
  await page.getByText('Removed 2 imported visits.').waitFor();
  await page.reload();
  await page.click('#imported');
  await page.getByText('1 imported visit', { exact: true }).waitFor();
  await page.locator('.entry').first().waitFor();
  assert.deepEqual(await page.locator('.entry span').allTextContents(), ['Visit 0']);
  assert.deepEqual(await page.evaluate(() => [fx.requests, fx.deleted, fx.searches]), [[], [], []]);
});

test('Recently closed clears only the confirmed profile snapshot with no history permission', { skip }, async t => {
  const page = await open(t, { denied: true });
  await page.waitForSelector('#allow');
  await page.click('#closed');
  await page.waitForSelector('.entry');
  assert.equal(await page.isVisible('#clearClosed'), false, 'hidden on earlier builds');
  await page.evaluate(() => {
    fx.closedIds = [14, 12, 8];
    fx.cleared = [];
    const read = chrome.sessions.getRecentlyClosed;
    chrome.sessions.getRecentlyClosed = () => fx.closedIds.length ? read() : [];
    chrome.breezerPrivate = {
      getRecentlyClosedIds: async () => [...fx.closedIds],
      clearRecentlyClosed: async ids => {
        if (JSON.stringify(ids) !== JSON.stringify(fx.closedIds)) throw Error('List changed');
        fx.cleared.push(ids);
        fx.closedIds = [];
      },
    };
  });
  await page.click('#visited');
  await page.click('#closed');
  await page.fill('#query', 'missing');
  await page.getByText('No matches. Try another search.').waitFor();
  await page.click('#clearClosed');
  await page.getByText('Clear 3 recently closed items in this profile?').waitFor();
  await page.setViewportSize({ width: 350, height: 620 });
  assert.ok(await page.evaluate(() => document.activeElement.id === 'keepClosed'));
  await captureScreenshot(page, { path: evidenceDir() + '/recently-closed-confirmation.png' });
  await page.keyboard.press('Escape');
  await page.waitForSelector('#closedDialog', { state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => fx.cleared), []);
  await page.click('#clearClosed');
  await page.evaluate(() => fx.closedIds.unshift(17));
  await page.click('#confirmClosed');
  await page.getByText(/Couldn’t clear the list/).waitFor();
  assert.deepEqual(await page.evaluate(() => fx.cleared), []);
  await page.click('#retry');
  await page.fill('#query', '');
  await page.waitForSelector('.entry');
  await page.click('#clearClosed');
  await page.getByText('Clear 4 recently closed items in this profile?').waitFor();
  await page.click('#confirmClosed');
  await page.getByText('No recently closed web tabs.').waitFor();
  assert.deepEqual(await page.evaluate(() => [fx.cleared, fx.deleted, fx.requests, fx.restored]), [[[17, 14, 12, 8]], [], [], []]);
  await page.click('#imported');
  assert.equal(await page.isVisible('#clearClosed'), false);
});

test('a late review cannot reopen after leaving Recently closed', { skip }, async t => {
  const page = await open(t);
  await page.evaluate(() => {
    chrome.breezerPrivate = {
      getRecentlyClosedIds: () => new Promise(resolve => { fx.reply = resolve; }),
      clearRecentlyClosed: () => fx.deleted.push('unexpected'),
    };
  });
  await page.click('#closed');
  await page.click('#clearClosed');
  await page.waitForFunction(() => !!fx.reply);
  await page.click('#visited');
  await page.evaluate(() => fx.reply([22]));
  await page.waitForSelector('.entry');
  assert.equal(await page.isVisible('#closedDialog'), false);
  assert.deepEqual(await page.evaluate(() => fx.deleted), []);
});
