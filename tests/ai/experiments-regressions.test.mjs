import { mountExperimentSettings } from '../../features/ai/extension/experiment-settings.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDom, event, userClick } from './settings-dom.mjs';
import {
  EXPERIMENTS_KEY, PERSONALITIES, applyPersonalityLook, readExperiments, installNativeAddressExperiments,
} from '../../features/ai/extension/experiments.js';
import { ARTWORK_KEY, applyThemeColor } from '../../features/ai/extension/browser-theme.js';

const html = readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8');
function fakeApi() {
  const data = {};
  const listeners = [];
  const onChanged = { addListener: (fn) => listeners.push(fn), removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1) };
  const local = {
    async get(key) { return key == null ? structuredClone(data) : Object.fromEntries([key].flat().filter((k) => k in data).map((k) => [k, structuredClone(data[k])])); },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: data[key], newValue: structuredClone(value) }; data[key] = structuredClone(value); }
      for (const fn of [...listeners]) fn(changes, 'local');
    },
    onChanged,
  };
  const state = { appearance: { theme: 'mint', colorMode: 'system', themeCanRestore: true } };
  const api = {
    storage: { local, onChanged },
    runtime: {},
    breezerPrivate: {
      async getAppearance() { return structuredClone(state.appearance); },
      async setAppearance(patch) {
        const { expectedThemeState, ...rest } = patch;
        state.appearance = { ...state.appearance, ...rest };
        return structuredClone(state.appearance);
      },
    },
  };
  return { api, data, state };
}

test('Standard keeps a colour the person picked after a personality look', async () => {
  const { api, data, state } = fakeApi();
  assert.deepEqual(await applyPersonalityLook(api, 'warm'), { colors: 'applied' });
  await applyThemeColor('#123456', { api });
  assert.equal(state.appearance.theme, '#123456');
  assert.ok(data[ARTWORK_KEY], 'the personality record is still stored');
  assert.deepEqual(await applyPersonalityLook(api, 'off'), { colors: 'unchanged' });
  assert.equal(state.appearance.theme, '#123456', 'the person’s colour is not restored away');
  // Another preset leaves the person’s colour alone too.
  assert.equal((await applyPersonalityLook(api, 'direct')).colors, 'kept');
  assert.equal(state.appearance.theme, '#123456');
});

test('quick personality choices settle on the last one chosen', { timeout: 5000 }, async (t) => {
  const dom = createDom(html);
  Object.assign(globalThis, dom.globals);
  globalThis.window = dom.window;
  const { api, data, state } = fakeApi();
  const applying = Promise.withResolvers();
  const release = Promise.withResolvers();
  const saved = Promise.withResolvers();
  const setAppearance = api.breezerPrivate.setAppearance;
  const setStorage = api.storage.local.set;
  api.breezerPrivate.setAppearance = async (patch) => {
    if (patch.theme === PERSONALITIES.concise.seed) {
      applying.resolve();
      await release.promise;
    }
    return setAppearance(patch);
  };
  api.storage.local.set = async (values) => {
    await setStorage(values);
    if (values[EXPERIMENTS_KEY]?.personality === 'off') saved.resolve();
  };
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const ui = await mountExperimentSettings({ container, api });
  t.after(() => { release.resolve(); ui.dispose(); });
  const radio = (id) => dom.document.querySelector(`#assistant-style-settings [role="radio"][data-value="${id}"]`);
  userClick(radio('concise'));
  await applying.promise;
  userClick(radio('off'));
  assert.equal(radio('off').getAttribute('aria-checked'), 'true', 'the latest choice shows at once');
  release.resolve();
  await saved.promise;
  assert.equal((await readExperiments(api)).personality, 'off');
  assert.equal(data[EXPERIMENTS_KEY].personality, 'off');
  assert.equal(state.appearance.theme, 'mint', 'the earlier look is restored');
  assert.notEqual(state.appearance.theme, PERSONALITIES.concise.seed);
  assert.equal(radio('off').getAttribute('aria-checked'), 'true');
  assert.equal(radio('concise').getAttribute('aria-checked'), 'false');
});

test('Standard keeps a picked colour when the browser theme cannot be read', async () => {
  const { api, state } = fakeApi();
  assert.deepEqual(await applyPersonalityLook(api, 'warm'), { colors: 'applied' });
  await applyThemeColor('#123456', { api });
  const getAppearance = api.breezerPrivate.getAppearance;
  let failures = 1;
  api.breezerPrivate.getAppearance = async () => { if (failures-- > 0) throw new Error('bridge busy'); return getAppearance(); };
  assert.deepEqual(await applyPersonalityLook(api, 'off'), { colors: 'unchanged' });
  assert.equal(state.appearance.theme, '#123456');
});

test('Standard does not restore over a colour picked after its personality check', async () => {
  const { api, state } = fakeApi();
  assert.deepEqual(await applyPersonalityLook(api, 'warm'), { colors: 'applied' });
  const getAppearance = api.breezerPrivate.getAppearance;
  let first = true;
  api.breezerPrivate.getAppearance = async () => {
    const value = await getAppearance();
    // The person picks a colour right after the check reads the browser theme.
    if (first) { first = false; state.appearance = { ...state.appearance, theme: '#123456' }; }
    return value;
  };
  assert.deepEqual(await applyPersonalityLook(api, 'off'), { colors: 'unchanged' });
  assert.equal(state.appearance.theme, '#123456');
});

test('former experiments mount in their categories and Experiments holds only the clock', async (t) => {
  const dom = createDom(html);
  Object.assign(globalThis, dom.globals);
  globalThis.window = dom.window;
  const { api, data, state } = fakeApi();
  state.appearance.nativeGlass = false;
  await installNativeAddressExperiments(api);
  const container = dom.document.getElementById('experiments-settings');
  const ui = await mountExperimentSettings({ container, api });
  t.after(() => ui.dispose());
  const page = (id) => dom.document.getElementById(id).closest('.settings-page').dataset.page;
  const rowPage = (row) => dom.document.querySelector(`[data-experiment-row="${row}"]`).closest('.settings-page').dataset.page;
  assert.equal(page('appearance-glass-settings'), 'appearance');
  assert.deepEqual(['glass', 'glassOpacity', 'sidebarSearch', 'spaceDock', 'newTabComposer', 'newTabShortcuts', 'savedChats', 'newTabClock'].map(rowPage),
    ['appearance', 'appearance', 'layout', 'layout', 'newtab', 'newtab', 'assistant', 'experiments']);
  assert.equal(dom.document.querySelector('#assistant-style-settings [role="radiogroup"]') !== null, true);
  assert.deepEqual([...container.querySelectorAll('input.toggle')].map((input) => input.id), ['experiment-newTabClock']);
  for (const id of ['glass', 'sidebarSearch', 'spaceDock', 'newTabComposer']) assert.equal(dom.document.getElementById(`experiment-${id}`).checked, true);
  assert.equal(dom.document.getElementById('experiment-newTabClock').checked, false);
  assert.equal(dom.document.getElementById('experiment-glass-opacity').value, '67');
  // Startup syncs the native default before Settings opens.
  assert.equal(state.appearance.nativeGlass, true);
  const clock = dom.document.getElementById('experiment-newTabClock');
  clock.checked = true;
  clock.dispatchEvent(event('change'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(data[EXPERIMENTS_KEY], { newTabClock: true, version: 2 });
});

test('the glass default never overrides a saved choice of solid glass', async () => {
  const { api, data, state } = fakeApi();
  state.appearance.nativeGlass = false;
  data[EXPERIMENTS_KEY] = { glass: false, version: 2 };
  await installNativeAddressExperiments(api);
  assert.equal(state.appearance.nativeGlass, false);
  delete data[EXPERIMENTS_KEY];
  await installNativeAddressExperiments(api);
  assert.equal(state.appearance.nativeGlass, true);
});

test('managed glass cannot prevent the native address defaults from syncing', async () => {
  const { api, state } = fakeApi();
  Object.assign(state.appearance, { nativeGlass: false, sidebarAddressSearch: false, newTabComposer: false });
  const apply = api.breezerPrivate.setAppearance;
  api.breezerPrivate.setAppearance = patch => {
    if ('nativeGlass' in patch) throw Error('Managed material');
    return apply(patch);
  };
  await installNativeAddressExperiments(api);
  assert.equal(state.appearance.sidebarAddressSearch, true);
  assert.equal(state.appearance.newTabComposer, true);
  assert.equal(state.appearance.nativeGlass, false);
});
