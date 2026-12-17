import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
const key = 'workspace.favoriteFolders.v1';

async function sidebar(t, saved, initial = seed()) {
  const context = await (await suite.browser()).newContext({ viewport: { width: 208, height: 620 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = collectErrors(page);
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  if (saved) await page.addInitScript(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), { key, saved });
  await page.goto(await suite.base() + '/workspace.html#/sidebar?w=7');
  await page.locator('#organize-tabs').waitFor();
  const dialog = page.locator('.favorite-folder-dialog');
  const folder = page.locator('.favorite-folder-tile');
  const tiles = () => page.locator('#favorites .tile').evaluateAll(nodes => nodes.map(node => node.title));
  const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const choose = name => dialog.getByRole('button', { name, exact: true }).click();
  const check = name => dialog.getByRole('checkbox', { name }).click();
  return { page, dialog, folder, tiles, stored, choose, check };
}

test('favorite folders persist locally, edit membership and dissolve without changing saved favorites', { skip }, async t => {
  const { page, dialog, folder, tiles, stored, choose, check } = await sidebar(t);
  const favorites = () => page.evaluate(() => fx.local['workspace.v1'].favorites);
  const before = await favorites();
  assert.equal(await page.locator('.favorite-folders').isVisible(), false);
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: /New favorite folder/ }).click();
  await dialog.getByPlaceholder('Folder name').fill('Work');
  assert.equal(await dialog.getByRole('button', { name: 'Create' }).isDisabled(), true);
  await check('Calendar');
  await check('Chat');
  await choose('Create');
  await page.locator('#favorites .tile[title="Chat"]').waitFor({ state: 'detached' });
  assert.deepEqual(await tiles(), ['Notes', 'Music']);
  const [{ id }] = await stored();
  assert.deepEqual(await stored(), [{ id, name: 'Work', ids: ['v-cal', 'v-chat'] }]);
  await page.reload();
  await folder.click();
  await choose('Edit folder');
  await dialog.getByPlaceholder('Folder name').fill('Planning');
  await check('Chat');
  await check('Notes');
  await choose('Save');
  await page.locator('#favorites .tile[title="Chat"]').waitFor();
  assert.deepEqual(await stored(), [{ id, name: 'Planning', ids: ['v-cal', 'v-notes'] }]);
  assert.deepEqual(await tiles(), ['Chat', 'Music']);
  await folder.press('Enter');
  await captureScreenshot(page, { path: evidenceDir() + '/favorite-folders.png' });
  await choose('Dissolve');
  await page.locator('#favorites .tile[title="Calendar"]').waitFor();
  assert.deepEqual(await stored(), []);
  assert.deepEqual(await tiles(), ['Calendar', 'Chat', 'Notes', 'Music']);
  assert.deepEqual(await favorites(), before);
});

test('search and numbered commands reuse live tabs and preserve flat slots for sleeping favorites and pins', { skip }, async t => {
  const { page, dialog, folder } = await sidebar(t, [{ id: 'a', name: 'Work', ids: ['v-chat', 'v-cal'] }]);
  await folder.press('Enter');
  const search = dialog.getByRole('searchbox');
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await search.fill('missing');
  await dialog.getByText('No matching favorites').waitFor();
  await search.fill('calendar.example');
  await search.press('Enter');
  await page.waitForFunction(() => fx.tabs.find(tab => tab.id === 8).active);
  const slot = index => page.evaluate(detail => !document.dispatchEvent(new CustomEvent('breezer-select-numbered-tab', { detail, cancelable: true })), index);
  assert.equal(await slot(1), true);
  await page.waitForFunction(() => fx.tabs.some(tab => tab.url === 'https://chat.example.com/' && tab.active));
  assert.equal(await slot(4), true);
  await page.waitForFunction(() => fx.tabs.find(tab => tab.id === 2).active);
  await folder.click();
  await search.fill('chat');
  await search.press('Enter');
  await page.waitForFunction(() => fx.tabs.some(tab => tab.url === 'https://chat.example.com/' && tab.active));
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([op]) => op === 'tabs.create').map(call => call[1].url)), ['https://chat.example.com/']);
  await folder.click();
  await page.keyboard.press('Escape');
  assert.ok(await folder.evaluate(node => node === document.activeElement));
});

test('stale, repeated and malformed references are ignored and cleaned on edit', { skip }, async t => {
  const saved = [null, { id: 'a', name: 'Reading', ids: ['gone', 'v-cal', 'v-cal'] },
    { id: 'b', name: 'Other', ids: ['v-cal', 'gone'] }];
  const { page, folder, tiles, stored, choose } = await sidebar(t, saved);
  assert.equal(await folder.count(), 1);
  assert.deepEqual(await tiles(), ['Chat', 'Notes', 'Music']);
  assert.deepEqual(await stored(), saved);
  await page.setViewportSize({ width: 165, height: 360 });
  await folder.click();
  await choose('Edit folder');
  assert.ok(await page.locator('dialog[open]').evaluate(node => node.scrollWidth <= node.clientWidth));
  await choose('Save');
  assert.deepEqual(await stored(), [{ id: 'a', name: 'Reading', ids: ['v-cal'] }]);
});

test('all eight numbered slots keep their original targets when every favorite is grouped', { skip }, async t => {
  const initial = seed();
  const { favorites, spaces } = initial.local['workspace.v1'];
  favorites.push({ kind: 'entry', id: 'v-extra', title: 'Extra', url: 'https://extra.example.com/' });
  const saved = [{ id: 'all', name: 'Everything', ids: favorites.map(item => item.id).reverse() }];
  const { page, tiles } = await sidebar(t, saved, initial);
  assert.deepEqual(await tiles(), []);
  const targets = [...favorites, ...spaces[0].pinned[0].children, spaces[0].pinned[1]];
  for (const [detail, entry] of targets.entries()) {
    assert.ok(await page.evaluate(detail => !document.dispatchEvent(
      new CustomEvent('breezer-select-numbered-tab', { detail, cancelable: true })), detail));
    await page.waitForFunction(url => fx.tabs.some(tab => tab.active && tab.url === url), entry.url);
  }
});

test('a change from another window closes a stale editor and restores the flat tiles', { skip }, async t => {
  const { page, folder, dialog, tiles } = await sidebar(t, [{ id: 'a', name: 'Work', ids: ['v-cal'] }]);
  await folder.click();
  await dialog.getByText('Edit folder').click();
  const other = await page.context().newPage();
  await other.goto(await suite.base() + '/workspace.css');
  await other.evaluate(key => localStorage.removeItem(key), key);
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#favorites .tile[title="Calendar"]').waitFor();
  assert.deepEqual(await tiles(), ['Calendar', 'Chat', 'Notes', 'Music']);
  assert.equal(await folder.count(), 0);
});

async function dragFavorite(page, from, to, fraction = .5) {
  const source = await page.locator(`#favorites .tile[title="${from}"]`).boundingBox();
  const target = await page.locator(to).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width * fraction, target.y + target.height / 2, { steps: 6 });
}

async function toggleGrouping(page, dialog, choose, enabled) {
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: /New favorite folder/ }).click();
  const toggle = dialog.getByRole('checkbox', { name: /Drag favorites/ });
  assert.equal(await toggle.isChecked(), !enabled);
  await toggle.click();
  await captureScreenshot(page, { path: evidenceDir() + '/favorite-folder-toggle.png' });
  await choose('Cancel');
}

test('center drops opt in locally, preselect both favorites and preserve their flat order', { skip }, async t => {
  const { page, dialog, stored, tiles, choose } = await sidebar(t);
  const target = '#favorites .tile[title="Notes"]';
  await toggleGrouping(page, dialog, choose, true);
  await page.reload();
  await page.locator(target).waitFor();
  const favorites = () => page.evaluate(() => fx.local['workspace.v1'].favorites);
  const before = await favorites();
  await dragFavorite(page, 'Calendar', target);
  assert.equal(await page.locator(target + '.drop-into').count(), 1);
  await captureScreenshot(page, { path: evidenceDir() + '/favorite-folder-drop.png' });
  await page.mouse.up();
  const name = dialog.getByPlaceholder('Folder name');
  await name.waitFor();
  assert.ok(await name.evaluate(node => document.activeElement === node));
  assert.deepEqual(await dialog.locator('.favorite-folder-list input:checked').evaluateAll(nodes =>
    nodes.map(node => node.value)), ['v-cal', 'v-notes']);
  await choose('Cancel');
  assert.equal(await stored(), null);
  await dragFavorite(page, 'Notes', '#favorites .tile[title="Calendar"]');
  await page.mouse.up();
  await name.fill('Planning');
  await choose('Create');
  await page.locator(target).waitFor({ state: 'detached' });
  assert.deepEqual((await stored())[0].ids, ['v-cal', 'v-notes']);
  assert.deepEqual(await tiles(), ['Chat', 'Music']);
  assert.deepEqual(await favorites(), before);
  await toggleGrouping(page, dialog, choose, false);
  await page.reload();
  await page.locator('#favorites .tile[title="Chat"]').waitFor();
  await dragFavorite(page, 'Chat', '#favorites .tile[title="Music"]');
  assert.equal(await page.locator('#favorites.drop-into').count(), 1);
  await page.mouse.up();
  assert.equal(await dialog.isVisible(), false);
});

test('default center and enabled edge drops reorder, while Option-drag still copies to Today', { skip }, async t => {
  const { page, dialog, stored, choose } = await sidebar(t);
  const target = '#favorites .tile[title="Calendar"]';
  const first = title => page.locator(`#favorites .tile:first-child[title="${title}"]`).waitFor();
  await dragFavorite(page, 'Music', target);
  await page.mouse.up();
  await page.locator('#favorites .tile[title="Music"]:nth-child(-n+2)').waitFor();
  assert.equal(await dialog.isVisible(), false);
  await toggleGrouping(page, dialog, choose, true);
  await dragFavorite(page, 'Notes', '#favorites .tile:first-child', .1);
  await page.mouse.up();
  await first('Notes');
  await page.keyboard.down('Alt');
  await dragFavorite(page, 'Chat', target);
  assert.equal(await page.locator('.tile.drop-into').count(), 0);
  const today = await page.locator('#today .row').first().boundingBox();
  await page.mouse.move(today.x + 8, today.y + 8);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForFunction(() => fx.calls.some(([op, args]) =>
    op === 'tabs.create' && args.url === 'https://chat.example.com/'));
  assert.equal(await stored(), null);
  assert.equal(await dialog.isVisible(), false);
});

test('another window can disable grouping without losing a draft, but changed membership invalidates it', { skip }, async t => {
  const { page, dialog, choose, stored } = await sidebar(t);
  await toggleGrouping(page, dialog, choose, true);
  await dragFavorite(page, 'Calendar', '#favorites .tile[title="Chat"]');
  await page.mouse.up();
  const name = dialog.getByPlaceholder('Folder name');
  await name.fill('Draft');
  const other = await page.context().newPage();
  await other.goto(await suite.base() + '/workspace.css');
  await other.evaluate(() => localStorage.removeItem('workspace.favoriteFolders.drag.v1'));
  await dialog.locator('.favorite-folder-drag input:not(:checked)').waitFor();
  assert.equal(await name.inputValue(), 'Draft');
  const saved = [{ id: 'new', name: 'Shared', ids: ['v-chat'] }];
  await other.evaluate(({ key, saved }) => localStorage.setItem(key, JSON.stringify(saved)), { key, saved });
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), saved);
});

test('a blocked preference write leaves grouping off and reports the error in the dialog', { skip }, async t => {
  const { page, dialog } = await sidebar(t);
  await page.locator('#organize-tabs').click();
  await page.getByRole('menuitem', { name: /New favorite folder/ }).click();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError'); };
  });
  const toggle = dialog.getByRole('checkbox', { name: /Drag favorites/ });
  await toggle.click();
  assert.equal(await toggle.isChecked(), false);
  assert.match(await dialog.getByRole('alert').innerText(), /save the drag setting/);
});
