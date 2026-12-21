import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabPlacement } from '../../features/ai/extension/tab-placement.js';
import { normalizeStore, setPrefs, tabPreference } from '../../features/ai/extension/workspace-store.js';

function fixture(prefs = {}) {
  const store = normalizeStore({ version: 1 });
  setPrefs(store, prefs);
  const today = [1, 2, 3, 4].map(id => ({ id, windowId: 7, index: id - 1, active: id === 2 }));
  const state = { store, tabs: new Map(today.map(tab => [tab.id, tab])), activeSpaceId: 'work', model: { pinned: [], today } };
  const calls = [];
  const tabs = {
    async group(options) { calls.push(['group', options]); },
    async move(id, options) { calls.push(['move', id, options]); },
  };
  const placement = createTabPlacement({
    state, tabs, activeTab: () => today[1], activate: id => calls.push(['activate', id]),
    async createTab({ index }) {
      calls.push(['create', index]);
      const tab = { id: 5, index: index ?? today.length, windowId: 7 };
      state.tabs.set(tab.id, tab);
      return tab;
    },
  });
  return { state, today, calls, placement, tabs };
}

test('below current and recent survive normalization without changing synced position', () => {
  const store = normalizeStore({ version: 1, prefs: { newTabPosition: 'top', closeButton: 'always' } });
  setPrefs(store, { newTabPosition: 'below', closeSuccessor: 'recent' });
  const saved = normalizeStore(structuredClone(store));
  assert.equal(saved.prefs.newTabPosition, 'top');
  assert.equal(tabPreference(saved.prefs, 'newTabPosition'), 'below');
  assert.equal(tabPreference(saved.prefs, 'closeSuccessor'), 'recent');
  setPrefs(saved, { newTabPosition: 'bottom', closeSuccessor: 'adjacent' });
  assert.equal(tabPreference(saved.prefs, 'closeSuccessor'), 'adjacent');
  assert.equal(tabPreference(saved.prefs, 'newTabPosition'), 'bottom');
  assert.equal(saved.prefs.closeButton, 'always');
  assert.throws(() => setPrefs(saved, { closeSuccessor: 'other' }));
  assert.throws(() => setPrefs(saved, { newTabPosition: 'other' }));
});

test('ordinary top and bottom creation stay single-call operations', async () => {
  for (const [newTabPosition, index] of [['top', 0], ['bottom', undefined]]) {
    const { calls, placement } = fixture({ newTabPosition });
    await placement.newTab();
    assert.deepEqual(calls, [['create', index]]);
  }
});

test('below joins the source group, corrects group append and prefers a surviving visible opener', async () => {
  const { today, placement, calls } = fixture({ newTabPosition: 'below', closeSuccessor: 'recent' });
  today[1].groupId = 0;
  const child = await placement.newTab();
  assert.deepEqual(calls, [['create', 2], ['group', { groupId: 0, tabIds: [5] }], ['move', 5, { index: 2 }]]);
  placement.activated(4);
  const visible = [...today, child];
  assert.equal(placement.successor(visible, child, [5]).id, 2);
  assert.equal(placement.successor(visible, child, [5, 2]).id, 4);
  assert.equal(placement.successor([today[0], child], child, [5]).id, 1);
});

test('native links and blank tabs move below their source, leaving unrelated tabs alone', () => {
  const { calls, placement } = fixture({ newTabPosition: 'below' });
  const tab = { id: 5, windowId: 7, index: 4, url: 'https://example.com/' };
  placement.created(tab);
  placement.created({ ...tab, openerTabId: 42 });
  placement.created({ ...tab, pinned: true, openerTabId: 1 });
  placement.created({ ...tab, windowId: 8, openerTabId: 1 });
  placement.created({ ...tab, openerTabId: 1 });
  placement.created({ ...tab, id: 6, active: true, pendingUrl: 'chrome://newtab/' });
  assert.deepEqual(calls, [['move', 5, { index: 1 }], ['move', 6, { index: 2 }]]);
});

test('a disappeared group never causes a duplicate creation', async () => {
  const { today, placement, calls, tabs } = fixture({ newTabPosition: 'below' });
  today[1].groupId = 9;
  tabs.group = async () => { throw new Error('gone'); };
  assert.equal((await placement.newTab()).id, 5);
  assert.deepEqual(calls, [['create', 2]]);
});

test('adjacency skips a batch and recency uses live activations before cold timestamps', () => {
  const { today, placement, state } = fixture();
  assert.equal(placement.successor(today, today[1], [2, 3]).id, 4);
  assert.equal(placement.successor(today, today[1], [2, 3, 4]).id, 1);
  setPrefs(state.store, { closeSuccessor: 'recent' });
  today[0].lastAccessed = 999;
  assert.equal(placement.successor(today, today[1], [2]).id, 1);
  placement.activated(2, today[3]);
  assert.equal(placement.successor(today, today[1], [2]).id, 4);
  state.tabs.delete(4);
  assert.equal(placement.successor(today, today[1], [2]).id, 1);
});

test('native close corrects focus once and ignores window teardown', () => {
  const { placement, calls, state } = fixture({ closeSuccessor: 'recent' });
  placement.activated(4);
  placement.removed(2, { isWindowClosing: true });
  assert.equal(state.closeFallback, undefined);
  placement.removed(2, { isWindowClosing: false });
  placement.activated(3, null, 'work');
  placement.activated(1, null, 'work');
  assert.deepEqual(calls, [['activate', 4]]);
});

test('settings radios show the saved placement and keyboard-select the next choice', async () => {
  const { readFileSync } = await import('node:fs');
  const { createDom, userKey } = await import('./settings-dom.mjs');
  const { wireRadioGroup, setRadioValue } = await import('../../features/ai/extension/settings-controls.js');
  const { document } = createDom(readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8'));
  const { state: { store } } = fixture();
  for (const [key, from, to] of [['newTabPosition', 'bottom', 'below'], ['closeSuccessor', 'adjacent', 'above']]) {
    const group = document.querySelector(`[data-pref="${key}"]`);
    const draw = () => setRadioValue(group, tabPreference(store.prefs, key));
    wireRadioGroup(group, value => {
      setPrefs(store, { [key]: value });
      draw();
    });
    draw();
    const selected = group.querySelector(`[data-value="${from}"]`);
    assert.equal(selected.getAttribute('aria-checked'), 'true');
    selected.focus();
    userKey(document, 'ArrowRight');
    assert.equal(tabPreference(store.prefs, key), to);
    assert.equal(group.querySelector(`[data-value="${to}"]`).getAttribute('aria-checked'), 'true');
  }
});

test('successive children keep opening order below their source', () => {
  const { state, calls, placement } = fixture({ newTabPosition: 'below' });
  // Chromium appends links at the end; each child should follow earlier siblings.
  const first = { id: 5, windowId: 7, index: 4, openerTabId: 2 };
  state.tabs.set(5, first);
  placement.created(first);
  first.index = 2;
  for (const tab of state.tabs.values()) if (tab.id !== 5 && tab.index >= 2) tab.index++;
  const second = { id: 6, windowId: 7, index: 5, openerTabId: 2 };
  state.tabs.set(6, second);
  placement.created(second);
  assert.deepEqual(calls, [['move', 5, { index: 2 }], ['move', 6, { index: 3 }]]);
});

test('above prefers the previous tab and falls back below', () => {
  const { today, placement, state } = fixture({ closeSuccessor: 'above' });
  assert.equal(tabPreference(normalizeStore(structuredClone(state.store)).prefs, 'closeSuccessor'), 'above');
  assert.equal(placement.successor(today, today[1], [2]).id, 1);
  assert.equal(placement.successor(today, today[0], [1]).id, 2);
});

test('rapid children with stale cached indices keep opening order', () => {
  const { state, calls, placement } = fixture({ newTabPosition: 'below' });
  // Chromium appended all three before any refresh; cached indices never update.
  for (const id of [5, 6, 7]) {
    const tab = { id, windowId: 7, index: id - 1, openerTabId: 2 };
    state.tabs.set(id, tab);
    placement.created(tab);
  }
  assert.deepEqual(calls, [['move', 5, { index: 2 }], ['move', 6, { index: 3 }], ['move', 7, { index: 4 }]]);
});

test('a child Chromium inserts ahead of an older sibling moves after it', () => {
  const { state, calls, placement } = fixture({ newTabPosition: 'below' });
  // Refreshed window: 1, 2, 5 (child of 2), 3, 4. The next child lands at index 2.
  state.tabs = new Map([[1, 0], [2, 1], [5, 2], [3, 3], [4, 4]].map(([id, index]) => [id, { id, windowId: 7, index }]));
  placement.created({ ...state.tabs.get(5), openerTabId: 2 });
  calls.length = 0;
  for (const [id, index] of [[5, 3], [3, 4], [4, 5]]) state.tabs.set(id, { id, windowId: 7, index });
  const child = { id: 6, windowId: 7, index: 2, openerTabId: 2 };
  state.tabs.set(6, child);
  placement.created(child);
  assert.deepEqual(calls, [['move', 6, { index: 3 }]]);
});

test('children of a pinned opener start at the first Today tab and keep order', () => {
  const { state, today, calls, placement } = fixture({ newTabPosition: 'below' });
  const pin = { id: 9, windowId: 7, index: 0, pinned: true };
  for (const tab of today) tab.index++;
  state.tabs = new Map([[9, pin], ...today.map(tab => [tab.id, tab])]);
  for (const id of [5, 6]) {
    const tab = { id, windowId: 7, index: id, openerTabId: 9 };
    state.tabs.set(id, tab);
    placement.created(tab);
  }
  assert.deepEqual(calls, [['move', 5, { index: 1 }], ['move', 6, { index: 2 }]]);
});

test('individual child updates do not retire plans before the window snapshot arrives', () => {
  const { state, calls, placement } = fixture({ newTabPosition: 'below' });
  for (const id of [5, 6, 7]) {
    const tab = { id, windowId: 7, index: id - 1, openerTabId: 2 };
    state.tabs.set(id, tab);
    placement.created(tab);
    state.tabs.set(id, { ...tab, index: id - 3, title: 'Updated' });
  }
  assert.deepEqual(calls.map(([, , move]) => move.index), [2, 3, 4]);
});

test('a window query cannot retire a sibling still joining the opener group', async () => {
  const { state, today, tabs, calls, placement } = fixture({ newTabPosition: 'below' });
  today[1].groupId = 8;
  let release;
  tabs.group = () => new Promise(resolve => { release = resolve; });
  const first = { id: 5, index: 4, windowId: 7, openerTabId: 2 };
  state.tabs.set(first.id, first);
  placement.created(first);
  const snapshot = placement.snapshot();
  placement.refreshed(snapshot);
  // A second query also started before the move finished, but returns later.
  release();
  await new Promise(resolve => setImmediate(resolve));
  placement.refreshed(snapshot);
  const second = { ...first, id: 6, index: 5, groupId: 8 };
  state.tabs.set(second.id, second);
  placement.created(second);
  assert.deepEqual(calls, [['move', 5, { index: 2 }], ['move', 6, { index: 3 }]]);
});

test('an inherited sibling waits for an older group join before moving', async () => {
  const { state, today, tabs, placement } = fixture({ newTabPosition: 'below' });
  today[1].groupId = today[2].groupId = 8;
  const order = [1, 2, 3, 4, 5];
  tabs.query = async () => order.map((id, index) => ({ ...state.tabs.get(id), index }));
  let release;
  tabs.group = () => new Promise(resolve => { release = resolve; });
  tabs.move = async (id, { index }) => {
    order.splice(order.indexOf(id), 1);
    order.splice(index, 0, id);
  };
  const first = { id: 5, index: 4, windowId: 7, openerTabId: 2 };
  state.tabs.set(5, first);
  placement.created(first);
  placement.refreshed(placement.snapshot());
  order.splice(2, 0, 6);
  const second = { ...first, id: 6, index: 2, groupId: 8 };
  state.tabs.set(6, second);
  placement.created(second);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, [1, 2, 5, 6, 3, 4]);
});

test('a queued sibling follows the live opener after a leading tab closes', async () => {
  const { state, today, tabs, placement } = fixture({ newTabPosition: 'below' });
  today[1].groupId = today[2].groupId = 8;
  let release;
  const order = [1, 2, 3, 4, 5];
  tabs.move = async (id, { index }) => {
    order.splice(order.indexOf(id), 1);
    order.splice(index, 0, id);
    if (id === 5) await new Promise(resolve => { release = resolve; });
  };
  tabs.query = async () => order.map((id, index) => ({ ...state.tabs.get(id), index }));
  const first = { id: 5, index: 4, windowId: 7, openerTabId: 2, groupId: 8 };
  state.tabs.set(5, first);
  placement.created(first);
  order.splice(3, 0, 6);
  const second = { ...first, id: 6, index: 3 };
  state.tabs.set(6, second);
  placement.created(second);
  order.shift();
  state.tabs = new Map((await tabs.query()).map(tab => [tab.id, tab]));
  placement.refreshed(placement.snapshot());
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, [2, 5, 6, 3, 4]);
});

test('three overlapping siblings keep the oldest ahead of a younger queued child', async () => {
  const { state, today, tabs, placement } = fixture({ newTabPosition: 'below' });
  today[1].groupId = 8;
  let release;
  const order = [1, 2, 5];
  tabs.move = async (id, { index }) => {
    order.splice(order.indexOf(id), 1);
    order.splice(index, 0, id);
    if (id === 5) await new Promise(resolve => { release = resolve; });
  };
  tabs.query = async () => order.map((id, index) => ({ ...state.tabs.get(id), index }));
  const child = { id: 5, index: 4, windowId: 7, openerTabId: 2, groupId: 8 };
  state.tabs.set(5, child);
  placement.created(child);
  for (const id of [6, 7]) {
    order.splice(2, 0, id);
    const next = { ...child, id, index: 2 };
    state.tabs.set(id, next);
    placement.created(next);
  }
  order.shift();
  state.tabs = new Map((await tabs.query()).map(tab => [tab.id, tab]));
  placement.refreshed(placement.snapshot());
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, [2, 5, 6, 7]);
});
