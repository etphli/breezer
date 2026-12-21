import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { mediaTimeLabel, siteSoundEntries, watchMutedSites } from '../../features/ai/extension/workspace-media.js';
import { MUTED_SITES_KEY } from '../../features/ai/extension/media-tools-sites.js';

function storage(initial = {}) {
  const data = structuredClone(initial);
  const listeners = new Set();
  return {
    data,
    onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), listeners },
    async get(key) { return key in data ? { [key]: data[key] } : {}; },
    async set(values) {
      for (const [key, value] of Object.entries(values)) {
        const oldValue = data[key];
        data[key] = value;
        for (const fn of listeners) fn({ [key]: { oldValue, newValue: value } });
      }
    },
    async remove(key) {
      const oldValue = data[key];
      delete data[key];
      for (const fn of listeners) fn({ [key]: { oldValue } });
    },
  };
}

test('Mute Site entries appear for website tabs with sound or a muted site', async () => {
  const local = storage();
  const api = { storage: { local } };
  const tab = { id: 1, url: 'https://radio.test/live', incognito: false, audible: true, mutedInfo: { muted: false } };
  const none = new Set();
  assert.deepEqual(siteSoundEntries(api, tab, none).map(entry => [entry.label, entry.icon]), [['Mute site', 'muted']]);
  assert.deepEqual(siteSoundEntries(api, { ...tab, audible: false }, none), []);
  assert.deepEqual(siteSoundEntries(api, { ...tab, incognito: true }, none), []);
  assert.deepEqual(siteSoundEntries(api, { ...tab, url: 'chrome://newtab/' }, none), []);
  const [mute] = siteSoundEntries(api, tab, none);
  await mute.run();
  assert.deepEqual(local.data[MUTED_SITES_KEY], ['radio.test']);
  const [unmute] = siteSoundEntries(api, { ...tab, audible: false }, new Set(['radio.test']));
  assert.equal(unmute.label, 'Unmute site');
  await unmute.run();
  assert.equal(MUTED_SITES_KEY in local.data, false);
  const errors = [];
  const [broken] = siteSoundEntries({ storage: { local: { get: async () => { throw new Error('quota'); } } } }, tab, none,
    error => errors.push(error.message));
  await broken.run();
  assert.deepEqual(errors, ['quota']);
});

test('watchMutedSites reports the saved list, later changes, and stops', async () => {
  const local = storage({ [MUTED_SITES_KEY]: ['a.test'] });
  const seen = [];
  const stop = watchMutedSites({ storage: { local } }, sites => seen.push([...sites]));
  await setImmediate();
  await local.set({ [MUTED_SITES_KEY]: ['a.test', 'b.test'] });
  stop();
  await local.remove(MUTED_SITES_KEY);
  assert.deepEqual(seen, [['a.test'], ['a.test', 'b.test']]);
  assert.equal(local.onChanged.listeners.size, 0);
});

test('media time shows remaining at rest and elapsed while active', () => {
  assert.deepEqual(mediaTimeLabel(30, 215), { text: '−3:05', spoken: '3:05 left' });
  assert.deepEqual(mediaTimeLabel(30.6, 215, { active: true }), { text: '0:30', spoken: '0:30 of 3:35' });
  assert.deepEqual(mediaTimeLabel(10, 3725), { text: '−1:01:55', spoken: '1:01:55 left' });
  assert.deepEqual(mediaTimeLabel(999, 60), { text: '−0:00', spoken: '0:00 left' });
  assert.deepEqual(mediaTimeLabel(-4, 60, { active: true }).text, '0:00');
  for (const duration of [Infinity, NaN, 0, -1]) assert.deepEqual(mediaTimeLabel(1, duration), { text: '', spoken: '' });
});
