import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { installCommandBar } from '../../features/ai/extension/command-bar.js';
import { STORE_KEY, MEMBERS_KEY, defaultStore, WorkspaceStore } from '../../features/ai/extension/workspace-store.js';

const pref = 'commandBar.v1';
async function fixture(t, { enabled = true, hidden = false, initialPrefs, sync } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Keep backup hashing outside the deterministic notification timeline.
  t.mock.method(WorkspaceStore.recovery, 'read', async (_, raw) => structuredClone(raw));
  const events = new Map(), controls = new Map();
  const input = { value: '', dataset: {} };
  const root = {
    hidden, documentElement: { dataset: {} }, activeElement: input,
    createElement() { return { setAttribute() {}, addEventListener() {}, append() {} }; },
    getElementById(id) {
      if (!controls.has(id)) controls.set(id, { showModal() {}, replaceChildren() {} });
      return controls.get(id);
    },
  };
  const counts = { queries: 0, current: 0, reads: 0 };
  const fx = {
    counts, errors: [], settingsReads: [], store: defaultStore(), input, refreshes: 0,
    tabs: [{ id: 1 }, { id: 2, title: 'Old', lastAccessed: 1 }, { id: 3, title: 'Recent', lastAccessed: 2 }],
    fire: (event, ...args) => events.get(event)(...args),
    change: key => fx.fire('storage', { [key]: {} }, 'local'),
    enable: value => fx.fire('storage', { [pref]: { newValue: { enabled: value } } }, 'local'),
    hide(value) { root.hidden = value; fx.fire('visibilitychange'); },
    async flush() { t.mock.timers.tick(50); await setImmediate(); },
    folders: () => bar.results('>Work').merge().matches.map(row => row.contents),
    labels: () => bar.results('@').merge().matches.map(row => row.contents),
  };
  const api = {
    tabs: {
      onCreated: 'create', onActivated: 'activate', onUpdated: 'update', onRemoved: 'remove',
      async query() { counts.queries++; return fx.pending || fx.tabs; },
      async getCurrent() { counts.current++; return { id: 1 }; },
    },
    storage: { onChanged: 'storage', sync, local: {
      async get(keys) {
        if (keys.includes(STORE_KEY)) {
          counts.reads++;
          if (fx.failRead) throw Error('storage unavailable');
          return { [STORE_KEY]: fx.store };
        }
        fx.settingsReads.push(keys);
        if (initialPrefs && keys.includes(pref)) return initialPrefs;
        return { [pref]: { enabled } };
      },
    } },
  };
  const bar = installCommandBar({
    api, input, root, active: () => true, refresh() { fx.refreshes++; }, say: message => fx.errors.push(message),
    listen: (_, name, fn) => events.set(name, fn), subscribe: (event, fn) => events.set(event, fn),
  });
  fx.results = text => bar.results(text).merge([]).matches;
  fx.dispose = bar.dispose;
  fx.keyword = keyword => {
    input.value = keyword;
    return bar.key({ key: 'Tab' });
  };
  await setImmediate();
  return fx;
}

test('visible bursts share one query and read, then invalidate only changed sources', async t => {
  const fx = await fixture(t);
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  for (let i = 0; i < 100; i++) {
    fx.fire('update', 2, { title: String(i) });
    fx.fire('activate');
    fx.change(MEMBERS_KEY);
  }
  fx.tabs[1].lastAccessed = 3;
  await fx.flush();
  t.diagnostic(JSON.stringify(fx.counts));
  assert.deepEqual(fx.counts, { queries: 2, current: 2, reads: 2 });
  assert.deepEqual(fx.labels(), ['Old', 'Recent']);
  fx.fire('remove');
  fx.fire('create');
  await fx.flush();
  assert.equal(fx.counts.reads, 2);
  fx.store.spaces[0].pinned = [{ kind: 'folder', name: 'Work', id: 'work', children: [] }];
  fx.change(STORE_KEY);
  await fx.flush();
  assert.deepEqual(fx.folders(), ['Work']);
  assert.deepEqual(fx.counts, { queries: 3, current: 3, reads: 3 });
});

test('hidden and disabled pages stay idle and resume immediately with fresh data', async t => {
  const fx = await fixture(t, { hidden: true });
  for (let i = 0; i < 100; i++) { fx.fire('create'); fx.change(STORE_KEY); }
  await fx.flush();
  assert.deepEqual(fx.counts, { queries: 0, current: 0, reads: 0 });
  fx.hide(false);
  await setImmediate();
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  fx.fire('remove');
  fx.enable(false);
  fx.fire('create');
  await fx.flush();
  assert.deepEqual(fx.labels(), []);
  assert.deepEqual(fx.counts, { queries: 1, current: 1, reads: 1 });
  fx.enable(true);
  await setImmediate();
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
});

test('slow reads coalesce follow-ups and never publish superseded results', async t => {
  const fx = await fixture(t);
  const slow = Promise.withResolvers();
  fx.pending = slow.promise;
  fx.fire('activate');
  await fx.flush();
  for (let i = 0; i < 50; i++) fx.fire('remove');
  await fx.flush();
  assert.equal(fx.counts.queries, 2);
  fx.pending = null;
  fx.tabs = [{ id: 4, title: 'Latest' }];
  slow.resolve([{ id: 5, title: 'Stale' }]);
  await setImmediate();
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  await fx.flush();
  assert.deepEqual(fx.labels(), ['Latest']);
  assert.deepEqual(fx.counts, { queries: 3, current: 3, reads: 1 });
});

test('failed reads keep good results, retry on demand and never spin', async t => {
  const fx = await fixture(t);
  const failed = Promise.withResolvers();
  fx.pending = failed.promise;
  fx.fire('activate');
  await fx.flush();
  failed.reject(Error('query failed'));
  await setImmediate();
  await fx.flush();
  assert.equal(fx.errors.length, 1);
  assert.equal(fx.counts.queries, 2);
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  fx.pending = null;
  fx.tabs = [{ id: 4, title: 'Recovered' }];
  fx.failRead = true;
  fx.change(STORE_KEY);
  await fx.flush();
  assert.deepEqual(fx.labels(), ['Recovered']);
  await fx.flush();
  assert.equal(fx.counts.reads, 2);
  fx.failRead = false;
  fx.fire('activate');
  await fx.flush();
  assert.equal(fx.counts.reads, 3);
});

test('hide, disable and dispose invalidate pending work even after a restart', async t => {
  const fx = await fixture(t, { enabled: false });
  fx.fire('create');
  await fx.flush();
  assert.deepEqual(fx.counts, { queries: 0, current: 0, reads: 0 });
  fx.enable(true);
  await setImmediate();
  for (const restart of [() => { fx.hide(true); assert.deepEqual(fx.labels(), []); fx.hide(false); },
    () => { fx.enable(false); fx.enable(true); }]) {
    const slow = Promise.withResolvers();
    fx.pending = slow.promise;
    fx.fire('create');
    await fx.flush();
    fx.pending = null;
    restart();
    await setImmediate();
    slow.reject(Error('late rejection'));
    await fx.flush();
    assert.deepEqual(fx.errors, []);
    assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  }
  const slow = Promise.withResolvers();
  fx.pending = slow.promise;
  fx.fire('create');
  await fx.flush();
  fx.dispose();
  slow.reject(Error('late rejection after dispose'));
  await fx.flush();
  assert.deepEqual(fx.errors, []);
  assert.deepEqual(fx.labels(), []);
});

test('a typed search redraws when the first successful workspace read follows a failed resume', async t => {
  const fx = await fixture(t);
  fx.input.value = 'Manual';
  fx.hide(true);
  fx.failRead = true;
  fx.hide(false);
  await setImmediate();
  const refreshes = fx.refreshes;
  fx.failRead = false;
  fx.store.spaces[0].pinned = [{ kind: 'entry', id: 'manual', title: 'Manual', url: 'https://manual.test/' }];
  fx.change(STORE_KEY);
  await fx.flush();
  assert.equal(fx.refreshes, refreshes + 1);
  assert.ok(fx.results('Manual').some(row => row.description === 'Saved'));
});

test('local-only command settings read both keys once and respect a keyword deletion during startup', async t => {
  const initial = Promise.withResolvers();
  const fx = await fixture(t, { initialPrefs: initial.promise });
  const sites = 'commandSites.v1';
  fx.change(sites);
  initial.resolve({ [pref]: { enabled: true }, [sites]: [{ keyword: 'docs', template: 'https://example.org/?q={q}' }] });
  await setImmediate();
  assert.deepEqual(fx.settingsReads, [[pref, sites]]);
  assert.deepEqual(fx.labels(), ['Recent', 'Old']);
  assert.equal(fx.keyword('docs'), false);
});

test('a synced keyword edit wins over an older startup response', async t => {
  const initial = Promise.withResolvers();
  const sites = 'commandSites.v1';
  const site = keyword => ({ keyword, template: 'https://example.org/?q={q}' });
  const fx = await fixture(t, { sync: { get: () => initial.promise } });
  fx.fire('storage', { [sites]: { newValue: [site('latest')] } }, 'sync');
  initial.resolve({ [sites]: [site('old')] });
  await setImmediate();
  assert.deepEqual(fx.settingsReads, [[pref]]);
  assert.equal(fx.keyword('old'), false);
  assert.equal(fx.keyword('latest'), true);
});

test('a late startup snapshot cannot re-enable a disabled command bar', async t => {
  const initial = Promise.withResolvers();
  const fx = await fixture(t, { initialPrefs: initial.promise });
  fx.enable(false);
  initial.resolve({ [pref]: { enabled: true } });
  await setImmediate();
  fx.fire('activate');
  await fx.flush();
  assert.deepEqual(fx.counts, { queries: 0, current: 0, reads: 0 });
});

test('cached tab matches use the latest input without changing older replies', async t => {
  const fx = await fixture(t);
  const [before] = fx.results('@rec');
  const [after] = fx.results('@Recent');
  assert.equal(before.fillIntoEdit, '@rec');
  assert.equal(after.fillIntoEdit, '@Recent');
  assert.equal(before.id, after.id);
  fx.tabs.pop();
  fx.fire('remove', 3);
  await fx.flush();
  assert.deepEqual(fx.results('@rec'), []);
});
