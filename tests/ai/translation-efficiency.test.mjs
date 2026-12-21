import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../features/ai/extension/translation-content.js', import.meta.url), 'utf8');
// An optional captured source permits differential checks against the actual pre-edit file.
const before = process.env.TRANSLATION_WORK_BEFORE
  ? readFileSync(process.env.TRANSLATION_WORK_BEFORE, 'utf8')
  : source.replace('if ((record && node.data === record.translated) || skippedNodes.has(node) || !allowed(node)) continue;',
    'if (!allowed(node) || (record && node.data === record.translated) || skippedNodes.has(node)) continue;');
assert.notEqual(before, source, 'the differential baseline must differ from the current source');
const event = () => {
  const listeners = new Set();
  return { addListener: f => listeners.add(f), removeListener: f => listeners.delete(f),
    fire: m => { for (const f of [...listeners]) f(m); }, listeners };
};

function fixture(code, count = 1, viewportIndex = -1) {
  let time = 0;
  const nodes = [], messages = [], timers = new Map(), intervals = new Map(), hooks = new Map(), references = [];
  const counts = { rects: 0, styles: 0, derefs: 0 };
  let serial = 0, observer, observing = false, automatic = true;
  const root = { index: -1, contains: node => node === root || (nodes.includes(node) && node.isConnected) }, location = { href: 'https://fixture.invalid/' }, onConnect = event();
  function append(data = 'a', options = {}) {
    const node = { index: nodes.length, data, isConnected: true, visible: true, excluded: false,
      previousSibling: nodes.at(-1) || null, parentNode: root, ...options };
    node.parentElement = { node, closest: () => node.excluded ? {} : null,
      checkVisibility: () => { counts.rects++; return node.visible && (node.visibility || 'visible') === 'visible'; } };
    nodes.push(node); return node;
  }
  for (let i = 0; i < count; i++) append();
  const port = { name: 'breezer-translation-page', onMessage: event(), onDisconnect: event(),
    disconnect() { this.onDisconnect.fire(); }, postMessage(m) {
      messages.push(JSON.parse(JSON.stringify(m)));
      if (automatic && m.type === 'batch') queueMicrotask(() => this.onMessage.fire({ id: m.id, texts: m.texts.map(t => 'T' + t) }));
    } };
  vm.runInNewContext(code, {
    chrome: { runtime: { onConnect } }, location,
    scrollY: viewportIndex < 0 ? 0 : 200, innerHeight: 600, innerWidth: 800,
    performance: { now: () => time += 9 }, // yield after each node
    document: { createRange() {
      let selected;
      return {
        selectNodeContents(node) { selected = node; },
        getBoundingClientRect() {
          const top = selected.index === viewportIndex ? 50 : -100;
          return { top, bottom: top + 20, left: 10, right: 40 };
        },
      };
    }, body: root, documentElement: root, contentType: 'text/html', createTreeWalker() {
      return { root, currentNode: root, nextNode() {
        if (!root.contains(this.currentNode)) return null;
        for (let i = this.currentNode.index + 1; i < nodes.length; i++) {
          if (nodes[i].isConnected) return this.currentNode = nodes[i];
        }
        return null;
      } };
    } }, NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: parent => { counts.styles++; return { display: 'block', visibility: parent.node.visibility || 'visible' }; },
    // Controllable weak-reference results simulate collection; this does not measure real GC.
    WeakRef: class { constructor(node) { this.value = node; references.push(this); }
      deref() { counts.derefs++; return this.value; } },
    MutationObserver: class { constructor(cb) { observer = cb; } observe() { observing = true; } disconnect() { observing = false; } },
    setTimeout: (f, delay) => { timers.set(++serial, { f, delay }); return serial; }, clearTimeout: id => timers.delete(id),
    setInterval: f => { intervals.set(++serial, f); return serial; }, clearInterval: id => intervals.delete(id),
    addEventListener: (name, f) => hooks.set(name, f), crypto: { randomUUID: () => String(++serial) },
  });
  onConnect.fire(port);
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  async function step() {
    await settle();
    const entry = timers.entries().next().value;
    if (entry) { timers.delete(entry[0]); entry[1].f(); }
    await settle();
  }
  async function drain() {
    for (let i = 0; i < 2000; i++) { await settle(); if (!timers.size) return; await step(); }
    throw new Error('Fixture did not settle');
  }
  return { nodes, messages, counts, references, append, settle, step, drain, port, timers, location,
    start: (dynamic = true) => port.onMessage.fire({ type: 'start', dynamic }),
    command: type => port.onMessage.fire({ type }),
    mutate: () => { if (observing) observer([{ type: 'attributes', attributeName: 'class', target: root }]); },
    manual: () => { automatic = false; },
    reply(error, texts) { const m = messages.findLast(m => m.type === 'batch');
      port.onMessage.fire({ id: m.id, ...(error ? { error } : { texts: texts || m.texts.map(t => 'T' + t) }) }); },
    navigate() { location.href += 'next'; for (const f of intervals.values()) f(); },
    pagehide: () => hooks.get('pagehide')(),
    snapshot: () => ({ text: nodes.map(n => n.data), messages, listeners: port.onMessage.listeners.size, timers: timers.size }),
  };
}

async function differential(scenario, count = 1) {
  const old = fixture(before, count), current = fixture(source, count);
  await scenario(old); await scenario(current);
  assert.deepEqual(current.snapshot(), old.snapshot());
  return current;
}

test('start, sequential batches and completion yield once each without waiting for mutations', async () => {
  const h = fixture(source, 65);
  h.manual(); h.start();
  const delays = () => [...h.timers.values()].map(timer => timer.delay);
  for (const size of [32, 32, 1]) {
    assert.deepEqual(delays(), [0]);
    await h.step();
    assert.equal(h.messages.at(-1).texts.length, size);
    assert.deepEqual(delays(), [], 'no polling while awaiting the provider');
    h.reply();
    await h.settle();
    assert.equal(h.messages.at(-1).state, 'loading');
  }
  assert.deepEqual(delays(), [0]);
  await h.step();
  assert.equal(h.messages.at(-1).state, 'done');
  assert.equal(h.messages.at(-1).total, 65);
  assert.deepEqual(delays(), [], 'watching is idle');
  h.append('new'); h.mutate();
  const pending = [...h.timers.keys()];
  h.mutate();
  assert.deepEqual([...h.timers.keys()], pending, 'mutation bursts cannot postpone the scan');
  assert.deepEqual(delays(), [200]);
  await h.step();
  assert.deepEqual(h.messages.at(-1).texts, ['new']);
  h.mutate();
  assert.deepEqual(delays(), []);
  h.reply(); await h.settle();
  assert.deepEqual(delays(), [200], 'a mutation during a request invalidates the cursor');
  h.command('cancel');
  assert.deepEqual(delays(), []);
});

test('a mutation before the first dynamic scan defers transient text once', async () => {
  const h = fixture(source);
  h.start();
  const transient = h.append('Loading placeholder');
  h.mutate();
  assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [200]);
  const pending = [...h.timers.keys()];
  transient.visible = false;
  h.mutate();
  assert.deepEqual([...h.timers.keys()], pending);
  await h.drain();
  assert.deepEqual(h.messages.filter(m => m.type === 'batch').flatMap(m => m.texts), ['a']);
});

test('a page reacting to translation replaces the queued continuation with one delayed scan', async () => {
  const h = fixture(source, 33);
  h.start(); await h.step();
  assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [0]);
  h.append('site reaction'); h.mutate();
  assert.deepEqual([...h.timers.values()].map(timer => timer.delay), [200]);
  const pending = [...h.timers.keys()];
  h.mutate();
  assert.deepEqual([...h.timers.keys()], pending);
  await h.drain();
  assert.deepEqual(h.messages.filter(m => m.type === 'batch').at(-1).texts, ['a', 'site reaction']);
  assert.equal(h.messages.at(-1).total, 34);
});

test('cancel between batches clears the immediate continuation', async () => {
  const h = fixture(source, 33);
  h.start(false); await h.step();
  assert.equal(h.timers.size, 1);
  h.command('cancel'); await h.drain();
  assert.equal(h.messages.filter(m => m.type === 'batch').length, 1);
  assert.equal(h.nodes.at(-1).data, 'a');
  h.command('restore');
  assert.ok(h.nodes.every(node => node.data === 'a'));
});

test('unchanged translated nodes skip visibility reads; changed, hidden and excluded text still uses eligibility checks', async () => {
  const h = fixture(source, 64); h.start(); await h.drain();
  const initial = { ...h.counts }, batches = h.messages.filter(m => m.type === 'batch').length;
  h.mutate(); await h.drain();
  assert.equal(h.counts.rects, initial.rects); assert.equal(h.counts.styles, initial.styles);
  assert.equal(h.messages.filter(m => m.type === 'batch').length, batches);
  h.nodes[0].data = 'changed'; h.nodes[0].visible = false;
  h.nodes[1].data = 'secret'; h.nodes[1].excluded = true;
  h.mutate(); await h.drain();
  assert.ok(h.counts.rects > initial.rects);
  assert.equal(h.nodes[0].data, 'changed'); assert.equal(h.nodes[1].data, 'secret');
  h.nodes[0].visible = true; h.mutate(); await h.drain();
  assert.equal(h.nodes[0].data, 'Tchanged');
  assert.ok(!h.messages.filter(m => m.type === 'batch').flatMap(m => m.texts).includes('secret'));
  h.command('restore'); assert.equal(h.nodes[0].data, 'changed'); assert.equal(h.nodes[1].data, 'secret');
});

test('dynamic insertion, reveals, exclusions and site edits match the old implementation', async () => {
  await differential(async h => {
    h.nodes[0].visible = false; h.start(); await h.drain();
    h.nodes[0].visible = true;
    h.append('new'); h.append('private', { excluded: true }); h.append('hidden', { visibility: 'hidden' });
    h.mutate(); await h.drain();
    assert.deepEqual(h.nodes.map(n => n.data), ['Ta', 'Tnew', 'private', 'hidden']);
    h.nodes[0].data = 'site edit'; h.mutate(); await h.drain();
    h.nodes[1].data = 'later edit'; h.command('restore');
    assert.deepEqual(h.nodes.map(n => n.data), ['site edit', 'later edit', 'private', 'hidden']);
  });
});

test('cancel, invalid reply, provider failure, pending site edits and retry match the old implementation', async () => {
  for (const action of ['cancel', 'failure', 'invalid', 'edit', 'restore', 'navigation', 'disconnect', 'pagehide']) {
    await differential(async h => {
      h.manual(); h.start(); await h.step();
      if (action === 'cancel') h.command('cancel');
      if (action === 'restore') h.command('restore');
      if (action === 'navigation') h.navigate();
      if (action === 'disconnect') h.port.disconnect();
      if (action === 'pagehide') h.pagehide();
      if (action === 'edit') h.nodes[0].data = 'site edit';
      h.reply(action === 'failure' ? 'fixture failure' : undefined, action === 'invalid' ? [] : undefined);
      await h.drain();
      assert.equal(h.nodes[0].data, action === 'edit' ? 'site edit' : 'a');
      if (action !== 'disconnect') {
        h.start(); await h.step(); h.reply(); await h.drain();
        assert.equal(h.nodes[0].data, action === 'edit' ? 'Tsite edit' : 'Ta');
        h.command('restore'); assert.equal(h.nodes[0].data, action === 'edit' ? 'site edit' : 'a');
      }
    });
  }
});

test('detach/reattach before or across a scan retains Restore', async () => {
  for (const scanWhileDetached of [false, true]) {
    await differential(async h => {
      h.start(); await h.step(); assert.equal(h.nodes[0].data, 'Ta');
      h.nodes[0].isConnected = false;
      if (scanWhileDetached) await h.step();
      h.nodes[0].isConnected = true;
      h.command('restore');
      assert.equal(h.nodes[0].data, 'a');
    }, 96);
  }
});

test('collected weak refs are removed while connected originals remain restorable', async () => {
  await differential(async h => {
    h.start(); await h.step();
    h.nodes[0].isConnected = false; h.references[0].value = undefined;
    await h.drain();
    h.nodes[1].data = 'site edit'; h.command('restore');
    assert.equal(h.nodes[1].data, 'site edit'); assert.equal(h.nodes[2].data, 'a');
  }, 96);
});

test('long Unicode chunks, input bounds and output limit behavior match the old implementation', async () => {
  await differential(async h => {
    h.nodes[0].data = 'abc😀 '.repeat(1600);
    h.append('x'.repeat(100001)); h.append('12345');
    h.start(false); await h.drain();
    for (const m of h.messages.filter(m => m.type === 'batch')) {
      assert.ok(m.texts.length <= 32 && m.texts.reduce((n, t) => n + t.length, 0) <= 4000);
      assert.ok(m.texts.every(t => !/[\uD800-\uDBFF]$/u.test(t)));
    }
    assert.equal(h.nodes[1].data.length, 100001); assert.equal(h.nodes[2].data, '12345');
    h.command('restore'); assert.equal(h.nodes[0].data, 'abc😀 '.repeat(1600));
  });
  await differential(async h => {
    h.manual(); h.start(); await h.step(); h.reply(undefined, ['z'.repeat(4000001)]); await h.drain();
    assert.equal(h.nodes[0].data, 'a');
    assert.ok(h.messages.some(m => m.state === 'error' && m.message.includes('limit')));
  });
});

test('privacy and visibility are rechecked before writing an in-flight response', async () => {
  for (const change of ['excluded', 'hidden', 'invisible', 'detached']) {
    await differential(async h => {
      h.manual(); h.start(); await h.step();
      if (change === 'excluded') h.nodes[0].excluded = true;
      if (change === 'hidden') h.nodes[0].visible = false;
      if (change === 'invisible') h.nodes[0].visibility = 'hidden';
      if (change === 'detached') h.nodes[0].isConnected = false;
      h.reply(); await h.drain();
      assert.equal(h.nodes[0].data, 'a');
      h.command('restore'); assert.equal(h.nodes[0].data, 'a');
    });
  }
});

test('mutation reset during a pending batch, cancellation after progress and navigation preserve connected Restore', async () => {
  for (const action of ['cancel', 'navigation', 'pagehide', 'restart']) {
    await differential(async h => {
      h.start(); await h.step(); assert.equal(h.nodes[0].data, 'Ta');
      h.manual(); h.mutate(); await h.step();
      h.append('new'); h.mutate();
      if (action === 'navigation') h.navigate();
      else if (action === 'pagehide') h.pagehide();
      else h.command(action === 'restart' ? 'start' : 'cancel');
      h.reply();
      if (action === 'restart') { await h.step(); h.reply(); }
      // Stop any further batches. A stale response must not overwrite restored text.
      await h.step(); h.command('restore'); await h.drain();
      assert.ok(h.nodes.slice(0, 96).every(n => n.data === 'a'));
      assert.equal(h.nodes.at(-1).data, 'new');
    }, 96);
  }
});

test('a mutation between viewport slices preserves visible-first translation and cancellation', async () => {
  const h = fixture(source, 3, 2);
  h.nodes[0].data = 'above';
  h.nodes[2].data = 'visible';
  h.start();
  h.mutate();
  await h.drain();
  assert.deepEqual(h.messages.find(m => m.type === 'batch').texts, ['visible']);
  assert.deepEqual(h.nodes.map(n => n.data), ['Tabove', 'Ta', 'Tvisible']);
  h.start();
  h.mutate();
  h.command('cancel');
  assert.equal(h.timers.size, 0);
});

test('viewport lookahead restarts if a page removes the cursor node', async () => {
  const h = fixture(source, 3, 2);
  h.nodes[0].data = 'above';
  h.nodes[2].data = 'visible';
  h.start();
  await h.step();
  h.nodes[1].isConnected = false;
  h.mutate();
  await h.drain();
  assert.deepEqual(h.messages.find(m => m.type === 'batch').texts, ['visible']);
});

test('detached cursor retains visible nodes even at the viewport visit limit', async () => {
  for (const limit of [4, 10]) {
    const h = fixture(source.replace('visited < 50000', 'visited < ' + limit), 4, 1);
    h.nodes[0].data = 'above';
    h.nodes[1].data = 'visible';
    h.start();
    await h.step();
    await h.step();
    h.nodes[2].isConnected = false;
    h.mutate();
    await h.drain();
    assert.deepEqual(h.messages.find(m => m.type === 'batch').texts, ['visible']);
  }
});
