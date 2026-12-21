import test from 'node:test';
import assert from 'node:assert/strict';
import { addEntry, addFolder, defaultStore, moveNode, normalizeStore, removeNode, renameNode } from '../../features/ai/extension/workspace-store.js';
import { refreshPrFolder, registerPrFolders } from '../../features/ai/extension/pr-folders.js';
import { launch, skip } from './browser-test-utils.mjs';

const row = (repo, number, completed = false) => ({
  repo, number, completed, url: `https://github.com/${repo}/pull/${number}`, title: 'Change ' + number,
});
const rows = [row('org/b', 3), row('org/a', 1, true), row('org/b', 2)];

test('groups in first-seen order, preserves identities and restores dismissed results only on refresh', () => {
  let store = defaultStore();
  const spaceId = store.spaces[0].id;
  const custom = addFolder(store, spaceId, 'GitHub PRs');
  addEntry(store, spaceId, rows[1], { folderId: custom.id });
  assert.equal(refreshPrFolder(store, spaceId, rows), 3);
  const [folder] = store.spaces[0].pinned;
  assert.deepEqual(folder.children.map(e => e.url), [rows[0].url, rows[2].url, rows[1].url]);
  const [first, second] = folder.children;
  removeNode(store, second.id);
  renameNode(store, folder.id, 'Reviews');
  store = normalizeStore(store);
  const [reviews, untouched] = store.spaces[0].pinned;
  assert.equal(reviews.children.length, 2);
  assert.equal(refreshPrFolder(store, spaceId, rows, true), 2);
  assert.equal(reviews.name, 'Reviews');
  assert.equal(reviews.children[0].id, first.id);
  assert.equal(reviews.children[1].url, second.url);
  assert.deepEqual(untouched, custom);
});

test('empty scans leave the folder alone and completed-only scans retain personal, renamed and moved pins', () => {
  const store = defaultStore();
  const spaceId = store.spaces[0].id;
  refreshPrFolder(store, spaceId, rows);
  const [folder] = store.spaces[0].pinned;
  const [first, second] = folder.children;
  const manual = addEntry(store, spaceId, { url: 'https://example.org/' }, { folderId: folder.id });
  renameNode(store, first.id, 'Keep');
  moveNode(store, second.id, { spaceId });
  const before = structuredClone(store);
  refreshPrFolder(store, spaceId, [], true);
  assert.deepEqual(store, before);
  refreshPrFolder(store, spaceId, [rows[1]], true);
  assert.deepEqual(folder.children, [first, manual]);
  assert.ok(store.spaces[0].pinned.includes(second));
});

test('only a top-frame click on the active regular GitHub list may scan, navigation cancels the write', async () => {
  let click;
  let scans = 0;
  const tab = { id: 8, windowId: 2, url: 'https://github.com/pulls', active: true };
  const info = { menuItemId: 'breezer-pr-refresh', pageUrl: tab.url };
  let reads = 0;
  registerPrFolders({
    runtime: { onInstalled: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    scripting: { async executeScript() { scans++; return [{ result: rows }]; } },
    tabs: { async get() { return { ...tab, url: 'https://example.org/' }; } },
    storage: { session: { get() { reads++; } } },
  });
  for (const patch of [{ active: false }, { incognito: true }, { url: 'https://github.com.evil/pulls' }, { url: 'https://github.com/a/b/pull/1' }]) {
    await click({ ...info, pageUrl: patch.url ?? tab.url }, { ...tab, ...patch });
  }
  await click({ ...info, frameId: 2 }, tab);
  await click({ ...info, menuItemId: 'other' }, tab);
  await click({ ...info, pageUrl: 'https://github.com/pulls?q=other' }, tab);
  assert.equal(scans, 0);
  await click(info, tab);
  assert.equal(scans, 0);
  assert.equal(reads, 0);
});

test('synthetic GitHub page refreshes only the current space and strips query strings', { skip }, async t => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = 'https://github.com/org/repo/pulls?q=is%3Apr';
  await page.route('**/*', route => route.request().url() === url ? route.fulfill({
    contentType: 'text/html', body: `<main>
      <div class="js-issue-row"><a href="/org/repo/pull/5?foo=bar#comment">New change</a></div>
      <li><a href="/org/repo/pull/5">Duplicate</a></li>
      <li><a href="https://example.org/org/repo/pull/2">External</a></li>
      <li hidden><a href="/org/repo/pull/9">Hidden</a></li>
      <li><a href="/org/repo/pull/1/files">Files</a></li>
      <li><svg class="octicon-git-merge"></svg><a href="/org/repo/pull/8">Merged</a></li>
      <li><svg class="octicon-git-pull-request-closed"></svg><a href="/org/repo/pull/6">Closed</a></li>
    </main>`,
  }) : route.abort());
  await page.goto(url);
  let click;
  const store = defaultStore();
  store.spaces.push({ ...store.spaces[0], id: 'work', name: 'Work', pinned: [] });
  const data = { 'workspace.v1': store, 'workspace.window.2': { activeSpaceId: 'work' } };
  const area = {
    async get(keys) { return structuredClone(Object.fromEntries([keys].flat().map(key => [key, data[key]]))); },
    async set(values) { Object.assign(data, structuredClone(values)); },
  };
  const tab = { id: 8, windowId: 2, url, active: true };
  registerPrFolders({
    runtime: { onInstalled: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    scripting: { async executeScript({ func, args }) { return [{ documentId: 'doc', result: await page.evaluate(func, args[0]) }]; } },
    tabs: { async get() { return tab; } },
    storage: { local: area, session: area },
  });
  await click({ menuItemId: 'breezer-pr-refresh', pageUrl: url }, tab);
  assert.equal(data['workspace.v1'].spaces[0].pinned.length, 0);
  const children = () => data['workspace.v1'].spaces[1].pinned[0].children;
  assert.equal(children().length, 3);
  await click({ menuItemId: 'breezer-pr-unfinished', pageUrl: url }, tab);
  assert.deepEqual(children().map(e => e.url), ['https://github.com/org/repo/pull/5']);
  assert.equal(children()[0].title, 'org/repo#5 · New change');
  assert.equal(await page.getByRole('status').count(), 2);
});

test('excluding a repository preserves replacement pages, renamed and ordinary pins', () => {
  const store = defaultStore();
  const space = store.spaces[0];
  refreshPrFolder(store, space.id, rows);
  const [folder] = space.pinned;
  const [changed, renamed] = folder.children;
  changed.url = 'https://example.org/replacement';
  renameNode(store, renamed.id, 'Keep');
  const personal = addEntry(store, space.id, rows[0], { folderId: folder.id });
  const expected = structuredClone([changed, renamed, personal]);
  refreshPrFolder(store, space.id, rows, false, new Set(['org/b', 'org/a']));
  assert.deepEqual(folder.children, expected);
});

test('repository menus persist exact profile-local exclusions and restore only on manual refresh', async () => {
  const visible = [row('Org/App', 1), row('org/app-tools', 2), row('other/app', 3), row('org/private', 4)];
  const profile = {};
  const menus = new Map();
  function start(data) {
    let click, install, tab;
    const area = {
      async get(keys) { return structuredClone(Object.fromEntries([keys].flat().map(key => [key, data[key]]))); },
      async set(values) { Object.assign(data, structuredClone(values)); },
      async remove(key) { delete data[key]; },
    };
    registerPrFolders({
      runtime: { onInstalled: { addListener(fn) { install = fn; } } },
      contextMenus: {
        remove(id, done) { menus.delete(id); done(); },
        create(item) { menus.set(item.id, item); },
        onClicked: { addListener(fn) { click = fn; } },
      },
      scripting: { async executeScript({ func }) {
        return func.name === 'readPullRequests' ? [{ documentId: 'doc', result: { login: '', rows: visible } }] : [];
      } },
      tabs: { async get() { return tab; } },
      storage: { local: area, session: area },
    });
    install();
    return (action, path = 'pulls', patch = {}) => {
      tab = { id: 8, windowId: 2, active: true, url: 'https://github.com/' + path, ...patch };
      return click({ menuItemId: 'breezer-pr-' + action, pageUrl: tab.url }, tab);
    };
  }
  const click = start(profile);
  for (const action of ['exclude', 'restore']) {
    assert.deepEqual(menus.get('breezer-pr-' + action).documentUrlPatterns, ['https://github.com/*/*/pulls*']);
  }
  await click('exclude');
  await click('exclude', 'org/app/pulls', { incognito: true });
  await click('exclude', 'org/app/pulls', { pendingUrl: 'https://example.org/' });
  await click('exclude', 'org/app/pulls/1');
  assert.deepEqual(profile, {});
  await click('refresh');
  const folder = data => data['workspace.v1'].spaces[0].pinned[0];
  const urls = data => folder(data).children.map(entry => entry.url);
  removeNode(profile['workspace.v1'], folder(profile).children[0].id);
  const before = structuredClone(folder(profile));
  await click('exclude', 'org/APP/pulls?q=secret');
  await click('exclude', 'org/private/pulls');
  assert.deepEqual(folder(profile), before);
  assert.ok(!JSON.stringify(profile).includes('secret'));
  const restarted = start(profile);
  await restarted('refresh');
  assert.deepEqual(urls(profile), [visible[1].url, visible[2].url]);
  const other = {};
  await start(other)('refresh');
  assert.deepEqual(urls(other), visible.map(entry => entry.url));
  await restarted('restore', 'ORG/app/pulls/');
  assert.deepEqual(urls(profile), [visible[1].url, visible[2].url]);
  await restarted('refresh');
  assert.deepEqual(urls(profile), visible.slice(0, 3).map(entry => entry.url));
});

test('cycles, forks, multiple parents and duplicate results stay in list order beside valid stacks', () => {
  const store = defaultStore();
  const space = store.spaces[0];
  const linked = (n, ...parents) => ({ ...row('org/app', n), parents: parents.map(p => row('org/app', p).url) });
  const results = [
    linked(2, 1), linked(4, 3), linked(6, 5), linked(9, 8, 7), linked(11, 10),
    linked(1, 2), linked(3), linked(12, 3), linked(5), linked(7), linked(8),
    { ...linked(10), ambiguous: true },
  ];
  refreshPrFolder(store, space.id, results);
  assert.deepEqual(space.pinned[0].children.map(entry => Number(entry.url.split('/').pop())),
    [2, 4, 5, 6, 9, 11, 1, 3, 12, 7, 8, 10]);
});
