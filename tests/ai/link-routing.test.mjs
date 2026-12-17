import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePattern, registerLinkRouting, resolveRoute, ROUTING_KEY } from '../../features/ai/extension/link-routing.js';

test('match literal host, subdomain or normalized URL prefix without crossing origins', () => {
  const matches = (pattern, url) => compilePattern(pattern)(new URL(url));
  assert.ok(matches('Example.org', 'https://example.org:8443/path'));
  assert.ok(matches('*.example.org', 'https://a.b.example.org/'));
  assert.ok(!matches('*.example.org', 'https://example.org/'));
  assert.ok(!matches('*.example.org', 'https://badexample.org/'));
  assert.ok(!matches('example.org', 'https://a.example.org/'));
  assert.ok(matches('https://example.org/docs/', 'https://example.org/docs/a?b=2'));
  assert.ok(!matches('https://example.org', 'https://example.org.evil/'));
  assert.ok(!matches('https://example.org', 'http://example.org/'));
  for (const input of ['.*', '*', 'example.org/path', 'https://*.org', 'https://u:p@example.org/', '(a+)+$', 'a'.repeat(1025)]) {
    assert.equal(compilePattern(input), null);
  }
});

test('unknown sources skip app rules, missing destinations use fallback then tab', () => {
  const config = { rules: [
    { pattern: 'example.org', source: 'Breezer', target: 'space:old' },
    { pattern: 'example.org', target: 'popup' },
  ], fallback: 'window' };
  const url = 'https://example.org/';
  assert.deepEqual(resolveRoute(url, config, []), { index: 1, target: 'popup' });
  assert.deepEqual(resolveRoute(url, config, [], 'Breezer'), { index: -1, target: 'window' });
  config.fallback = 'space:gone';
  assert.deepEqual(resolveRoute(url, config, [], 'Breezer'), { index: -1, target: 'tab' });
  for (const value of ['javascript:alert(1)', 'file:///secret', 'https://name@example.org', 'http://', 'chrome://settings']) {
    assert.equal(resolveRoute(value, config, []), null);
  }
});

test('only the chosen web-link command in a regular active tab opens a destination', async () => {
  let install, click, menu, fallback;
  const opened = [];
  const create = async options => opened.push(options);
  registerLinkRouting({
    runtime: { onInstalled: { addListener(fn) { install = fn; } } },
    contextMenus: {
      remove(id, done) { done(); }, create(item) { menu = item; },
      onClicked: { addListener(fn) { click = fn; } },
    },
    storage: { local: { async get(key) { assert.equal(key, ROUTING_KEY); return { [key]: { fallback } }; } } },
    tabs: { create }, windows: { create },
  });
  install();
  assert.deepEqual(menu.contexts, ['link']);
  const tab = { windowId: 42, active: true, url: 'https://source.example/' };
  const url = 'https://target.example/page?x=1#here';
  const info = { pageUrl: tab.url, linkUrl: url, menuItemId: menu.id };
  await click({ ...info, menuItemId: 'other' }, tab);
  await click({ ...info, linkUrl: 'data:text/plain,hello' }, tab);
  await click(info, { ...tab, incognito: true });
  await click(info, { ...tab, active: false });
  await click(info, { ...tab, url: 'https://changed.example/' });
  assert.deepEqual(opened, []);
  for (fallback of ['tab', 'window', 'popup']) await click(info, tab);
  assert.deepEqual(opened, [
    { url, windowId: 42, active: true },
    { url, type: 'normal', focused: true },
    { url, type: 'popup', width: 620, height: 720, focused: true },
  ]);
});

function groupFixture() {
  const source = { windowId: 42, incognito: false, active: true, url: 'https://source.example/' };
  const info = { menuItemId: 'breezer-route-link', pageUrl: source.url, linkUrl: 'https://target.example/' };
  const config = { rules: [{ pattern: 'target.example', target: 'group:Docs' }], fallback: 'window' };
  const win = { id: 42, type: 'normal', incognito: false };
  const groups = [
    { id: 20, title: 'Docs', windowId: 99 },
    { id: 21, title: 'Docs', windowId: 42 },
    { id: 22, title: '  ', windowId: 42 },
  ];
  const actions = [];
  let click, tab;
  const api = {
    runtime: { onInstalled: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    storage: { local: { async get(key) { return { [key]: config }; } } },
    windows: { async get() { return win; }, async create(options) { actions.push(['window', options]); } },
    tabGroups: { async query(options) { actions.push(['query', options]); return groups; } },
    tabs: {
      async create(options) {
        actions.push(['create', options]);
        tab = { ...options, id: 8, incognito: false };
        return tab;
      },
      async group(options) {
        actions.push(['group', options]);
        tab.groupId = options.groupId;
        return tab.groupId;
      },
      async get() { return tab; },
      async update(id, options) { actions.push(['update', id, options]); },
      async remove(id) { actions.push(['remove', id]); },
    },
  };
  registerLinkRouting(api);
  return { api, actions, source, win, groups, config, run: () => click(info, source) };
}

test('a group fallback uses only the regular source window and navigates after verifying membership', async () => {
  const { config, actions, run } = groupFixture();
  config.fallback = config.rules.pop().target;
  await run();
  assert.deepEqual(actions, [
    ['query', { windowId: 42 }],
    ['create', { windowId: 42, url: 'about:blank', active: false }],
    ['group', { tabIds: 8, groupId: 21 }],
    ['query', { windowId: 42 }],
    ['update', 8, { url: 'https://target.example/', active: true }],
  ]);
});

test('private, non-normal and mismatched source windows never query group names', async () => {
  const { source, win, run, actions } = groupFixture();
  source.incognito = true;
  await run();
  source.incognito = false;
  win.incognito = true;
  await run();
  win.incognito = false;
  win.type = 'popup';
  await run();
  win.type = 'normal';
  win.id = 99;
  await run();
  assert.deepEqual(actions, []);
});

test('stale group IDs, duplicates and misplaced tabs discard the blank tab without navigating', async () => {
  for (const change of [
    ({ groups }) => { groups[1].id = 31; },
    ({ groups }) => { groups[1].windowId = 99; },
    ({ groups }) => { groups.push({ id: 31, title: ' Docs ', windowId: 42 }); },
    ({ tab }) => { tab.groupId = -1; },
    ({ tab }) => { tab.windowId = 99; },
    ({ tab }) => { tab.incognito = true; },
  ]) {
    const { api, groups, actions, run } = groupFixture();
    const group = api.tabs.group;
    api.tabs.group = async options => {
      const id = await group(options);
      change({ groups, tab: await api.tabs.get() });
      return id;
    };
    await run();
    assert.deepEqual(actions.map(([name]) => name), ['query', 'create', 'group', 'query', 'remove']);
  }
});
