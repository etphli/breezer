import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { harness, sourcePath, fullDrawOracle } from '../../script/verify_workspace_activation.mjs';

const candidate = await readFile(sourcePath, 'utf8');
// Main draw remains the oracle; disabling only ordinary activation forces its full path.
const baseline = fullDrawOracle(candidate).replace('active && !multiple && next && !frame', 'false && active && !multiple && next && !frame');
const pair = () => Promise.all([harness(baseline), harness(candidate)]);
const equivalent = ([a, b]) => assert.deepEqual(b.snapshot(), a.snapshot());
const activate = (h, id) => h.onActivated({ tabId: id, windowId: 7 });
const flush = both => both.forEach(h => h.flushFrames());

test('ordinary Today activations avoid real model builds and reconciliation', async () => {
  const both = await pair();
  for (let i = 0; i < 10; i++) {
    for (const h of both) activate(h, i % 2 ? 3 : 4);
    flush(both); equivalent(both);
  }
  assert.deepEqual(both.map(h => [h.counters.models, h.counters.reconciles, h.counters.reconcileMaps, h.counters.queries]), [[10, 50, 50, 0], [0, 0, 0, 0]]);
  assert.equal(both[1].counters.rowUpdates, 20);
  assert.equal(both[1].counters.focusSyncs, 0, 'ordinary activation skips the saved-item focus pass');
  assert.equal(both[1].versions()[0], 10);
});

test('Today activation preserves keyboard tab stops in all three groups', async () => {
  const both = await pair();
  for (const h of both) {
    Object.assign(h.state.focus, { pinned: 'e:e-spec', favorites: 'v:v-chat', today: 't:5' });
    h.render();
    h.flushFrames();
    activate(h, 4);
  }
  flush(both); equivalent(both);
  const h = both[1];
  assert.equal(h.counters.focusSyncs, 1, 'only the initial redraw visits saved items');
  for (const id of ['pinned', 'favorites', 'today']) {
    const items = h.nodes.get(id).querySelectorAll(id === 'favorites' ? '.tile' : '[role="treeitem"]');
    assert.deepEqual(items.filter(node => node.tabIndex === 0).map(node => node.dataset.key), [h.state.focus[id]]);
  }
});

test('Today activation reconciles pending favorite focus and keeps full focus sync during edits and drags', async () => {
  const h = await harness(candidate);
  // A favorite click records its key before asynchronous activation finishes.
  h.state.focus.favorites = 'v:v-chat';
  activate(h, 4);
  assert.equal(h.nodes.get('favorites').children[1].tabIndex, 0);
  assert.equal(h.nodes.get('favorites').children[0].tabIndex, -1);
  assert.equal(h.counters.focusSyncs, 1);
  activate(h, 3);
  assert.equal(h.counters.focusSyncs, 1);
  h.state.drag = { item: { type: 'entry' } };
  activate(h, 4);
  h.state.drag = null;
  h.state.renaming = { key: 'e:e-spec' };
  activate(h, 3);
  assert.equal(h.counters.focusSyncs, 3);
});

test('Today activation restores the pinned tab stop after a focused folder animates out', async () => {
  const h = await harness(candidate, undefined, { reduced: false });
  const pinned = h.nodes.get('pinned');
  const folder = pinned.querySelector('.folder');
  pinned.dispatch('keydown', { target: folder, key: 'ArrowRight' });
  pinned.dispatch('keydown', { target: folder.querySelector('[role="treeitem"]'), key: 'ArrowDown' });
  assert.equal(h.state.focus.pinned, 'e:e-spec');

  const [work, personal] = h.state.store.spaces;
  personal.pinned.push(work.pinned.shift());
  h.render();
  h.flushFrames();
  assert.ok(folder.classList.contains('leaving'));
  await h.timers(140);
  assert.ok(!pinned.contains(folder));
  activate(h, 4);
  assert.equal(pinned.querySelector('[data-key="e:e-linear"]').tabIndex, 0);
  const passes = h.counters.focusSyncs;
  activate(h, 3);
  assert.equal(h.counters.focusSyncs, passes);
});

test('updates before and after activation, including pending frame, keep complete rendering', async () => {
  for (const change of [{ title: 'New title' }, { url: 'https://example.test/new' }, { pinned: true }, { status: 'loading' }, { index: 0 }]) {
    const both = await pair();
    for (const h of both) { h.update(4, change); activate(h, 4); }
    flush(both); equivalent(both);
    assert.equal(both[1].counters.drawn, 1);
    for (const h of both) { h.update(3, { status: 'loading' }); h.flushFrames(); }
    equivalent(both);
  }
});

test('delayed query is invalidated and recovery preserves activation', async () => {
  const both = await pair();
  for (const h of both) {
    h.holdQuery(); const pending = h.refreshTabs();
    h.browserTabs.forEach(t => { t.active = t.id === 4; });
    activate(h, 4); h.releaseQuery(); await pending;
    assert.equal(h.counters.refreshScheduled, 1);
    await h.timers(50); h.flushFrames();
  }
  equivalent(both);
  assert.deepEqual(both.map(h => Array.from(h.versions())), [[1, 2], [1, 2]]);
});

test('visible pins and Today share fast activation, including focus and active marker transitions', async () => {
  const both = await pair();
  for (const id of [1, 2, 3, 1, 4, 5, 2, 1]) {
    for (const h of both) activate(h, id);
    flush(both); equivalent(both);
  }
  assert.equal(both[0].counters.drawn, 8);
  assert.equal(both[1].counters.drawn, 0);
  assert.equal(both[1].counters.rowUpdates, 16);
});

test('closed folders, favorites, cross-space, missing tab and pending close retain full path', async () => {
  for (const id of [2, 6, 8, 99]) {
    const both = await pair();
    for (const h of both) {
      h.state.store.spaces[0].pinned[0].open = false;
      h.draw();
      activate(h, id);
    }
    flush(both); equivalent(both);
    assert.equal(both[1].counters.drawn, 2, `tab ${id}`);
  }
  const both = await pair();
  for (const h of both) { h.onRemoved(3, { windowId: 7, isWindowClosing: false }); activate(h, 4); }
  flush(both); equivalent(both);
  assert.equal(both[1].counters.drawn, 1);
});

test('roving keyboard selection and unrelated windows are preserved', async () => {
  const both = await pair();
  for (const h of both) { h.state.focus.today = 't:5'; activate(h, 4); h.onActivated({ tabId: 3, windowId: 8 }); }
  flush(both); equivalent(both);
  assert.equal(both[1].nodes.get('today').children.find(n => n.dataset.key === 't:5').tabIndex, 0);
});

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('identical window snapshots skip session writes; changed selection and failed writes remain retryable', async () => {
  const h = await harness(candidate);
  activate(h, 4); await settle(); activate(h, 4); h.saveWindowState(); await settle();
  assert.equal(h.counters.writes.filter(w => w[0] === 'session').length, 1);
  activate(h, 3); await settle();
  assert.equal(h.counters.writes.filter(w => w[0] === 'session').length, 2);
  h.failSessionWrite(); activate(h, 4); await settle(); h.saveWindowState(); await settle();
  assert.equal(h.counters.writes.filter(w => w[0] === 'session').length, 4);
  assert.equal(h.snapshot().persisted.session['workspace.window.7'].lastActive['space-work'], 4);
  assert.equal(h.counters.queries, 0, 'ordinary activations require no tab query');
});

test('space switching activates before revealing and retains main space names and tooltips', async () => {
  const h = await harness(candidate);
  h.holdActivation(); h.switchSpace('space-personal');
  assert.equal(h.state.activeSpaceId, 'space-personal');
  assert.equal(h.state.model.space.id, 'space-work', 'old pane stays until native activation resolves');
  assert.equal(h.counters.drawn, 0);
  h.releaseActivation(); await settle();
  assert.equal(h.state.model.space.id, 'space-personal');
  assert.equal(h.state.tabs.get(6).active, true);
  const dot = h.nodes.get('spaces').children.find(n => n.dataset.key === 's:space-personal');
  assert.match(dot.getAttribute('aria-label'), /^Personal,/);
  assert.equal(dot.title, 'Personal (⌃2)');
  assert.equal(dot.getAttribute('aria-selected'), 'true');
  assert.equal(h.counters.drawn, 1);
  assert.equal(h.counters.queries, 0);
});

test('newer tab events fence stale activation completion before space reveal', async () => {
  const h = await harness(candidate);
  h.holdActivation(); h.switchSpace('space-personal');
  activate(h, 7); const version = h.versions()[0];
  h.releaseActivation(); await settle(); h.flushFrames();
  assert.equal(h.state.model.space.id, 'space-personal');
  assert.equal(h.state.tabs.get(7).active, true);
  assert.equal(h.state.tabs.get(6).active, false);
  assert.equal(h.state.lastActive['space-personal'], 7);
  assert.equal(h.versions()[0], version);
});
