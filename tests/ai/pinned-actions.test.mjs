import test from 'node:test';
import assert from 'node:assert/strict';
import { seed } from './workspace-browser-fixture.mjs';
import { buildSidebarModel } from '../../features/ai/extension/workspace-store.js';
import { pinnedActions } from '../../features/ai/extension/pinned-actions.js';

function fixture() {
  const { tabs, local } = seed();
  const store = local['workspace.v1'];
  const records = local['workspace.members.v1'].tabs;
  const tab = tabs.find(t => t.id === 8);
  for (const t of tabs) t.active = t === tab;
  tab.url += '/draft';
  const state = {
    store, records, activeSpaceId: 'space-work', windowId: 7,
    tabs: new Map(tabs.map(t => [t.id, t])),
    get model() { return buildSidebarModel({ store, records, activeSpaceId: this.activeSpaceId, tabs: [...this.tabs.values()] }); },
  };
  const calls = [];
  const api = { tabs: {
    get: async id => ({ ...state.tabs.get(id) }),
    async update(id, patch) {
      calls.push(['update', id, patch]);
      return Object.assign(state.tabs.get(id), patch);
    },
    unsplit: async id => calls.push(['unsplit', id]),
  } };
  const options = {
    entry: store.favorites[0], tab, state, api,
    activate: async id => calls.push(['activate', id]),
    createTab: async () => calls.push(['create']),
    setRecord(id, patch) {
      calls.push(['record', id, patch]);
      Object.assign(records[id], patch);
    },
    showToast: message => calls.push(['toast', message]),
  };
  const menu = () => pinnedActions(options);
  const run = label => menu().find(item => item.label === label).run();
  return { options, state, api, tab, calls, menu, run };
}

test('extraction keeps the original live tab, leaves the favorite at home and never navigates', async () => {
  const { state, tab, calls, run } = fixture();
  await run('Move live tab to Today');
  assert.deepEqual(calls, [['update', 8, { pinned: false }], ['record', 8, { s: 'space-work', e: '' }]]);
  assert.equal(state.model.today.find(t => t.id === 8), tab);
  assert.equal(tab.url, 'https://calendar.example.com/week/draft');
  assert.equal(state.model.favorites[0].tab, null);
  assert.equal(state.model.favorites[0].entry.url, 'https://calendar.example.com/week');
});

test('unpin failure preserves membership and stale menus cannot change another binding', async () => {
  const { state, api, calls, run } = fixture();
  api.tabs.update = async () => { throw new Error('Busy'); };
  await run('Move live tab to Today');
  assert.deepEqual(calls, [['toast', 'Busy']]);
  assert.equal(state.records[8].e, 'v-cal');
  api.tabs.update = async () => {
    state.records[8].e = 'v-notes';
    return { pinned: false, windowId: 7 };
  };
  await run('Move live tab to Today');
  assert.equal(state.records[8].e, 'v-notes');
  assert.equal(calls.length, 1);
  await run('Move live tab to Today');
  assert.match(calls.at(-1)[1], /changed/);
});

test('switching keeps the favorite live and creates a tab only when no local destination exists', async () => {
  const { state, tab, calls, run } = fixture();
  await run('Switch away and keep open');
  assert.deepEqual(calls, [['activate', 2]]);
  for (const id of [1, 2, 3, 4, 5]) state.tabs.delete(id);
  await run('Switch away and keep open');
  assert.deepEqual(calls.at(-1), ['create']);
  assert.equal(state.model.favorites[0].tab, tab);
  assert.equal(tab.pinned, true);
});

test('split actions focus or separate existing panes without extracting, duplicating or closing', async () => {
  const { state, tab, api, menu, calls, run } = fixture();
  tab.splitViewId = state.tabs.get(2).splitViewId = 0;
  assert.ok(!menu().some(item => item.label.includes('Today')));
  await run('Focus other pane');
  await run('Switch away and keep open');
  await run('Exit Split View');
  assert.deepEqual(calls, [['activate', 2], ['activate', 1], ['unsplit', 0]]);
  api.breezerPrivate = { toggleSplitView() {} };
  assert.ok(!menu().some(item => item.label === 'Exit Split View'));
  delete api.breezerPrivate;
  delete api.tabs.unsplit;
  assert.ok(!menu().some(item => item.label === 'Exit Split View'));
});

test('stale splits and dormant tiles never act on a different tab', async () => {
  const { options, tab, menu, calls } = fixture();
  tab.splitViewId = 4;
  const exit = menu().find(item => item.label === 'Exit Split View');
  tab.splitViewId = 5;
  await exit.run();
  assert.equal(calls[0][0], 'toast');
  options.tab = null;
  assert.deepEqual(menu(), []);
});
