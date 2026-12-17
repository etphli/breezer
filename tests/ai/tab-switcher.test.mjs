import test from 'node:test';
import assert from 'node:assert/strict';
import { switcherEntries, switcherDirection } from '../../features/ai/extension/tab-switcher.js';

test('sort by strip position or recency without reordering live tabs or split panes', () => {
  const tabs = [
    { id: 3, index: 2, splitViewId: 0, lastAccessed: 120 },
    { id: 1, index: 0, splitViewId: -1, lastAccessed: 100 },
    { id: 2, index: 1, splitViewId: 0, lastAccessed: 80 },
    { id: 4, index: 3, splitViewId: -1, active: true },
    { id: 5, index: 4 },
  ];
  const recent = switcherEntries(tabs.values(), 'recent');
  assert.deepEqual(recent.map(entry => entry.target.id), [4, 3, 1, 5]);
  const rank = new Map([[5, 1], [2, 2]]);
  const live = switcherEntries(tabs, 'recent', id => rank.get(id) || 0);
  assert.deepEqual(live.map(entry => entry.target.id), [4, 2, 5, 1]);
  assert.deepEqual(recent[1].tabs.map(tab => tab.id), [2, 3]);
  assert.deepEqual(switcherEntries(tabs, 'position').map(entry => entry.target.id), [1, 3, 4, 5]);
  assert.deepEqual(tabs.map(tab => tab.id), [3, 1, 2, 4, 5]);
});

test('an active pane wins over its sibling even with stale access times', () => {
  const tabs = [{ id: 1, active: true, splitViewId: 9 }, { id: 2, splitViewId: 9, lastAccessed: 100 }];
  assert.equal(switcherEntries(tabs, 'recent')[0].target.id, 1);
  assert.deepEqual(switcherEntries([], 'recent'), []);
});

test('only unassigned sidebar chords participate in tap and hold', () => {
  const event = { altKey: true, shiftKey: true, code: 'KeyJ' };
  assert.equal(switcherDirection(event, []), 1);
  assert.equal(switcherDirection({ ...event, code: 'KeyK' }, []), -1);
  for (const shortcut of ['Alt+Shift+J', '⇧⌥J', 'Option+Shift+J']) {
    assert.equal(switcherDirection(event, [{ name: 'switch-tabs', shortcut }]), 0);
  }
  for (const override of [{ code: 'Tab' }, { code: 'Digit1' }, { altKey: false }, { shiftKey: false },
    { ctrlKey: true }, { metaKey: true }, { defaultPrevented: true }, { isComposing: true }]) {
    assert.equal(switcherDirection({ ...event, ...override }, []), 0);
  }
});
