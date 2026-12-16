import test from 'node:test';
import assert from 'node:assert/strict';
import { seed } from './workspace-browser-fixture.mjs';
import { WorkspaceStore, MEMBERS_KEY, STORE_KEY, SESSION_KEY } from '../../features/ai/extension/workspace-store.js';
import { livePinActions } from '../../features/ai/extension/live-pins.js';

function fixture() {
  const { tabs, local, session } = seed();
  const remote = tabs[1];
  remote.windowId = 9;
  remote.url += '/draft';
  const entry = local[STORE_KEY].spaces[0].pinned[0].children[0];
  const members = local[MEMBERS_KEY];
  const calls = [], messages = [];
  const windows = [7, 8, 9, 10].map(id => ({ id, incognito: id === 8, type: id === 10 ? 'popup' : 'normal' }));
  windows.reverse();
  const storage = {
    local: { get: async () => structuredClone(local) },
    session: {
      get: async () => structuredClone(session),
      set: async value => calls.push(['reveal', value]),
    },
  };
  const api = {
    storage,
    windows: {
      getAll: async () => windows,
      update: async (...args) => calls.push(['focus', ...args]),
    },
    tabs: {
      async query({ windowId }) {
        calls.push(['query', windowId]);
        return structuredClone(tabs.filter(t => t.windowId === windowId));
      },
      get: async id => ({ ...tabs.find(t => t.id === id) }),
      async update(id, patch) {
        calls.push(['activate', id, patch]);
        return { ...Object.assign(tabs.find(t => t.id === id), patch) };
      },
    },
    runtime: { sendMessage: async message => calls.push(['message', message]) },
  };
  const options = { api, entry, state: { windowId: 7 }, workspace: new WorkspaceStore({ storage }), showToast: m => messages.push(m) };
  const run = () => livePinActions(options)[0].run();
  return { api, options, calls, messages, windows, remote, session, members, local, run, tabs };
}

test('menu is synchronous and only looks for a dormant pin on demand', async () => {
  const { options, remote, calls, messages } = fixture();
  assert.deepEqual(livePinActions({ ...options, tab: remote }), []);
  const [action] = livePinActions(options);
  assert.deepEqual(calls, []);
  remote.active = true;
  await action.run();
  assert.deepEqual(messages, []);
  assert.deepEqual(calls, [
    ['query', 9], ['activate', 2, { active: true }],
    ['reveal', { 'workspace.audio-jump.9': 2 }],
    ['message', { type: 'breezer.workspace.reveal-audio-tab', windowId: 9 }],
    ['focus', 9, { focused: true }],
  ]);
});

test('private contexts and private or popup destinations never query tabs', async () => {
  const f = fixture();
  f.api.extension = { inIncognitoContext: true };
  assert.deepEqual(livePinActions(f.options), []);
  f.api.extension.inIncognitoContext = false;
  f.windows.find(w => w.id === 9).incognito = true;
  await f.run();
  assert.deepEqual(f.calls, []);
  assert.equal(f.messages.length, 1);
});

for (const [name, change] of Object.entries({
  'browser restart': f => { f.session[SESSION_KEY] = 'new'; },
  'old tab ID': f => { f.members.tabs[2].k = 'old'; },
  'same URL without a binding': f => { delete f.members.tabs[2].e; f.remote.url = f.options.entry.url; },
  'removed pin': f => { f.local[STORE_KEY].spaces[0].pinned = []; },
  'closed tab': f => { f.api.tabs.get = async () => { throw Error('gone'); }; },
  'detached tab': f => { f.remote.windowId = 11; },
  'unpin': f => { f.remote.pinned = false; },
  'missing privacy flag': f => { delete f.remote.incognito; },
  'reassigned pin': f => { f.members.tabs[2].e = 'e-linear'; },
})) {
  test(`rejects ${name} between discovery and activation`, async () => {
    const f = fixture();
    const query = f.api.tabs.query;
    f.api.tabs.query = async args => {
      const result = await query(args);
      change(f);
      return result;
    };
    await f.run();
    assert.deepEqual(f.calls, [['query', 9]]);
    assert.equal(f.messages.length, 1);
  });
}

test('does not focus the old window after a move during activation', async () => {
  const f = fixture();
  const update = f.api.tabs.update;
  f.api.tabs.update = async (...args) => {
    const result = await update(...args);
    f.remote.windowId = 12;
    return result;
  };
  await f.run();
  assert.deepEqual(f.calls, [['query', 9], ['activate', 2, { active: true }]]);
  assert.equal(f.messages.length, 1);
});

test('a favourite can still focus its window when the reveal receiver is unavailable', async () => {
  const f = fixture();
  f.options.entry = f.local[STORE_KEY].favorites[0];
  f.members.tabs[2].e = f.options.entry.id;
  f.api.storage.session.set = async () => { throw Error('storage unavailable'); };
  delete f.api.runtime;
  await f.run();
  assert.deepEqual(f.calls, [['query', 9], ['activate', 2, { active: true }], ['focus', 9, { focused: true }]]);
  assert.deepEqual(f.messages, []);
});

test('a missing session token fails closed before any tab lookup', async () => {
  const f = fixture();
  delete f.session[SESSION_KEY];
  await f.run();
  assert.deepEqual(f.calls, []);
  assert.equal(f.messages.length, 1);
});

function transferFixture() {
  const f = fixture();
  f.tabs.push({ id: 11, windowId: 9, incognito: false, pinned: false });
  f.api.tabs.move = async (id, options) => {
    f.calls.push(['move', id, options]);
    // Chromium clears the pinned flag when a tab crosses window boundaries.
    return { ...Object.assign(f.remote, options, { pinned: false }) };
  };
  const actions = livePinActions(f.options);
  assert.deepEqual(actions.map(a => a.label), ['Find in another window', 'Move live pin here']);
  f.move = actions[1].run;
  return f;
}

test('move restores the native pin, activates and reveals the same tab in the requesting window', async () => {
  const f = transferFixture();
  await f.move();
  assert.deepEqual(f.messages, []);
  assert.deepEqual(f.calls, [
    ['query', 9], ['query', 9], ['move', 2, { windowId: 7, index: 0 }],
    ['activate', 2, { pinned: true }], ['activate', 2, { active: true }],
    ['reveal', { 'workspace.audio-jump.7': 2 }],
    ['message', { type: 'breezer.workspace.reveal-audio-tab', windowId: 7 }],
    ['focus', 7, { focused: true }],
  ]);
});

for (const [name, change] of Object.entries({
  'last source tab': f => f.tabs.pop(),
  'private source': f => { f.windows.find(w => w.id === 9).incognito = true; },
  'popup destination': f => { f.windows.find(w => w.id === 7).type = 'popup'; },
  'ambiguous membership': f => { f.members.tabs[11] = { ...f.members.tabs[2] }; },
  'pending local link': f => { f.options.state.records = { 1: { e: f.options.entry.id } }; },
  'discarded tab': f => { f.remote.discarded = true; },
  'split view': f => { f.remote.splitViewId = 0; },
  'grouped tab': f => { f.remote.groupId = 0; },
  'session rollover': f => { f.session[SESSION_KEY] = 'new'; },
  'late duplicate': f => {
    const query = f.api.tabs.query;
    f.api.tabs.query = async args => {
      const tabs = await query(args);
      f.members.tabs[11] = { ...f.members.tabs[2] };
      return tabs;
    };
  },
})) {
  test(`refuses to move a pin with ${name}`, async () => {
    const f = transferFixture();
    change(f);
    await f.move();
    assert.ok(f.calls.every(([name]) => name === 'query'));
    assert.equal(f.messages.length, 1);
  });
}

test('a tab moved elsewhere during transfer is never activated or revealed', async () => {
  const f = transferFixture();
  f.api.tabs.move = async () => ({ ...f.remote, windowId: 11 });
  await f.move();
  assert.deepEqual(f.calls, [['query', 9], ['query', 9]]);
  assert.equal(f.messages.length, 1);
});
