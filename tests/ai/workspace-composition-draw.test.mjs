import test from 'node:test';
import assert from 'node:assert/strict';
import {harness} from './fixtures/workspace-composition/harness.mjs';

const newTab = () => ({id: 99, windowId: 7, index: 8, active: false, pinned: false, status: 'complete',
  url: 'https://example.invalid/new', title: 'Opened during startup'});

test('startup queries twice but reconciles the sidebar once', async () => {
  const h = await harness(undefined, { boot: true });
  await h.initSidebar({ windowId: 7 });
  h.flushFrames();
  const { queries, drawn, models, reconciles } = h.counters;
  assert.deepEqual([queries, drawn, models, reconciles], [2, 1, 1, 5]);
});

test('a tab opened during reconciliation is caught by the retained second query', async () => {
  const h = await harness(undefined, {boot: true, reconcile({browserTabs, listeners}) {
    assert.equal(listeners['tabs.onCreated'], undefined, 'this tab opens before the subscription');
    browserTabs.push(newTab());
  }});
  await h.initSidebar({windowId: 7}); h.flushFrames();
  assert.equal(h.state.tabs.get(99).title, 'Opened during startup');
  assert.ok(h.snapshot().items.some(([key]) => key === 't:99'));
  assert.equal(h.counters.models, 1);
});

test('an event during the second query invalidates its snapshot and the recovery still paints', async () => {
  const h = await harness(undefined, {boot: true, query({number, browserTabs, listeners}) {
    if (number !== 2) return;
    const tab = newTab(); browserTabs.push(tab);
    for (const fn of listeners['tabs.onCreated']) fn(structuredClone(tab));
  }});
  await h.initSidebar({windowId: 7}); h.flushFrames();
  assert.equal(h.state.tabs.get(99).title, 'Opened during startup');
  assert.equal(h.counters.refreshScheduled, 2, 'creation schedules recovery and the stale query replaces that timer');
  await h.timers(50); h.flushFrames(); await h.timers(150);
  assert.deepEqual(Array.from(h.versions()), [1, 2]);
  assert.equal(h.counters.models, 1, 'recovery confirms the already painted event state');
});

test('synchronous complete draws consume full and row-only queued work', async () => {
  for (const rowsOnly of [false, true]) {
    const h = await harness();
    h.update(3, {title: 'Latest row value'});
    if (!rowsOnly) h.render();
    h.draw();
    h.flushFrames();
    assert.equal(h.counters.models, 1);
    assert.equal(h.framesPending(), 0);
    assert.equal(h.pending().frame, 0);
    assert.equal(h.pending().rows, null);
  }
});

test('a new presentation event after a synchronous draw schedules and paints its own frame', async () => {
  const h = await harness();
  h.update(3, {title: 'First value'}); h.draw();
  h.update(3, {title: 'Later value'});
  assert.equal(h.framesPending(), 1);
  h.flushFrames();
  assert.equal(h.counters.models, 1);
  assert.equal(h.nodes.get('today').children.find(row => row.dataset.key === 't:3').querySelector('.title').textContent, 'Later value');
});

test('an authoritative query completing after a synchronous draw schedules another full draw', async () => {
  const h = await harness();
  h.holdQuery(); const pending = h.refreshTabs();
  h.render(); h.draw();
  h.browserTabs.find(tab => tab.id === 3).title = 'Authoritative query value';
  h.releaseQuery(); await pending;
  assert.equal(h.framesPending(), 0); h.flushFrames();
  await h.refreshTabs(); h.flushFrames();
  assert.equal(h.counters.models, 2);
  assert.equal(h.state.items.get('t:3').tab.title, 'Authoritative query value');
});

test('synchronous space changes consume old queued rows and preserve focus and saved state', async () => {
  const h = await harness();
  h.update(3, {title: 'Updated before space change'});
  h.switchSpace('space-personal', {activateTab: false}); h.flushFrames();
  assert.equal(h.state.model.space.id, 'space-personal');
  assert.equal(h.counters.models, 1);
});

test('rename still flushes queued work and preserves its input through the next frame', async () => {
  const h = await harness();
  h.update(3, {title: 'Before rename'});
  h.startRename({kind: 'folder', id: 'f-design', key: 'f:f-design'});
  h.flushFrames();
  h.update(3, {title: 'During rename'}); h.flushFrames();
  assert.equal(h.nodes.get('pinned').querySelector('.title input').tag, 'input');
});

test('animation-enabled startup and structural updates retain entering and leaving lifetimes', async () => {
  const h = await harness(undefined, {boot: true, reducedMotion: false});
  await h.initSidebar({windowId: 7}); h.flushFrames();
  h.create(newTab()); h.draw(); h.flushFrames();
  h.browserTabs.splice(h.browserTabs.findIndex(tab => tab.id === 4), 1);
  h.onRemoved(4, {windowId: 7, isWindowClosing: false}); h.draw(); h.flushFrames();
  assert.ok(h.nodes.get('today').children.some(node => node.classList.contains('leaving')));
  await h.timers(140); await h.timers(50); h.flushFrames(); await h.timers(150);
  assert.ok(!h.nodes.get('today').children.some(node => node.classList.contains('leaving')));
});


test('a move burst discards stale order and asks once more for the final strip', async () => {
  const h = await harness();
  const moved = windowId => h.emit('tabs.onMoved', 3, {windowId});
  moved(8);
  assert.equal(h.counters.queries, 0);
  h.holdQuery();
  moved(7);
  const index = h.browserTabs.findIndex(tab => tab.id === 3);
  h.browserTabs.push(...h.browserTabs.splice(index, 1));
  h.browserTabs.forEach((tab, i) => { tab.index = i; });
  for (let i = 1; i < 300; i++) moved(7);
  assert.equal(h.counters.queries, 1);
  h.releaseQuery();
  await new Promise(resolve => setImmediate(resolve));
  h.flushFrames();
  await h.timers(50);
  assert.equal(h.counters.queries, 2);
  assert.deepEqual([...h.state.tabs.keys()], h.browserTabs.map(tab => tab.id));
  assert.equal(h.state.tabs.get(3).index, h.browserTabs.length - 1);
  moved(7);
  assert.equal(h.counters.queries, 3);
});

test('a failed move query retries and subsequent moves still refresh', async () => {
  const h = await harness();
  h.rejectNextQuery();
  h.emit('tabs.onMoved', 3, {windowId: 7});
  await new Promise(resolve => setImmediate(resolve));
  await h.timers(50);
  assert.equal(h.counters.queries, 2);
  h.emit('tabs.onMoved', 4, {windowId: 7});
  assert.equal(h.counters.queries, 3);
});
