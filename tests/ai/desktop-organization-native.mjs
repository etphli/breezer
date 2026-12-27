// Run with the path to a built Breezer executable. Only uses disposable profiles.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { seed } from './workspace-browser-fixture.mjs';

const executablePath = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'breezer-organize-'));
const origin = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/';
const server = createServer((request, response) => {
  const title = request.url.slice(1);
  if (!/^(Alpha|Zed|Last|Calendar|Sidebar|Batch[0-9]+)$/.test(title)) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<title>' + title + '</title>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const fixture = 'http://127.0.0.1:' + server.address().port + '/';
let context;
async function open() {
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true, viewport: { width: 340, height: 840 },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--no-sandbox'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-sync', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  context.setDefaultTimeout(9000);
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.goto(origin + 'browser-setup.html');
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '1.4.2');
  return page;
}

let page;
async function organize(name) {
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
async function sidebar() {
  await page.goto(origin + 'workspace.html#/sidebar');
  await page.locator('#organize-tabs').waitFor();
}
async function grouping(enabled) {
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: /New favorite folder/ }).click();
  const toggle = page.getByRole('checkbox', { name: /Drag favorites/ });
  if ((await toggle.isChecked()) !== enabled) await toggle.click();
  assert.equal(await toggle.isChecked(), enabled);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
}
try {
  page = await open();
  const store = seed().local['workspace.v1'];
  store.favorites[0].url = fixture + 'Calendar';
  const pins = store.spaces[0].pinned;
  pins[0].open = false;
  pins[0].children[1].url = fixture + 'Sidebar';
  pins[0].children[1].customTitle = 'Sidebar spec';
  pins.push({ kind: 'entry', id: 'more', title: 'More', url: 'https://linear.app/two' });
  store.spaces[1].pinned.push({ kind: 'entry', id: 'other', title: 'Other', url: 'https://other.test/' });
  await page.evaluate(store => chrome.storage.local.set({ 'workspace.v1': store }), store);
  await sidebar();
  const folder = page.locator('[data-key="f:f-design"]');
  await folder.locator('.folder-row').hover();
  const search = page.locator('.folder-search input');
  await search.waitFor();
  await search.press('ArrowDown');
  const selected = page.locator('#folder-results [aria-selected=true]');
  assert.match(await selected.innerText(), /Sidebar spec/);
  await search.press('ArrowUp');
  assert.match(await selected.innerText(), /Sidebar explorations/);
  await search.fill('spec');
  assert.equal(await page.locator('#folder-results [role=option]').count(), 1);
  await search.press('Escape');
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  console.log('PASS closed folder hover, search, keys, dismissal');
  const appearance = async name => {
    await organize('Tab appearance…');
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const glyph = folder.locator('.folder-glyph path').first();
  const closedGlyph = await glyph.evaluate(node => getComputedStyle(node).d);
  await folder.locator('.folder-row').click();
  await page.locator('.folder[aria-expanded=true]').waitFor();
  assert.notEqual(await glyph.evaluate(node => getComputedStyle(node).d), closedGlyph);
  const pin = page.locator('[data-key="e:e-spec"]');
  await appearance('Hide favicons');
  assert.equal(await pin.locator('.favicon').isVisible(), false);
  assert.ok(await pin.locator('.title').isVisible());
  await appearance('Show favicons');
  assert.ok(await pin.locator('.favicon').isVisible());
  await folder.locator('.folder-row').click();
  await page.locator('.folder[aria-expanded=false]').waitFor();
  await appearance('Hide Organize button');
  await page.locator('#organize-tabs').waitFor({ state: 'hidden' });
  await page.locator('#spaces [aria-selected=true]').press('Shift+F10');
  for (const name of ['Organize tabs…', 'Tab appearance…', 'Show Organize button']) {
    await page.getByRole('menuitem', { name, exact: true }).click();
  }
  await page.locator('#organize-tabs').waitFor();
  console.log('PASS title-only pins, folder glyphs, hide and restore Organize by keyboard');
  await organize('Tidy pins');
  await page.getByText('Tidied pins.', { exact: true }).waitFor();
  const savedPins = () => page.evaluate(async () =>
    (await chrome.storage.local.get('workspace.v1'))['workspace.v1'].spaces[0].pinned);
  const tidied = await savedPins();
  assert.deepEqual(tidied.at(-1).children.map(child => child.id), ['e-linear', 'more']);
  await page.locator('#toast-action').click();
  await page.locator('#pinned > [data-key="e:more"]:not(.leaving)').waitFor();
  assert.deepEqual(await savedPins(), pins);
  console.log('PASS tidy and undo with stable identities');
  // A live pin should rise above the unopened first entry.
  await folder.press('/');
  await search.fill('spec');
  await search.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-key="e:e-spec"]:not(.asleep)'));
  await page.bringToFront();
  await folder.press('/');
  await search.waitFor();
  assert.match(await page.locator('#folder-results [role=option]').first().innerText(), /Sidebar spec/);
  await search.press('Escape');
  console.log('PASS recent live result outranks unopened saved entry');
  await grouping(true);
  await grouping(false);
  const tabs = await page.evaluate(async fixture => {
    const ids = [];
    for (const path of ['Zed', 'Alpha', 'Alpha', 'Last']) {
      const tab = await chrome.tabs.create({ active: false, url: fixture + path });
      ids.push(tab.id);
    }
    await chrome.tabs.group({ tabIds: ids.slice(0, 2) });
    return ids;
  }, fixture);
  const order = () => page.evaluate(async fixture => (await chrome.tabs.query({currentWindow:true}))
    .filter(tab => tab.url.startsWith(fixture) && !tab.pinned).map(tab => [tab.id, tab.groupId]), fixture);
  await page.waitForFunction(ids => ids.every(id => document.querySelector('[data-key="t:' + id + '"] .title')?.textContent === (id === ids[0] ? 'Zed' : id === ids[3] ? 'Last' : 'Alpha')), tabs);
  const before = await order();
  const groupStart = () => page.evaluate(async id => (await chrome.tabs.query({ groupId: id }))[0].index, before[0][1]);
  const groupIndex = await groupStart();
  const undo = page.locator('#toast-action');
  await organize('Sort by title');
  await page.getByText('Sorted by title.', { exact: true }).waitFor();
  const after = await order();
  assert.deepEqual(after.filter(([, id]) => id !== -1), [before[1], before[0]]);
  assert.deepEqual(after.filter(([, id]) => id === -1), before.slice(2));
  assert.equal(await groupStart(), groupIndex);
  await undo.click();
  await page.waitForFunction(ids => {
    const visible = Array.from(document.querySelectorAll('#today [data-key]:not(.leaving)'), n => Number(n.dataset.key.slice(2)));
    return visible.indexOf(ids[0]) >= 0 && visible.indexOf(ids[0]) < visible.indexOf(ids[1]);
  }, tabs);
  assert.deepEqual(await order(), before);
  console.log('PASS native group sort and exact undo');
  await organize('Close duplicates');
  await page.getByText('Closed 1 tab.', { exact: true }).waitFor();
  assert.equal((await order()).length, 3);
  await undo.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#today .row:not(.leaving) .title')).filter(node => node.textContent === 'Alpha').length === 2);
  assert.deepEqual((await order()).map(row => row[1]), before.map(row => row[1]));
  console.log('PASS duplicate removal and restoration in original group slots');
  // Cross Chromium's 25-entry recent-session limit and restore the older
  // URLs through the same local history path as a real large cleanup.
  const large = await page.evaluate(async fixture => {
    const ids = [];
    for (let i = 0; i < 30; i++) {
      ids.push((await chrome.tabs.create({ active: false, url: fixture + 'Batch' + i })).id);
    }
    const groupId = await chrome.tabs.group({ tabIds: ids });
    await chrome.tabGroups.update(groupId, { title: 'Research', color: 'blue' });
    return ids;
  }, fixture);
  await page.waitForFunction(ids => ids.every(id =>
    document.querySelector('[data-key="t:' + id + '"] .title')?.textContent.startsWith('Batch')), large);
  const documents = () => page.evaluate(async base => (await chrome.tabs.query({currentWindow:true}))
    .filter(tab => tab.url.startsWith(base)).map(tab => [tab.url, tab.index, tab.groupId, tab.pinned]), fixture);
  const original = await documents();
  await page.locator('#clear-today').click();
  await page.locator('#toast-text').filter({ hasText: /Closed [0-9]+ tabs/ }).waitFor();
  assert.deepEqual(await documents(), original.filter(item => item[3]));
  await undo.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#today .row:not(.leaving) .title'))
    .filter(node => node.textContent.startsWith('Batch')).length === 30, null, { timeout: 30000 });
  const restored = await documents();
  assert.deepEqual(restored.map(row => row.slice(0, 2)), original.map(row => row.slice(0, 2)));
  const group = new Set(restored.slice(-30).map(row => row[2]));
  assert.equal(group.size, 1);
  assert.ok(!group.has(-1));
  const metadata = await page.evaluate(id => chrome.tabGroups.get(id), [...group][0]);
  assert.equal(metadata.title, 'Research');
  assert.equal(metadata.color, 'blue');
  await page.locator('#organize-tabs').click();
  assert.equal(await page.getByRole('menuitem', { name: 'Recently Cleaned' }).getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape');
  console.log('PASS native large cleanup, group metadata, positions, expiry and pin survival');
  await appearance('Double-click to reload home');
  const tile = page.locator('[data-key="v:v-cal"]');
  const [calendar] = await Promise.all([context.waitForEvent('page'), tile.click()]);
  await calendar.waitForURL(fixture + 'Calendar');
  await page.bringToFront();
  const rename = page.getByRole('textbox', { name: 'Name', exact: true });
  const request = calendar.waitForRequest(req => req.isNavigationRequest() && req.url() === fixture + 'Calendar');
  await Promise.all([request, tile.dblclick()]);
  await page.bringToFront();
  assert.equal(await rename.count(), 0);
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await rename.press('Escape');
  await appearance('Double-click to rename');
  await tile.dblclick();
  await page.bringToFront();
  await rename.press('Escape');
  console.log('PASS live favorite home reload and independent menu and double-click rename');
  await organize('Collapse pins');
  await folder.waitFor({ state: 'hidden' });
  await context.close();
  page = await open();
  await sidebar();
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: 'Show all pins', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: /New favorite folder/ }).click();
  assert.equal(await page.getByRole('checkbox', { name: /Drag favorites/ }).isChecked(), false);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('#spaces [data-key="s:space-personal"]').click();
  await page.locator('[data-key="e:other"]').waitFor();
  console.log('PASS tile grouping opt-out and per-space pin collapse across browser restart');
} finally {
  server.close();
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
