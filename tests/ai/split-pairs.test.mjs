import test from 'node:test';
import assert from 'node:assert/strict';
import { activePair, reopenPair, splitPairActions } from '../../features/ai/extension/split-pairs.js';
import { seed } from './workspace-browser-fixture.mjs';

const { tabs } = seed();
const left = { ...tabs[2], active: false, splitViewId: 0 };
const right = { ...tabs[3], active: true, splitViewId: 0 };
const urls = [left.url, right.url];

test('save captures only two settled web pages in tab order in the current window', () => {
  assert.deepEqual(activePair([right, left, { ...left, windowId: 9 }], 7),
    [{ id: 3, url: left.url }, { id: 4, url: right.url }]);
  for (const patch of [{ incognito: true }, { pendingUrl: right.url }, { windowId: 9 },
    { splitViewId: -1 }, ...['javascript:alert(1)', 'https://name:pass@example.com/', 'file:///local',
      'chrome://settings/', 'data:text/html,test', 'not a URL'].map(url => ({ url }))]) {
    assert.equal(activePair([right, { ...left, ...patch }], 7), null);
  }
  assert.equal(activePair([right, left, { ...left, id: 55 }], 7), null);
});

test('no unsafe toggle fallback or private-window menu', () => {
  const state = { tabs: new Map([[3, left]]) };
  const api = { breezerPrivate: { toggleSplitView() {} } };
  assert.deepEqual(splitPairActions({ state, api }), []);
  api.breezerPrivate.createSplitView = () => {};
  state.tabs.set(3, { ...left, incognito: true });
  assert.deepEqual(splitPairActions({ state, api }), []);
});

test('a failed split leaves both tabs and retries the same two IDs without opening more', async () => {
  const opened = [], calls = [];
  let retry;
  await reopenPair({
    state: { activeSpaceId: 'work' },
    createTab: async options => ({ id: 40 + opened.push(options) }),
    callBridge: async (...args) => { if (calls.push(args) === 1) throw new Error('Gesture expired'); },
    showToast: (_, label, action) => { assert.equal(label, 'Split'); retry = action; },
  }, { urls });
  await retry();
  assert.deepEqual(opened, urls.map((url, i) => ({ url, spaceId: 'work', active: i === 0 })));
  assert.deepEqual(calls, Array(2).fill(['createSplitView', 41, 42]));
});

test('partial tab creation never attempts a split or discards the first tab', async () => {
  for (const failure of [1, 2]) {
    let count = 0;
    await reopenPair({
      state: {}, createTab: async () => ++count === failure ? null : { id: count },
      callBridge: assert.fail, showToast() {},
    }, { urls });
    assert.equal(count, failure);
  }
});

test('unsafe stored addresses are hidden and a stale choice cannot reopen a removed pair', async () => {
  let pairs = [
    { id: 'a', name: 'Review', urls },
    { id: 'b', name: 'Unsafe', urls: [left.url, 'https://user:secret@example.com/'] },
    { id: 'c', name: 'Broken', urls: [right.url] },
  ];
  let menu, toast;
  const [action] = splitPairActions({
    state: { windowId: 7, tabs: new Map() },
    api: {
      breezerPrivate: { createSplitView() {} },
      storage: { local: { get: async key => ({ [key]: pairs }) } },
      tabs: { query: async () => [] },
    },
    anchor: { getBoundingClientRect() {} },
    openMenu: items => { menu = items; },
    showToast: text => { toast = text; },
    createTab: assert.fail,
  });
  await action.run();
  assert.ok(!menu.some(item => ['Unsafe', 'Broken'].includes(item.label)));
  pairs = [];
  await menu.find(item => item.label === 'Review').run();
  assert.match(toast, /no longer saved/);
});
