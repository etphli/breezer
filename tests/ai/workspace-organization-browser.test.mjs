import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSuite, collectErrors, skip, captureScreenshot, evidenceDir } from './browser-test-utils.mjs';
import { seed, installFixture } from './workspace-browser-fixture.mjs';

const suite = browserSuite();
async function sidebar(initial = seed()) {
  initial.tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned)).forEach((tab, i) => { tab.index = i; });
  const page = await (await suite.browser()).newPage({ viewport: { width: 235, height: 700 } });
  page.setDefaultTimeout(4500);
  await page.addInitScript(installFixture, { seed: initial, bridge: true });
  await page.addInitScript(() => {
    chrome.tabs.discard = async id => {
      fx.calls.push(['discard', id]);
      const tab = fx.tabs.find(t => t.id === id);
      tab.discarded = true;
      fx.fire('tabs.onUpdated', id, { discarded: true }, tab);
      return tab;
    };
    chrome.tabs.group = async ({ tabIds, groupId = 101 }) => {
      for (const id of tabIds) fx.tabs.find(t => t.id === id).groupId = groupId;
      return groupId;
    };
    chrome.tabGroups = {
      get: async () => ({ title: 'Drafts', color: 'red', collapsed: true }),
      update: async (id, data) => { fx.calls.push(['group', id, data]); },
    };
  });
  const errors = collectErrors(page);
  await page.goto(`${await suite.base()}/workspace.html#/sidebar?w=7`);
  const organize = page.getByRole('button', { name: 'Organize tabs' });
  await organize.waitFor();
  const choose = name => page.getByRole('menuitem', { name, exact: true }).click();
  const undo = () => page.locator('#toast-action').click();
  const ids = () => page.evaluate(() => fx.tabs.map(t => t.id));
  return { page, errors, organize, choose, undo, ids };
}

test('selective Clear recovers a large group in position after reopening the sidebar', { skip }, async () => {
  const initial = seed();
  initial.tabs.find(t => t.id === 5).audible = true;
  const grouped = [initial.tabs.find(t => t.id === 4)];
  for (let i = 0; i < 40; i++) {
    const tab = { ...grouped[0], id: i + 20, url: 'https://docs.example.com/' + i };
    initial.tabs.splice(4 + i, 0, tab);
    initial.local['workspace.members.v1'].tabs[tab.id] = { s: 'space-work', k: 'S1', u: tab.url };
    grouped.push(tab);
  }
  for (const tab of grouped) tab.groupId = 91;
  const { page, errors, organize, choose, ids } = await sidebar(initial);
  await page.locator('#clear-today').click();
  await page.getByText('Closed 41 tabs.').waitFor();
  assert.deepEqual(await ids(), [1, 2, 8, 3, 5, 6, 7]);
  await page.reload();
  await organize.click();
  await page.getByRole('menuitem', { name: 'Recently Cleaned' }).waitFor();
  await captureScreenshot(page, { path: evidenceDir() + '/workspace-organization.png' });
  await choose('Recently Cleaned');
  await page.getByRole('menuitem', { name: /Restore 41 tabs/ }).click();
  await page.waitForFunction(() => fx.calls.some(([name]) => name === 'group'));
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(t => t.url)), initial.tabs.map(t => t.url));
  assert.equal(await page.evaluate(() => fx.tabs.filter(t => t.groupId === 101).length), 41);
  assert.deepEqual(await page.evaluate(() => fx.calls.find(([name]) => name === 'group')),
    ['group', 101, { title: 'Drafts', color: 'red', collapsed: true }]);
  await organize.click();
  assert.equal(await page.getByRole('menuitem', { name: 'Recently Cleaned' }).getAttribute('aria-disabled'), 'true');
  assert.deepEqual(errors, []);
});

test('ordinary duplicates keep the active copy, restore exact slots and leave pins alone', { skip }, async () => {
  const initial = seed();
  for (const tab of initial.tabs.filter(t => [4, 5].includes(t.id))) tab.url = initial.tabs[2].url;
  const { page, errors, organize, choose, undo, ids } = await sidebar(initial);
  await organize.click();
  await choose('Close duplicates');
  await page.getByText('Closed 2 tabs.').waitFor();
  assert.deepEqual(await ids(), [1, 2, 8, 3, 6, 7]);
  await undo();
  await page.waitForFunction(() => fx.tabs.length === 8);
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(t => t.url)), initial.tabs.map(t => t.url));
  assert.deepEqual(errors, []);
});

test('sorting and undo keep other spaces fixed, and Tidy reverses only its own changes', { skip }, async () => {
  const initial = seed();
  initial.tabs[2].title = 'Zulu';
  const pins = initial.local['workspace.v1'].spaces[0].pinned;
  pins.push({ kind: 'entry', id: 'more', title: 'More', url: 'https://linear.app/two' });
  const { page, errors, organize, choose, undo, ids } = await sidebar(initial);
  const before = await ids();
  await organize.click();
  await choose('Sort by title');
  await page.getByText('Sorted by title.').waitFor();
  assert.deepEqual(await ids(), [1, 2, 8, 4, 5, 3, 6, 7]);
  await undo();
  await page.waitForFunction(() => fx.tabs[3].id === 3 && fx.tabs[4].id === 4);
  assert.deepEqual(await ids(), before);
  await organize.click();
  await choose('Tidy pins');
  await page.getByText('Tidied pins.').waitFor();
  await page.getByText('linear.app', { exact: true }).waitFor();
  await undo();
  await page.waitForFunction(() => fx.local['workspace.v1'].spaces[0].pinned.length === 3);
  assert.deepEqual(await page.evaluate(() => fx.local['workspace.v1'].spaces[0].pinned), pins);
  assert.deepEqual(errors, []);
});

test('single, group, folder and bulk sleep protect active and audible tabs', { skip }, async () => {
  const initial = seed();
  for (const tab of initial.tabs.filter(t => [3, 4, 5].includes(t.id))) tab.groupId = 3;
  initial.tabs[4].audible = true;
  const { page, errors, choose, organize } = await sidebar(initial);
  page.on('dialog', dialog => dialog.accept());
  const sleep = async (selector, command, id) => {
    await page.locator(selector).click({ button: 'right' });
    await choose(command);
    await page.waitForFunction(id => fx.tabs.some(t => t.id === id && t.discarded), id);
  };
  await sleep('[data-key="t:3"]', 'Sleep group', 4);
  await sleep('[data-key="e:e-linear"]', 'Sleep tab', 1);
  await sleep('[data-key="f:f-design"] .folder-row', 'Sleep folder', 2);
  await organize.click();
  await choose('Sleep background tabs');
  await page.getByText('No eligible background tabs.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'discard').map(c => c[1])), [4, 1, 2]);
  assert.deepEqual(errors, []);
});

test('custom cleanup age and hidden tips are device-local, and failed restores remain available', { skip }, async () => {
  const initial = seed();
  initial.tabs[3].lastAccessed = Date.now() - 3600000 * 5;
  initial.tabs[4].lastAccessed = Date.now() - 3600000;
  const { page, errors, choose, organize, undo, ids } = await sidebar(initial);
  page.on('dialog', dialog => dialog.accept('3'));
  await organize.click();
  await choose('Hide cleanup tips');
  await organize.click();
  await page.getByText('Show cleanup tips').waitFor();
  await choose('Clear older tabs…');
  await page.getByText('Closed 1 tab.').waitFor();
  assert.deepEqual(await ids(), [1, 2, 8, 3, 5, 6, 7]);
  assert.equal(await page.evaluate(() => 'cleanupAdviceHidden' in fx.local['workspace.v1'].prefs), false);
  await page.evaluate(() => { fx.failCreate = true; });
  await undo();
  await page.getByText(/Couldn’t restore 1 tab/).waitFor();
  await page.evaluate(() => { fx.failCreate = false; });
  await organize.click();
  await choose('Recently Cleaned');
  await page.getByRole('menuitem', { name: /Restore 1 tab/ }).click();
  await page.waitForFunction(() => fx.tabs.length === 8);
  assert.deepEqual(errors, []);
});

test('sidebar startup leaves discarded pins and ordinary tabs dormant until selection', { skip }, async () => {
  const initial = seed();
  initial.tabs[0].discarded = initial.tabs[3].discarded = true;
  const { page, errors } = await sidebar(initial);
  await page.locator('[data-key="t:4"].discarded').waitFor();
  await page.locator('[data-key="e:e-linear"].discarded').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => ['tabs.create', 'tabs.update', 'discard'].includes(name))), []);
  await page.locator('[data-key="e:e-linear"]').click();
  await page.waitForFunction(() => fx.tabs.find(t => t.id === 1).active);
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'tabs.update')), [['tabs.update', 1, { active: true }]]);
  assert.deepEqual(errors, []);
});

test('cancelled sleep leaves the selection intact, confirmed sleep and bulk sleep use separate targets', { skip }, async () => {
  const initial = seed();
  initial.tabs[2].highlighted = initial.tabs[3].highlighted = true;
  const { page, errors, choose, organize } = await sidebar(initial);
  const selected = async () => {
    await page.locator('[data-key="t:4"]').click({ button: 'right' });
    await choose('Sleep selected tabs');
  };
  page.once('dialog', dialog => dialog.dismiss());
  await selected();
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'discard')), []);
  page.on('dialog', dialog => dialog.accept());
  await selected();
  await page.waitForFunction(() => fx.tabs.find(t => t.id === 4).discarded);
  await organize.click();
  await choose('Sleep background tabs');
  await page.getByText('Put 3 tabs to sleep.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'discard').map(c => c[1])), [4, 2, 1, 5]);
  assert.deepEqual(errors, []);
});

test('collapsed pins show only the current page, without moving it out of its folder', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await organize.click();
  await choose('Collapse pins');
  await page.locator('#pinned.empty').waitFor({ state: 'attached' });
  await page.evaluate(() => chrome.tabs.update(2, { active: true }));
  await page.locator('#pinned > [data-key="e:e-figma"].active').waitFor();
  await page.locator('#pinned .leaving').first().waitFor({ state: 'detached' });
  assert.equal(await page.locator('#pinned .row:visible').count(), 1);
  await organize.click();
  await choose('Show all pins');
  await page.locator('[data-key="f:f-design"] [data-key="e:e-figma"].active').waitFor();
  await page.locator('[data-key="e:e-linear"]').waitFor();
});

test('pin visibility survives a new session independently for each space', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const pins = page.locator('#pinned [data-key="e:e-linear"]');
  await pins.waitFor();
  await organize.click();
  await choose('Collapse pins');
  await page.locator('#pinned.empty').waitFor({ state: 'attached' });
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await organize.click();
  await page.getByRole('menuitem', { name: 'Show all pins' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#spaces [data-key="s:space-personal"]').click();
  await page.locator('#spaces [data-key="s:space-personal"][aria-selected=true]').waitFor();
  await organize.click();
  await page.getByRole('menuitem', { name: 'Collapse pins' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#spaces [data-key="s:space-work"]').click();
  await page.locator('#spaces [data-key="s:space-work"][aria-selected=true]').waitFor();
  await organize.click();
  await choose('Show all pins');
  await pins.waitFor();
  await page.reload();
  await pins.waitFor();
});

test('shortcut honors window scope and no-overlay choice, menu can still reopen the switcher', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const shortcut = id => page.evaluate(windowId => fx.fire('runtime.onMessage', {
    type: 'breezer.workspace.switch-tabs', windowId,
  }), id);
  const dialog = page.getByRole('dialog', { name: 'Switch tabs' });
  await organize.click();
  await choose('Switch tabs…');
  await dialog.getByLabel('Tab layout').selectOption('direct');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await shortcut(8);
  assert.equal(await page.evaluate(() => fx.tabs.find(tab => tab.active).id), 3);
  await shortcut(7);
  await page.waitForFunction(() => !fx.tabs.find(tab => tab.id === 3).active);
  assert.equal(await dialog.isVisible(), false);
  await organize.click();
  await choose('Switch tabs…');
  await dialog.waitFor();
});

test('double-click reload is opt-in and confined to the saved home URL', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => { chrome.tabs.reload = async id => fx.calls.push(['reload', id]); });
  await organize.click();
  await choose('Tab appearance…');
  await choose('Double-click to reload home');
  const tile = page.locator('#favorites [data-key="v:v-cal"]');
  await tile.dblclick();
  await page.waitForFunction(() => fx.calls.some(([name]) => name === 'reload'));
  await page.evaluate(() => {
    const tab = fx.tabs.find(tab => tab.id === 8);
    tab.url += '/other';
    fx.fire('tabs.onUpdated', 8, { url: tab.url }, tab);
  });
  await tile.dblclick();
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'reload')), [['reload', 8]]);
});

test('native profile chooser is invoked directly from the menu or a focused sidebar shortcut', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => {
    chrome.extension = { inIncognitoContext: false };
    chrome.breezerPrivate.showProfileChooser = () => fx.calls.push(['profiles', navigator.userActivation.isActive]);
  });
  await organize.click();
  await choose('Switch profile…');
  await organize.focus();
  await page.keyboard.press('Alt+Shift+KeyP');
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'profiles')), [['profiles', true], ['profiles', true]]);
});

test('numbered profiles and cycling require a focused, non-editable regular sidebar', { skip }, async t => {
  const { page, errors, organize, choose } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => {
    chrome.extension = { inIncognitoContext: false };
    chrome.breezerPrivate.switchProfile = async target => fx.calls.push(['profile', target, navigator.userActivation.isActive]);
  });
  await organize.click();
  await choose('Next profile');
  await organize.focus();
  await page.keyboard.press('Alt+Shift+Digit3');
  await page.keyboard.press('Alt+Shift+BracketLeft');
  await page.evaluate(() => document.body.appendChild(document.createElement('input')).focus());
  await page.keyboard.press('Alt+Shift+Digit4');
  await organize.focus();
  await page.evaluate(() => { chrome.extension.inIncognitoContext = true; });
  await page.keyboard.press('Alt+Shift+Digit5');
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'profile')),
    [['profile', 0, true], ['profile', 3, true], ['profile', -1, true]]);
});

test('split editing targets both original panes and never calls toggle', { skip }, async t => {
  const initial = seed();
  for (const tab of initial.tabs.filter(tab => [3, 4].includes(tab.id))) tab.splitViewId = 12;
  const { page, errors, choose } = await sidebar(initial);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => {
    chrome.breezerPrivate.toggleSplitView = async () => fx.calls.push(['toggle']);
    chrome.breezerPrivate.editSplitView = async (id, peer, action) => fx.calls.push(['edit', id, peer, action]);
  });
  for (const label of ['Stack vertically', 'Side by side', 'Swap panes', 'Equal sizes', 'Exit Split View']) {
    await page.locator('[data-key="t:3"]').click({ button: 'right' });
    if (label !== 'Exit Split View') await page.getByRole('menuitem', { name: 'Split layout' }).hover();
    await choose(label);
  }
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'edit' || name === 'toggle')),
    ['stack', 'sideBySide', 'swap', 'equalize', 'exit'].map(action => ['edit', 3, 4, action]));
});

test('Network panel shortcut and menu are confined to the active local page', { skip }, async t => {
  const initial = seed();
  const url = 'http://localhost:3000/dashboard';
  initial.tabs.find(tab => tab.id === 3).url = url;
  const { page, errors, organize, choose } = await sidebar(initial);
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => {
    chrome.breezerPrivate.openNetworkPanel = async (id, page) => {
      fx.calls.push(['network', id, page]);
      return true;
    };
  });
  await organize.focus();
  await page.keyboard.press('Alt+Shift+KeyN');
  await page.locator('[data-key="t:3"]').click({ button: 'right' });
  await choose('Open Network panel');
  await page.locator('[data-key="t:4"]').click();
  await page.locator('[data-key="t:4"].active').waitFor();
  await page.keyboard.press('Alt+Shift+KeyN');
  await page.locator('[data-key="t:3"]').click({ button: 'right' });
  assert.equal(await page.getByRole('menuitem', { name: 'Open Network panel' }).count(), 0);
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'network')),
    [['network', 3, url], ['network', 3, url]]);
});

test('modified row drags pair ordinary tabs or copy a live favorite without unpinning', { skip }, async t => {
  const { page, errors } = await sidebar();
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.evaluate(() => {
    chrome.breezerPrivate.createSplitView = async (id, other) => { fx.calls.push(['pair', id, other]); };
  });
  const drag = async (key, source, target) => {
    const from = await page.locator('[data-key="' + source + '"]').boundingBox();
    const to = await page.locator('[data-key="' + target + '"]').boundingBox();
    await page.keyboard.down(key);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 6, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up(key);
  };
  await drag('Shift', 't:4', 't:3');
  await drag('Shift', 't:4', 't:5');
  assert.deepEqual(await page.evaluate(() => fx.calls.filter(([name]) => name === 'pair')), [['pair', 3, 4]]);
  const original = await page.evaluate(() => fx.tabs.find(tab => tab.id === 8).url);
  await drag('Alt', 'v:v-cal', 't:4');
  await page.waitForFunction(() => fx.tabs.length === 9);
  const matches = await page.evaluate(url => fx.tabs.filter(tab => tab.url === url), original);
  assert.equal(matches.length, 2);
  assert.ok(matches.find(tab => tab.id === 8).pinned);
  assert.ok(!matches.find(tab => tab.id !== 8).pinned);
  assert.equal(await page.locator('#sidebar.dragging, .lifted, .drop-into').count(), 0);
});

test('selective Clear restores duplicate URLs in order without closing the selected copy', { skip }, async t => {
  const initial = seed();
  const url = initial.tabs.find(tab => tab.active).url;
  for (const id of [4, 5]) {
    initial.tabs.find(tab => tab.id === id).url = url;
    initial.local['workspace.members.v1'].tabs[id].u = url;
  }
  const { page, errors, undo } = await sidebar(initial);
  t.after(() => page.close());
  await page.locator('#clear-today').click();
  await page.getByText('Closed 2 tabs.').waitFor();
  assert.deepEqual(await page.evaluate(() => fx.tabs.filter(t => t.active).map(t => t.id)), [3]);
  await undo();
  await page.waitForFunction(() => fx.tabs.length === 8);
  assert.deepEqual(await page.evaluate(() => fx.tabs.map(t => t.url)), initial.tabs.map(t => t.url));
  assert.deepEqual(errors, []);
});

test('a protected document stays open while other eligible tabs sleep', { skip }, async () => {
  const { page, errors, choose, organize } = await sidebar();
  page.on('dialog', dialog => dialog.accept());
  await page.evaluate(() => {
    const discard = chrome.tabs.discard;
    chrome.tabs.discard = async id => {
      if (id === 4) throw new Error('Protected tab cannot be discarded.');
      return discard(id);
    };
  });
  await organize.click();
  await choose('Sleep background tabs');
  await page.getByText(/Put .* to sleep\. Skipped 1 tab/).waitFor();
  assert.equal(await page.evaluate(() => !!fx.tabs.find(tab => tab.id === 4).discarded), false);
  assert.ok(await page.evaluate(() => fx.tabs.some(tab => tab.discarded)));
  assert.deepEqual(errors, []);
});
