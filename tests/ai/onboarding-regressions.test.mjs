// Drives the shipped setup guide (workspace.html#/welcome) in the fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDom, event, userClick, userType } from './settings-dom.mjs';
import { mountWelcome } from '../../features/ai/extension/onboarding.js';
import { SETUP_KEY } from '../../features/ai/extension/setup-state.js';

const html = readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8');
const NAVIGATOR = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const restoreNavigator = () => Object.defineProperty(globalThis, 'navigator', NAVIGATOR);
const settle = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };

// One shared chrome.storage.local and one Web Lock manager, like two tabs of one profile.
function profile(saved = {}) {
  const data = structuredClone(saved);
  const listeners = [];
  const tails = new Map();
  const locks = { request(name, fn) {
    const run = (tails.get(name) || Promise.resolve()).then(() => fn());
    tails.set(name, run.catch(() => {}));
    return run;
  } };
  const local = {
    onChanged: { addListener: (fn) => listeners.push(fn), removeListener() {} },
    hooks: { set: null },
    async get(keys) { return structuredClone(Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, data[key]]))); },
    async set(values) {
      if (local.hooks.set) await local.hooks.set(values);
      Object.assign(data, structuredClone(values));
      for (const fn of listeners) fn(structuredClone(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { newValue: v }]))));
    },
  };
  return { data, local, locks };
}

async function openGuide(shared) {
  const dom = createDom(html);
  const doc = dom.document;
  const head = doc.querySelector('head');
  Object.defineProperty(doc, 'head', { value: head });
  const append = head.append.bind(head);
  head.append = (...nodes) => { append(...nodes); for (const node of nodes) setTimeout(() => node.dispatchEvent(event('load', { bubbles: false })), 0); };
  Object.assign(globalThis, dom.globals);
  Object.defineProperty(globalThis, 'navigator', { value: { locks: shared.locks }, configurable: true, writable: true });
  const updated = [];
  const api = {
    storage: { local: shared.local },
    tabs: { getCurrent: async () => ({ id: 3 }), update: async (id, props) => { updated.push(props.url); }, create: async () => {} },
    runtime: {},
  };
  const appearance = { layout: 'sidebar', sidebarMode: 'expanded', theme: 'mint', colorMode: 'light' };
  const guide = await mountWelcome({
    api, doc,
    callBridge: async () => appearance,
    loadAppearance: async () => ({ appearance, available: true }),
    applyAppearance() {},
    darkQuery: { addEventListener() {} },
  });
  const $ = (id) => doc.getElementById(id);
  return { dom, doc, guide, updated, $, visible: () => doc.querySelectorAll('.wl-step').find((section) => !section.hidden)?.dataset.step };
}

test('a stale second setup tab never moves a finished setup back to an earlier step', async (t) => {
  t.after(restoreNavigator);
  const shared = profile({ [SETUP_KEY]: { step: 'welcome', completed: false } });
  const a = await openGuide(shared);
  const b = await openGuide(shared);
  userClick(a.$('wl-start'));
  await settle();
  assert.deepEqual(shared.data[SETUP_KEY], { step: 'done', completed: true, skipped: true });
  assert.deepEqual(a.updated, ['chrome://newtab/']);
  userClick(b.$('wl-next'));
  await settle();
  assert.equal(b.visible(), 'you');
  assert.deepEqual(shared.data[SETUP_KEY], { step: 'done', completed: true, skipped: true }, 'completion survives the stale tab');
  userClick(b.$('wl-next'));
  await settle();
  assert.equal(shared.data[SETUP_KEY].completed, true);
});

test('progress writes from two tabs are serialized and re-read under one lock', async (t) => {
  t.after(restoreNavigator);
  const shared = profile({ [SETUP_KEY]: { step: 'theme', completed: false } });
  const a = await openGuide(shared);
  const b = await openGuide(shared);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  // Tab B's progress write is slow; tab A finishes meanwhile.
  shared.local.hooks.set = async (values) => { if (values[SETUP_KEY]?.step === 'import' && !values[SETUP_KEY].completed) await gate; };
  userClick(b.$('wl-next'));
  await settle();
  shared.local.hooks.set = null;
  const finished = a.guide.finish({ skipped: true });
  release();
  await finished;
  await settle();
  assert.deepEqual(shared.data[SETUP_KEY], { step: 'done', completed: true, skipped: true });
});

test('a failed completion write keeps the guide open, says so and re-enables the action', async (t) => {
  t.after(restoreNavigator);
  const shared = profile({ [SETUP_KEY]: { step: 'done', completed: false } });
  const g = await openGuide(shared);
  shared.local.hooks.set = async (values) => { if (values[SETUP_KEY]?.completed) throw new Error('Storage is full.'); };
  userClick(g.$('wl-next'));
  await settle();
  assert.deepEqual(g.updated, [], 'the tab is not turned into a new tab');
  assert.equal(g.visible(), 'done');
  assert.equal(shared.data[SETUP_KEY].completed, false);
  const note = g.$('wl-bridge-note');
  assert.equal(note.hidden, false);
  assert.equal(note.getAttribute('role'), 'status');
  assert.match(note.textContent, /Couldn’t save your setup\. Storage is full\./);
  assert.equal(g.$('wl-next').disabled, false);
  assert.equal(g.$('wl-skip').disabled, false);
  assert.equal(g.doc.activeElement, g.$('wl-next'));
  shared.local.hooks.set = null;
  userClick(g.$('wl-next'));
  await settle();
  assert.deepEqual(g.updated, ['chrome://newtab/']);
  assert.equal(shared.data[SETUP_KEY].completed, true);
});

test('two Enters while the name is saving advance only one step', async (t) => {
  t.after(restoreNavigator);
  const shared = profile({ [SETUP_KEY]: { step: 'you', completed: false } });
  const g = await openGuide(shared);
  assert.equal(g.visible(), 'you');
  const waiting = [];
  shared.local.hooks.set = async (values) => { if (values.breezerProfile) await new Promise((resolve) => waiting.push(resolve)); };
  const name = g.$('wl-name');
  userType(name, 'Synthetic name');
  name.dispatchEvent(event('keydown', { key: 'Enter' }));
  name.dispatchEvent(event('keydown', { key: 'Enter' }));
  await settle();
  for (const resolve of waiting.splice(0)) resolve();
  await settle();
  assert.equal(g.visible(), 'layout');
  assert.equal(shared.data[SETUP_KEY].step, 'layout');
  assert.equal(shared.data.breezerProfile.name, 'Synthetic name');
});
