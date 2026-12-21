import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePattern, registerLinkRouting, resolveRoute, ROUTING_KEY, shadowedRules } from '../../features/ai/extension/link-routing.js';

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
  for (const input of ['.*', '**', '*.', 'https://*', 'example.org/path', 'https://*.org', 'https://u:p@example.org/', '(a+)+$', 'a'.repeat(1025)]) {
    assert.equal(compilePattern(input), null);
  }
});

test('unknown sources skip app rules, missing destinations use fallback then tab', () => {
  const config = { rules: [
    { pattern: 'example.org', source: 'Breezer', target: 'space:old' },
    { pattern: 'example.org', target: 'popup' },
  ], fallback: 'window' };
  const url = 'https://example.org/';
  assert.deepEqual(resolveRoute(url, config, []), { index: 1, target: 'popup', overlaps: [] });
  assert.deepEqual(resolveRoute(url, config, [], 'Breezer'), { index: -1, target: 'window', overlaps: [1], unavailable: 0 });
  config.fallback = 'space:gone';
  assert.deepEqual(resolveRoute(url, config, [], 'Breezer'), { index: -1, target: 'tab', overlaps: [1], unavailable: 0 });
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
    tabs: { create }, windows: { create, async get(id) { return { id, type: 'normal', incognito: false }; } },
  });
  install();
  assert.deepEqual(menu.contexts, ['link']);
  const tab = { windowId: 42, index: 3, active: true, incognito: false, url: 'https://source.example/' };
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

test('a catch-all wins for its source, shadows later rules and leaves other sources to their rules', () => {
  const matches = (pattern, url) => compilePattern(pattern)(new URL(url));
  assert.ok(matches('*', 'http://anything.test:8080/x?y#z'));
  const rules = [
    { pattern: 'https://docs.example.org/api/', target: 'popup' },
    { pattern: '*', source: 'Breezer', target: 'window' },
    { pattern: '*.example.org', target: 'tab' },
    { pattern: 'docs.example.org', source: 'Breezer', target: 'popup' },
    { pattern: 'https://docs.example.org/api/v2/', target: 'tab' },
    { pattern: 'example.org', target: 'tab' },
    { pattern: 'https://example.org/a', target: 'window' },
    { pattern: '*', target: 'popup' },
    { pattern: 'other.test', target: 'window' },
  ];
  // Rule 4 is unreachable for Breezer only because of rule 2. Rule 5 sits
  // under rule 1's prefix. Rule 7 is under rule 6's host. Rule 9 follows *.
  assert.deepEqual(shadowedRules(rules), [-1, -1, -1, 1, 0, -1, 5, -1, 7]);
  const config = { rules, fallback: 'tab' };
  assert.deepEqual(resolveRoute('https://docs.example.org/api/v2/x', config, [], 'Breezer'),
    { index: 0, target: 'popup', overlaps: [1, 2, 3, 4, 7] });
  assert.deepEqual(resolveRoute('https://news.test/', config, [], 'Breezer'), { index: 1, target: 'window', overlaps: [7] });
  assert.deepEqual(resolveRoute('https://news.test/', config, [], ''), { index: 7, target: 'popup', overlaps: [] });
  assert.deepEqual(resolveRoute('https://example.org/a/b', config, [], ''), { index: 5, target: 'tab', overlaps: [6, 7] });
  assert.deepEqual(shadowedRules([{ pattern: '*.a.org' }, { pattern: '*.b.a.org' }, { pattern: 'a.org' }, { pattern: 'bad pattern' }]),
    [-1, 0, -1, -1]);
});

function popupFixture({ origin = { windowId: 42, index: 2 }, home = { id: 42, type: 'normal', incognito: false } } = {}) {
  const calls = [];
  let click;
  const session = { compactTabOrigins: origin ? [{ tabId: 9, popupId: 70, ...origin }] : [] };
  const windows = { 70: { id: 70, type: 'popup', incognito: false }, 42: home && { ...home, tabs: [] } };
  const config = { rules: [], fallback: 'tab' };
  registerLinkRouting({
    runtime: { onInstalled: { addListener() {} }, async sendMessage(message) { calls.push(['message', message]); } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    storage: {
      local: { async get(key) { return { [key]: key === ROUTING_KEY ? config : { spaces: [{ id: 'work' }] } }; } },
      session: { async get() { return session; }, async set(value) { calls.push(['session', value]); Object.assign(session, value); } },
    },
    windows: {
      async get(id) { if (!windows[id]) throw new Error('No window'); return windows[id]; },
      async create(options) { calls.push(['window', options]); return { id: 80, tabs: [{ id: 81 }] }; },
      async update(id, options) { calls.push(['focus', id, options]); },
    },
    tabGroups: { async query() { return [{ windowId: 42, id: 11, title: 'Docs' }]; } },
    tabs: {
      async create(options) { calls.push(['tab', options]); return { id: 12, windowId: 42, incognito: false }; },
      async group() { return 11; },
      async get() { return { groupId: 11, windowId: 42, incognito: false, url: 'about:blank' }; },
      async update(id, options) { calls.push(['update', id, options]); },
    },
  });
  const tab = { id: 9, windowId: 70, index: 0, active: true, incognito: false, url: 'https://source.example/' };
  const run = target => {
    config.fallback = target;
    calls.length = 0;
    return click({ menuItemId: 'breezer-route-link', pageUrl: tab.url, linkUrl: 'https://target.example/' }, tab).then(() => calls);
  };
  return { run };
}

test('links routed from a compact window open in its origin window, never a window Chromium picks', async () => {
  const { run } = popupFixture();
  assert.deepEqual(await run('tab'), [
    ['tab', { url: 'https://target.example/', windowId: 42, active: true }],
    ['focus', 42, { focused: true }],
  ]);
  assert.deepEqual((await run('group:Docs')).slice(-2), [
    ['update', 12, { url: 'https://target.example/', active: true }],
    ['focus', 42, { focused: true }],
  ]);
  assert.deepEqual(await run('group:Missing'), []);
  const space = await run('space:work');
  assert.deepEqual(space.slice(2), [
    ['session', { 'workspace.open-space.42': { spaceId: 'work', tabId: 12 } }],
    ['message', { type: 'breezer.workspace.open-space', windowId: 42, request: { spaceId: 'work', tabId: 12 } }],
  ]);
  // A routed popup from a compact window returns beside the original page.
  const popup = await run('popup');
  assert.deepEqual(popup[0], ['window', { type: 'popup', width: 620, height: 720, focused: true, url: 'https://target.example/' }]);
  assert.deepEqual(popup[1][1].compactTabOrigins.at(-1), { tabId: 81, popupId: 80, windowId: 42, index: 2 });
});

test('a compact window whose origin is gone, private or not regular opens a new window instead', async () => {
  for (const options of [{ origin: null }, { home: null }, { home: { id: 42, type: 'normal', incognito: true } },
    { home: { id: 42, type: 'popup', incognito: false } }]) {
    const { run } = popupFixture(options);
    assert.deepEqual(await run('tab'), [['window', { url: 'https://target.example/', type: 'normal', focused: true }]]);
    const space = await run('space:work');
    assert.deepEqual(space.slice(1), [
      ['session', { 'workspace.open-space.80': { spaceId: 'work', tabId: 81 } }],
      ['message', { type: 'breezer.workspace.open-space', windowId: 80, request: { spaceId: 'work', tabId: 81 } }],
    ]);
    assert.deepEqual((await run('group:Docs')), []);
  }
});

test('a popup routed from a regular tab records a return beside that tab', async () => {
  const calls = [];
  let click;
  const session = {};
  registerLinkRouting({
    runtime: { onInstalled: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { click = fn; } } },
    storage: {
      local: { async get(key) { return { [key]: { rules: [{ pattern: '*', target: 'popup' }] } }; } },
      session: { async get() { return session; }, async set(value) { calls.push(value); Object.assign(session, value); } },
    },
    windows: {
      async get(id) { return { id, type: 'normal', incognito: false }; },
      async create() { return { id: 80, tabs: [{ id: 81 }] }; },
    },
  });
  const tab = { id: 3, windowId: 42, index: 4, active: true, incognito: false, url: 'https://source.example/' };
  await click({ menuItemId: 'breezer-route-link', pageUrl: tab.url, linkUrl: 'https://a.test/' }, tab);
  assert.deepEqual(calls, [{ compactTabOrigins: [{ tabId: 81, popupId: 80, windowId: 42, index: 5, sourceId: 3 }] }]);
});
