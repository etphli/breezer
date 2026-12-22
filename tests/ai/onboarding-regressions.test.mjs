// Setup progress saved from two tabs of one profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSetup, saveSetup, SETUP_KEY } from '../../features/ai/extension/setup-state.js';

const settle = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const FINISHED = { step: 'ready', completed: true, skipped: true };

// One shared chrome.storage.local and one Web Lock manager, like two tabs of one profile.
function profile(saved = {}) {
  const data = structuredClone(saved);
  const tails = new Map();
  const locks = { request(name, fn) {
    const run = (tails.get(name) || Promise.resolve()).then(() => fn());
    tails.set(name, run.catch(() => {}));
    return run;
  } };
  const local = {
    hold: null,
    async get(key) { return structuredClone(key in data ? { [key]: data[key] } : {}); },
    async set(values) { await local.hold?.(values); Object.assign(data, structuredClone(values)); },
  };
  return { data, local, save: (next, extra) => saveSetup(local, next, extra, locks) };
}

test('a stale second setup tab never moves a finished setup back to an earlier step', async () => {
  const { data, save } = profile({ [SETUP_KEY]: { step: 'look', completed: false } });
  await save(FINISHED, { 'settings.onboarding.v1': { dismissed: true } });
  assert.deepEqual(await save({ step: 'tabs', completed: false }), FINISHED);
  assert.deepEqual(data, { [SETUP_KEY]: FINISHED, 'settings.onboarding.v1': { dismissed: true } });
});

test('progress writes from two tabs are serialized and re-read under one lock', async () => {
  const { data, local, save } = profile({ [SETUP_KEY]: { step: 'privacy', completed: false } });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  // One tab's progress write is slow; the other finishes meanwhile.
  local.hold = async (values) => { if (!values[SETUP_KEY].completed) await gate; };
  const progress = save({ step: 'import', completed: false });
  const finished = save(FINISHED);
  await settle();
  assert.equal(data[SETUP_KEY].step, 'privacy', 'nothing overtakes the slow write');
  release();
  await Promise.all([progress, finished]);
  assert.deepEqual(data[SETUP_KEY], FINISHED);
});

test('a failed write reports itself and leaves the saved progress alone', async () => {
  const { data, local, save } = profile({ [SETUP_KEY]: { step: 'ready', completed: false } });
  local.hold = async () => { throw new Error('Storage is full.'); };
  await assert.rejects(save(FINISHED), /Storage is full/);
  assert.equal(data[SETUP_KEY].completed, false);
  local.hold = null;
  assert.deepEqual(await save(FINISHED), FINISHED);
});

test('a step saved by the earlier guide starts setup from the top', () => {
  assert.equal(normalizeSetup({ step: 'organato', completed: false }).step, 'welcome');
  assert.deepEqual(normalizeSetup({ step: 'done', completed: true, skipped: true }), { step: 'welcome', completed: true, skipped: true });
});
