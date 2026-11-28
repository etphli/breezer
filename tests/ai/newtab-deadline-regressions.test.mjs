import test from 'node:test';
import assert from 'node:assert/strict';
import { installBackground } from '../../features/ai/extension/background.js';
import { requestView, REQUEST_TIMEOUT_MS } from '../../features/ai/extension/newtab.js';
import { fakeChrome, event, tick } from './browser-api-fixture.mjs';

// R8: configuration and list used to get separate 65 s budgets, so a slow list
// outlived the New Tab page's single 65 s deadline and the page saw a timeout.
test('R8: the worker answers with a fallback before the New Tab deadline when the list stalls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fake = fakeChrome();
  fake.api.topSites = { get: async () => [] };
  installBackground(fake.api);
  let disconnected = false;
  const fingerprint = 'a'.repeat(64);
  fake.api.runtime.connect = ({ name }) => {
    const client = { name, onMessage: event(), onDisconnect: event(),
      postMessage: message => worker.onMessage.emit(message),
      disconnect: () => { disconnected = true; worker.onDisconnect.emit(); },
    };
    const worker = { name, onMessage: event(), onDisconnect: event(),
      sender: { id: fake.api.runtime.id, url: fake.api.runtime.getURL('newtab.html') },
      postMessage: message => client.onMessage.emit(message),
    };
    fake.api.runtime.onConnect.emit(worker);
    return client;
  };
  let outcome;
  const view = requestView(fake.api).then(value => { outcome = { value }; }, error => { outcome = { error }; });
  for (let i = 0; i < 10; i++) await tick();

  // Configuration answers slowly, then the list never answers.
  t.mock.timers.tick(6_000);
  const config = fake.native.sent.find(message => message.type === 'organato-view');
  assert.ok(config);
  fake.native.onMessage.emit({ id: config.id, type: 'organato-result', ok: true,
    value: { enabled: true, connected: true, dashboardEnabled: true, cacheCapability: 1, fingerprint },
  });
  for (let i = 0; i < 10; i++) await tick();
  assert.ok(fake.native.sent.some(message => message.type === 'organato-list'));
  for (let elapsed = 6_000; elapsed < REQUEST_TIMEOUT_MS - 1 && !outcome; elapsed += 1_000) {
    t.mock.timers.tick(1_000);
    for (let i = 0; i < 10; i++) await tick();
  }
  await Promise.race([view, tick()]);
  assert.ok(outcome, 'the worker answered before the client deadline');
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.match(outcome.value.organato.error, /timed out/);
  assert.equal(disconnected, true, 'the client closed only after the final view');
});

test('R8: a Top Sites read that never answers still gets a view before the New Tab deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fake = fakeChrome();
  fake.api.topSites = { get: () => new Promise(() => {}) };
  installBackground(fake.api);
  fake.api.runtime.connect = ({ name }) => {
    const client = { name, onMessage: event(), onDisconnect: event(),
      postMessage: message => worker.onMessage.emit(message),
      disconnect: () => worker.onDisconnect.emit(),
    };
    const worker = { name, onMessage: event(), onDisconnect: event(),
      sender: { id: fake.api.runtime.id, url: fake.api.runtime.getURL('newtab.html') },
      postMessage: message => client.onMessage.emit(message),
    };
    fake.api.runtime.onConnect.emit(worker);
    return client;
  };
  let outcome;
  const view = requestView(fake.api).then(value => { outcome = { value }; }, error => { outcome = { error }; });
  for (let i = 0; i < 10; i++) await tick();
  const config = fake.native.sent.find(message => message.type === 'organato-view');
  if (config) fake.native.onMessage.emit({ id: config.id, type: 'organato-result', ok: true, value: { enabled: false } });
  for (let elapsed = 0; elapsed < REQUEST_TIMEOUT_MS - 1 && !outcome; elapsed += 1_000) {
    t.mock.timers.tick(1_000);
    for (let i = 0; i < 10; i++) await tick();
  }
  await Promise.race([view, tick()]);
  assert.ok(outcome, 'the worker answered before the client deadline');
  assert.equal(outcome.error, undefined, outcome.error?.message);
  assert.deepEqual([...outcome.value.topSites], []);
});
