import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { registerMediaTools } from '../../features/ai/extension/media-tools.js';

test('PiP reports belong to the sending top-level document, including in background tabs', async () => {
  const event = () => ({ addListener(fn) { this.fire = fn; } });
  const onMessage = event();
  const onUpdated = event();
  const data = {};
  registerMediaTools({
    contextMenus: { onClicked: event() },
    runtime: { id: 'extension', onInstalled: event(), onMessage },
    tabs: { onUpdated, onRemoved: event() },
    storage: { session: {
      async get() { return structuredClone(data); },
      async set(values) { Object.assign(data, structuredClone(values)); },
      async remove(key) { delete data[key]; },
    } },
  });
  const origin = 'https://player.example';
  const url = origin + '/private?token=secret';
  const tab = { id: 4, url, active: false, incognito: false };
  const sender = { id: 'extension', tab, frameId: 0, documentId: 'one', documentLifecycle: 'active', url, origin };
  const type = 'breezer.media.pip';
  const report = (changes, active = true) => onMessage.fire({ type, active, tabId: 99 }, { ...sender, ...changes });
  for (const changes of [
    { id: 'other' }, { frameId: 1 }, { documentId: '' }, { documentLifecycle: 'cached' },
    { tab: undefined }, { tab: { ...tab, incognito: true } }, { tab: { ...tab, id: -1 } },
    { url: origin + '/other' }, { origin: 'null' }, { url: 'file:///a', tab: { ...tab, url: 'file:///a' } },
  ]) report(changes);
  report({}, 'true');
  await setImmediate();
  assert.deepEqual(data, {});
  report({});
  report({ documentId: 'two' });
  report({}, false);
  await setImmediate();
  assert.deepEqual(data, { [type]: { 4: 'two' } });
  onUpdated.fire(4, { discarded: true });
  await setImmediate();
  assert.deepEqual(data, {});
});
