import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createPeekOptions } from '../../features/ai/extension/peek-options.js';
import { buildSidebarModel } from '../../features/ai/extension/workspace-store.js';
import { seed } from './workspace-browser-fixture.mjs';
import { harness, sourcePath } from './workspace-activation-harness.mjs';

function fixture() {
  const { local, tabs } = seed();
  const store = local['workspace.v1'];
  const records = local['workspace.members.v1'].tabs;
  store.spaces[0].pinned[0].open = false;
  const model = (activeSpaceId = 'space-work') => buildSidebarModel({ store, records, tabs, activeSpaceId });
  return { model, store, records, tabs };
}

function sidebar(initial) {
  let value = initial, onStorage;
  const calls = [], errors = [];
  const view = {
    localStorage: { getItem: () => value, setItem: (_, next) => { value = next; } },
    addEventListener(name, listener) { if (name === 'storage') onStorage = listener; },
  };
  const options = createPeekOptions(view, () => calls.push(value), message => errors.push(message));
  return { ...options, calls, errors, view, reopen: () => sidebar(value),
    clear() { value = null; onStorage({ key: null }); } };
}

test('Peek requires explicit opt-in for saved pins and follows the active space', () => {
  const { model, records, tabs } = fixture();
  const options = sidebar('1');
  tabs[2].pinned = true; // Chromium pin with no saved entry stays in Today.
  assert.deepEqual(options.sourceIds(model()), [8]);
  assert.equal(options.menu().label, 'Enable Peek for pinned tabs');
  options.menu().run();
  assert.deepEqual(options.calls, ['true']);
  assert.deepEqual(options.sourceIds(model()), [1, 2, 8]);
  assert.deepEqual(options.sourceIds(model('space-personal')), [8]);
  delete records[2].e;
  assert.deepEqual(options.sourceIds(model()), [1, 8]);
  const reopened = options.reopen();
  assert.deepEqual(reopened.sourceIds(model()), [1, 8]);
  assert.equal(reopened.menu().label, 'Disable Peek for pinned tabs');
  reopened.menu().run();
  assert.deepEqual(reopened.reopen().sourceIds(model()), [8]);
  options.clear();
  assert.deepEqual(options.sourceIds(model()), [8]);
});

test('storage failure leaves Peek at favourites only', () => {
  const { model } = fixture();
  const options = sidebar();
  Object.defineProperty(options.view, 'localStorage', { get() { throw new Error('unavailable'); } });
  options.menu().run();
  assert.equal(options.errors.length, 1);
  assert.deepEqual(options.calls, []);
  assert.deepEqual(options.sourceIds(model()), [8]);
});

test('the native 64-source limit preserves favourites and the first saved pins', () => {
  const { model, store, records, tabs } = fixture();
  for (let id = 100; id >= 30; id--) {
    const entry = { kind: 'entry', id: 'pin-' + id, url: 'https://example.org/' + id };
    store.spaces[0].pinned[0].children.push(entry);
    records[id] = { s: 'space-work', e: entry.id };
    tabs.push({ id, index: tabs.length, pinned: true, url: entry.url });
  }
  assert.deepEqual(sidebar('true').sourceIds(model()), [2, 8, ...Array.from({ length: 62 }, (_, i) => 39 + i)]);
});

test('sidebar sends the new set once on opt-in and clears pinned sources on opt-out', async () => {
  const h = await harness(await readFile(sourcePath, 'utf8'), undefined, { peek: true });
  h.context.localStorage = { setItem() {} };
  assert.deepEqual(h.peekCalls, [[8]]);
  const toggle = () => {
    vm.runInContext('peekOptions.menu().run()', h.context);
    h.flushFrames();
  };
  toggle();
  h.draw();
  assert.deepEqual(h.peekCalls, [[8], [1, 2, 8]]);
  toggle();
  assert.deepEqual(h.peekCalls, [[8], [1, 2, 8], [8]]);
});
