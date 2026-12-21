import { installAddressSuggestions } from '../../features/ai/extension/address-suggestions.js';
import { installCommandBar } from '../../features/ai/extension/command-bar.js';
import { localStorageChanges } from '../../features/ai/extension/storage-events.js';
import { COMPONENT_KEY, assistantState } from '../../features/ai/extension/assistant-component.js';
import { HAS_NATIVE_HELPER } from '../../features/ai/extension/platform.js';
import * as experiments from '../../features/ai/extension/experiments.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
async function newtab({ duringInitialFilter } = {}) {
  const source = await readFile(new URL('../../features/ai/extension/newtab.js', import.meta.url), 'utf8');
  const callbacks = new Map(), storageListeners = new Set(), nodes = new Map();
  const counters = { storageReads: 0, loads: 0, filters: 0, sites: 0, organato: 0, replacements: 0, limits: [], failLoad: false };
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { hidden: false, dataset: {}, textContent: '', handlers: {},
      querySelectorAll: () => [], querySelector: () => null, contains: () => false, style: { setProperty() {} },
      append() {}, replaceChildren() { counters.replacements++; },
      addEventListener(name, fn) { this.handlers[name] = fn; }, setAttribute() {}, removeAttribute() {}, focus() {} });
    return nodes.get(id);
  };
  const root = { documentElement: { dataset: {}, style: { setProperty() {} } }, getElementById: node, querySelector: node, addEventListener() {}, removeEventListener() {} };
  const api = { storage: { local: { async get() { counters.storageReads++; return {}; }, onChanged: {
    addListener(fn) { storageListeners.add(fn); }, removeListener(fn) { storageListeners.delete(fn); },
  } } } };
  const dispatch = (name) => { for (const callback of callbacks.get(name) || []) callback(); };
  const resize = async (width) => { context.innerWidth = width; dispatch('resize'); await settle(); };
  let firstFilter = true;
  const context = vm.createContext({ ...experiments, COMPONENT_KEY, assistantState, installAddressSuggestions, installCommandBar, localStorageChanges, HAS_NATIVE_HELPER, URL, Intl, Date, root, api, counters, innerWidth: 1000,
    setTimeout: () => 1, clearTimeout() {},
    addEventListener(name, fn) {
      if (!callbacks.has(name)) callbacks.set(name, new Set());
      callbacks.get(name).add(fn);
    },
    removeEventListener(name, fn) {
      const listeners = callbacks.get(name);
      listeners?.delete(fn);
      if (!listeners?.size) callbacks.delete(name);
    },
    ShortcutPreferences: class {
      constructor() { this.hidden = new Set(); }
      async load() { counters.loads++; if (counters.failLoad) throw new Error('Fixture read failed'); }
      async filter(sites, limit) {
        counters.filters++; counters.limits.push(limit);
        if (firstFilter) { firstFilter = false; await duringInitialFilter?.(resize); }
        return sites.slice(0, limit);
      }
      async reset() { this.hidden.clear(); }
    },
    installShortcutAdder() {}, installShortcutActions: () => () => {},
    HIDDEN_SITES_KEY: 'hidden', CUSTOM_SITES_KEY: 'custom', ORGANATO_SWITCHES_KEY: 'organato.switches.v1',
  });
  const loaded = source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + `
requestView = async () => ({ topSites: Array.from({length:8},(_,i)=>({url:'https://s'+i+'.example/',title:'Site '+i})), organato: {enabled:true,connected:true} });
renderToday=()=>{}; renderPlaceholders=()=>{}; renderSites=(_api,_root,sites)=>{counters.sites++;counters.shown=sites.length}; renderOrganato=()=>{counters.organato++};
globalThis.run=()=>startNewTab({api,root});`;
  vm.runInContext(loaded, context);
  context.document = { createElement: () => ({ setAttribute() {}, append() {} }) };
  await context.run();
  counters.storageReads = counters.loads = counters.filters = counters.sites = counters.organato = counters.replacements = 0;
  counters.limits.length = 0;
  return {
    callbacks, counters, dispatch, nodes, resize, storageListeners,
    storageChange(changes) { for (const listener of storageListeners) listener(changes); },
  };
}

test('new-tab resizes keep every shortcut without storage, filtering or painting', async () => {
  const h = await newtab();
  const counts = () => {
    const { storageReads, loads, filters, sites, organato, replacements } = h.counters;
    return [storageReads, loads, filters, sites, organato, replacements];
  };
  for (let i = 0; i < 20; i++) await h.resize(1000 + i);
  assert.deepEqual(counts(), [0, 0, 0, 0, 0, 0]);
  for (const width of [900, 850, 700, 400, 401]) await h.resize(width);
  assert.deepEqual(h.counters.limits, []);
  assert.deepEqual(counts(), [0, 0, 0, 0, 0, 0]);
});

test('shortcut changes and explicit Reset still refresh at the same width', async () => {
  const h = await newtab();
  h.storageChange({ hidden: { newValue: [] } });
  await settle();
  assert.equal(h.counters.loads, 1);
  await h.nodes.get('sites-reset').handlers.click();
  assert.equal(h.counters.loads, 2);
});

test('resize during initial shortcut filtering preserves all eight shortcuts', async () => {
  const h = await newtab({ duringInitialFilter: resize => resize(900) });
  assert.equal(h.counters.shown, 8);
  await h.resize(900);
  assert.equal(h.counters.shown, 8);
});

test('failed shortcut refreshes can retry and pagehide releases storage listeners', async () => {
  const h = await newtab();
  h.counters.failLoad = true;
  h.storageChange({ hidden: { newValue: [] } });
  await settle();
  h.counters.failLoad = false;
  h.storageChange({ hidden: { newValue: [] } });
  await settle();
  assert.equal(h.counters.loads, 2);
  assert.deepEqual(h.counters.limits, [8]);
  h.dispatch('pagehide');
  assert.equal(h.callbacks.has('resize'), false);
  assert.equal(h.storageListeners.size, 0);
});

async function toast() {
  const source = await readFile(new URL('../../features/ai/extension/workspace.js', import.meta.url), 'utf8');
  const functions = source.slice(source.indexOf('let toastTimer = 0;'), source.indexOf('// ---------------------------------------------------------------- drag and drop'));
  const nodes = Object.fromEntries(['toast', 'toast-text', 'toast-action'].map(id => [id, {}]));
  let timeout;
  const context = vm.createContext({ localStorageChanges, $: id => nodes[id], setTimeout(fn) { timeout = fn; return 1; }, clearTimeout() {} });
  vm.runInContext(functions + '\nglobalThis.show=showToast;globalThis.hide=hideToast;', context);
  return { context, nodes, expire: () => timeout() };
}

test('expired Undo releases its action and clicking active Undo still invokes it once', async () => {
  const h = await toast();
  let calls = 0;
  h.context.show('Closed tabs', 'Undo', () => calls++);
  h.expire();
  assert.equal(h.nodes['toast-action'].onclick, null);
  h.context.show('Closed tabs', 'Undo', () => calls++);
  h.nodes['toast-action'].onclick();
  assert.equal(calls, 1);
  assert.equal(h.nodes['toast-action'].onclick, null);
  assert.equal(h.nodes.toast.hidden, true);
});
