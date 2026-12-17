import test from 'node:test';
import assert from 'node:assert/strict';
import { registerReadingTools } from '../../features/ai/extension/reading-tools.js';
import { registerMouseGestures } from '../../features/ai/extension/mouse-gestures.js';

const site = 'https://news.example.org';
const hidden = 'breezer-reading-hidden:' + site;
const gesture = 'breezer-mouse:' + site;
const allowed = 'breezer-reading-allowed:' + site;
const settle = () => new Promise(resolve => setImmediate(resolve));
function combined(origins, values) {
  const event = () => {
    const listeners = [];
    return { addListener(fn) { listeners.push(fn); }, fire(...args) { for (const fn of listeners) fn(...args); } };
  };
  const registrations = new Map(), removed = [];
  const startup = event(), changed = event();
  const store = {
    get: async () => ({ ...values }), getKeys: async () => Object.keys(values),
    async remove(keys) { for (const k of [keys].flat()) delete values[k]; },
    async set(patch) { Object.assign(values, patch); },
  };
  const install = async scripts => scripts.forEach(script => registrations.set(script.id, script.matches));
  const api = {
    runtime: { onStartup: startup, onInstalled: event(), onMessage: event(), getManifest: () => ({ host_permissions: [] }) },
    storage: { local: store, onChanged: changed }, contextMenus: { onClicked: event() },
    permissions: {
      getAll: async () => ({ origins }), onRemoved: event(), onAdded: event(),
      contains: async query => query.origins.every(pattern => origins.includes(pattern)
        || (pattern === site + '/*' && origins.includes('https://*.example.org/*'))),
      remove: async query => removed.push(...query.origins),
    },
    scripting: {
      registerContentScripts: install, updateContentScripts: install,
      getRegisteredContentScripts: async ({ ids }) => ids.filter(id => registrations.has(id)).map(id => ({ id, matches: registrations.get(id) })),
      unregisterContentScripts: async ({ ids }) => ids.forEach(id => registrations.delete(id)),
    },
  };
  registerReadingTools(api);
  registerMouseGestures(api);
  startup.fire();
  return { registrations, changed, removed };
}

test('a gesture grant cannot enable a previously declined reading rule', async () => {
  const { registrations } = combined([site + '/*'], { [hidden]: ['#offer'], [gesture]: { left: 'back' } });
  await settle();
  assert.equal(registrations.has('breezer-reading-automatic'), false);
  assert.deepEqual(registrations.get('breezer-mouse-gestures'), [site + '/*']);
});

test('restoring the last hidden element keeps shared access and clears reading consent', async () => {
  const values = { [hidden]: ['#offer'], [allowed]: true, [gesture]: { left: 'back' } };
  const { registrations, changed, removed } = combined([site + '/*'], values);
  await settle();
  assert.deepEqual(registrations.get('breezer-reading-automatic'), [site + '/*']);
  delete values[hidden];
  changed.fire({ [hidden]: { oldValue: ['#offer'] } }, 'local');
  await settle();
  assert.deepEqual(removed, []);
  assert.equal(values[allowed], undefined);
  assert.equal(registrations.has('breezer-reading-automatic'), false);
  assert.deepEqual(registrations.get('breezer-mouse-gestures'), [site + '/*']);
});

test('effective wildcard access supports explicitly enabled gestures', async () => {
  const { registrations } = combined(['https://*.example.org/*'], { [gesture]: { left: 'back' } });
  await settle();
  assert.deepEqual(registrations.get('breezer-mouse-gestures'), [site + '/*']);
});
