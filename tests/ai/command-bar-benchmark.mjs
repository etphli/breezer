// Run from the repository root with an unpacked baseline checkout as argument.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';

async function fixture(root) {
  const load = file => import(pathToFileURL(resolve(root, 'features/ai/extension', file)));
  const { installCommandBar } = await load('command-bar.js');
  const { defaultStore, STORE_KEY, MEMBERS_KEY } = await load('workspace-store.js');
  const store = defaultStore();
  const tabs = Array.from({ length: 1000 }, (_, i) => ({
    id: i + 1, title: 'Work document ' + i, windowId: 1,
    url: 'https://docs.example.test/project/' + i, lastAccessed: i,
  }));
  store.spaces[0].pinned = tabs.slice(0, 250).map(tab =>
    ({ kind: 'entry', id: 'e' + tab.id, url: tab.url, title: tab.title }));
  const input = { value: '', dataset: {} }, controls = new Map();
  const doc = {
    hidden: false, documentElement: { dataset: {} }, activeElement: input,
    getElementById(id) {
      if (!controls.has(id)) controls.set(id, { showModal() {}, replaceChildren() {} });
      return controls.get(id);
    },
  };
  const api = {
    tabs: { query: async () => tabs, getCurrent: async () => ({ id: 1001, windowId: 1 }) },
    breezerPrivate: { toggleSplitView() {} },
    storage: { local: {
      async get() {
        return { 'commandBar.v1': { enabled: true }, [STORE_KEY]: store, [MEMBERS_KEY]: { version: 1, tabs: {} } };
      },
      async set() {},
    } },
  };
  const bar = installCommandBar({
    api, root: doc, input, listen() {}, subscribe() {}, refresh() {}, say: assert.fail, active: () => true,
  });
  const deadline = performance.now() + 5000;
  while (bar.results('').merge([]).matches[0]?.id !== 'tab-1000') {
    assert.ok(performance.now() < deadline, 'command index did not load');
    await setImmediate();
  }
  return text => bar.results(text).merge([]);
}

assert.ok(process.argv[2], 'Pass an unpacked baseline checkout');
const search = [await fixture(process.argv[2]), await fixture('.')];
const visible = ({ matches, limit }) => matches.slice(0, limit).map(({ run, ...row }) => row);
const workloads = {
  empty: [''],
  typing: ['d', 'do', 'doc', 'doc 9', 'doc 99', 'never found'],
  tabs: ['@work', '@document 30'],
  commands: ['>spl', '>split 99', '>settings'],
};
for (const [name, queries] of Object.entries(workloads)) {
  for (const query of queries) assert.deepEqual(visible(search[1](query)), visible(search[0](query)));
  const samples = [[], []];
  // Warm each index, alternate execution order, and keep comparisons outside the timer.
  for (let round = -4; round < 20; round++) {
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      for (let repeat = 0; repeat < 5; repeat++) for (const query of queries) search[i](query);
      if (round >= 0) samples[i].push((performance.now() - start) / (5 * queries.length));
    }
  }
  const [beforeMs, afterMs] = samples.map(values => {
    values.sort((a, b) => a - b);
    return (values[9] + values[10]) / 2;
  });
  console.log(JSON.stringify({ name, beforeMs, afterMs, samples }));
}
