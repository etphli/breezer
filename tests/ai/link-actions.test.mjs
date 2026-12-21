import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLink, registerLinkActions, toggleCompact } from '../../features/ai/extension/link-actions.js';

test('clean links preserve raw spelling, repeats, fragments, and functional parameters', () => {
  const original = 'https://example.org/file?ref=A%20B&UTM_SOURCE=test&id=5&gcl%69d=ad&id=4&flag#?fbclid=f';
  assert.equal(cleanLink(original), 'https://example.org/file?ref=A%20B&id=5&id=4&flag#?fbclid=f');
  assert.equal(cleanLink('http://localhost/?utm_content=one&fbclid=2#here'), 'http://localhost/#here');
  for (const url of ['https://a/#?utm_source=1', 'https://a/?utm_source=1&X-Amz-Signature=x',
    'https://a/?%GG&fbclid=1', 'https://a/?si=1&ref=me&source=X', 'file:///abc?utm_medium=2']) {
    assert.equal(cleanLink(url), url);
  }
});

test('compact transfer refuses inactive, navigated or private tabs', async () => {
  const tab = { id: 5, windowId: 42, url: 'https://example.org/', active: true, incognito: false };
  const api = { tabs: { get: async () => tab }, windows: {
    get: async () => ({ id: 42, type: 'normal', incognito: false }), create: () => assert.fail('unexpected transfer'),
  } };
  for (const change of [{ incognito: true }, { url: 'chrome://settings/' }, { url: 'https://other.org/' }]) {
    await toggleCompact(api, { ...tab, ...change });
  }
  await toggleCompact({ ...api, tabs: { get: async () => ({ ...tab, active: false }) } }, tab);
});

test('only the matching compact popup can return a tab, without splitting a group', async () => {
  const tab = { id: 5, windowId: 42, index: 1, active: true, incognito: false, url: 'https://example.org/private' };
  let saved = {};
  const created = [], moved = [];
  const api = {
    storage: { session: { get: async () => saved, set: async data => { saved = data; } } },
    windows: {
      get: async id => id === 42
        ? { id, type: 'normal', incognito: false, tabs: [{ groupId: 3 }, { groupId: 3 }, { groupId: -1 }] }
        : { id, type: 'popup', incognito: false },
      create: async options => { created.push(options); return { id: 70 }; },
      update: async (id, options) => { assert.equal(id, 42); assert.deepEqual(options, { focused: true }); },
    },
    tabs: {
      get: async () => tab,
      move: async (id, options) => moved.push({ id, ...options }),
      update: async (id, options) => { assert.equal(id, 5); assert.deepEqual(options, { active: true }); },
    },
  };
  await toggleCompact(api, tab);
  assert.deepEqual(saved.compactTabOrigins, [{ tabId: 5, popupId: 70, windowId: 42, index: 1 }]);
  tab.windowId = 71;
  await toggleCompact(api, tab);
  assert.deepEqual(created[1], { tabId: 5, type: 'normal', focused: true });
  assert.deepEqual(moved, []);

  tab.windowId = 70;
  await toggleCompact(api, tab);
  assert.deepEqual(moved, [{ id: 5, windowId: 42, index: 2 }]);
  assert.deepEqual(saved.compactTabOrigins, []);
});

test('compact origins stay bounded across concurrent transfers and abandoned popups', async () => {
  let saved = {};
  const tabs = Array.from({ length: 66 }, (_, id) =>
    ({ id, windowId: 42, index: 0, active: true, incognito: false, url: 'https://example.org/' }));
  const api = {
    storage: { session: { get: async () => saved, set: async data => { saved = data; } } },
    windows: {
      get: async id => ({ id, type: 'normal', incognito: false }),
      create: async ({ tabId }) => ({ id: 100 + tabId }),
    },
    tabs: { get: async id => tabs[id] },
  };
  await Promise.all(tabs.map(tab => toggleCompact(api, tab)));
  assert.deepEqual(saved.compactTabOrigins.map(entry => entry.tabId), tabs.slice(-64).map(tab => tab.id));
});

test('compact link menu preserves the window and insertion point beside its source', async () => {
  let clicked;
  const source = { id: 9, windowId: 4, index: 3, url: 'https://source.test/', active: true, incognito: false };
  const saved = {};
  const api = {
    runtime: { onInstalled: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    contextMenus: { onClicked: { addListener(fn) { clicked = fn; } } },
    storage: { session: { get: async () => saved, set: async value => Object.assign(saved, value) } },
    windows: {
      get: async id => ({ id, type: id === 4 ? 'normal' : 'popup', incognito: false, tabs: [source] }),
      create: async () => saved.compactTabOrigins ? { id: 8, tabs: [{ id: 16 }] } : { id: 7, tabs: [{ id: 15 }] },
    },
  };
  api.tabs = { get: async () => source };
  registerLinkActions(api);
  await clicked({ menuItemId: 'breezer-compact-link', pageUrl: source.url, linkUrl: 'https://target.test/' }, source);
  assert.deepEqual(saved.compactTabOrigins, [{ tabId: 15, popupId: 7, windowId: 4, index: 4, sourceId: 9 }]);
  const popup = { ...source, id: 15, windowId: 7, index: 0, url: 'https://target.test/' };
  await clicked({ menuItemId: 'breezer-compact-link', pageUrl: popup.url, linkUrl: 'https://child.test/' }, popup);
  assert.deepEqual(saved.compactTabOrigins[1], { tabId: 16, popupId: 8, windowId: 4, index: 1, sourceId: 9 });
});
