import test from 'node:test';
import assert from 'node:assert/strict';
import { createDom, event } from './settings-dom.mjs';
import { TRANSLATION_KEY } from '../../features/ai/extension/translation-provider.js';
import { mountTranslationSettings } from '../../features/ai/extension/translation-settings.js';

test('Remove saved key in a stale Settings window never clears a key another window saved', async () => {
  const dom = createDom('<!doctype html><html><body><div id="translation-settings"></div></body></html>');
  Object.assign(globalThis, dom.globals);
  globalThis.window = dom.window;
  const data = { [TRANSLATION_KEY]: { provider: 'local', apiKey: 'local-key' } };
  const api = { storage: { local: {
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(values) { Object.assign(data, structuredClone(values)); },
  } } };
  const container = dom.document.getElementById('translation-settings');
  await mountTranslationSettings({ container, api });
  // Another Settings window switches to the hosted provider with its own key.
  data[TRANSLATION_KEY] = { provider: 'hosted', apiKey: 'hosted-key' };
  dom.document.getElementById('translation-clear-key').dispatchEvent(event('click'));
  for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(data[TRANSLATION_KEY].apiKey, 'hosted-key');
  assert.equal(data[TRANSLATION_KEY].provider, 'hosted');
  assert.equal(dom.document.getElementById('translation-provider').value, 'hosted', 'the view shows the saved settings again');
});
