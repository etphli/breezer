import test from 'node:test';
import assert from 'node:assert/strict';
import { installBackground } from '../../features/ai/extension/background.js';
import { event, fakeChrome, panel, tick } from './browser-api-fixture.mjs';

const key = 'breezerBrowserControlEnabled';
async function setup(enabled) {
  const fake = fakeChrome();
  const { api, native } = fake;
  api.storage.onChanged = event();
  if (enabled !== undefined) await api.storage.local.set({ [key]: enabled });
  const worker = installBackground(api);
  const port = panel();
  api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  async function chat(id, control = true) {
    port.onMessage.emit({ type: 'chat', id, provider: 'codex', model: 'auto', message: 'Hello', control, includeContext: true });
    await tick();
  }
  function action(id, name, args) {
    native.onMessage.emit({ type: 'tool', id, requestId: name, name, args });
  }
  return { ...fake, worker, port, chat, action };
}

test('stored disable blocks control on worker startup and allows read-only page chat', async () => {
  const { calls, chat, port, native, action } = await setup(false);
  const probes = calls.filter(([name]) => name === 'grant-probe').length;
  await chat('blocked');
  assert.equal(calls.filter(([name]) => name === 'grant-probe').length, probes);
  assert.ok(port.sent.some(m => m.id === 'blocked' && m.source === 'browser-control' && /disabled/.test(m.error)));
  assert.ok(!calls.some(([name]) => ['attach', 'capture', 'input'].includes(name)));
  assert.ok(!native.sent.some(m => m.type === 'chat'));
  await chat('read', false);
  assert.equal(native.sent.find(m => m.id === 'read')?.context.text, 'Visible content');
  action('read', 'browser_key', { key: 'a' });
  await tick();
  assert.match(native.sent.find(m => m.requestId === 'browser_key').error, /control is off/);
});

test('a late debugger attachment is detached without starting a disabled turn', async () => {
  const { api, calls, chat, native, worker } = await setup();
  let finish;
  api.debugger.attach = () => new Promise(resolve => { finish = resolve; });
  await chat('starting');
  assert.ok(worker.tools.session);
  await api.storage.local.set({ [key]: false });
  api.storage.onChanged.emit({ [key]: { newValue: false } }, 'local');
  finish();
  await tick();
  assert.equal(worker.tools.session, null);
  assert.ok(calls.some(c => c[0] === 'detach'));
  assert.ok(!calls.some(c => c[0] === 'cdp'));
  assert.ok(!native.sent.some(m => m.type === 'chat'));
});

test('a storage read failure blocks control without disabling ordinary chat', async () => {
  const { api, calls, chat, native, port } = await setup();
  const get = api.storage.local.get;
  api.storage.local.get = async name => {
    if (name === key) throw new Error('storage unavailable');
    return get(name);
  };
  await chat('failed');
  assert.ok(port.sent.some(m => m.id === 'failed' && /verify browser control/.test(m.error)));
  assert.ok(!calls.some(c => c[0] === 'attach'));
  await chat('read', false);
  assert.ok(native.sent.some(m => m.type === 'chat' && m.id === 'read'));
});

test('changing the profile setting releases held input, cancels control and requires a fresh request', async () => {
  const { api, calls, chat, native, worker, action } = await setup();
  await chat('active');
  action('active', 'browser_key', { key: 'a', action: 'down' });
  await tick();
  assert.ok(worker.tools.session);
  await api.storage.local.set({ [key]: false });
  api.storage.onChanged.emit({ [key]: { newValue: false } }, 'local');
  assert.equal(worker.tools.session, null);
  await tick();
  assert.deepEqual(calls.filter(c => c[0] === 'input').map(c => c[3].type), ['keyDown', 'keyUp']);
  assert.ok(calls.some(c => c[0] === 'detach'));
  assert.ok(native.sent.some(m => m.type === 'cancel' && m.id === 'active'));
  await api.storage.local.set({ [key]: true });
  api.storage.onChanged.emit({ [key]: { newValue: true } }, 'local');
  action('active', 'browser_key', { key: 'b' });
  await tick();
  assert.equal(calls.filter(c => c[0] === 'input').length, 2);
  await chat('fresh');
  assert.equal(worker.tools.session?.id, 'fresh');
  await worker.tools.stop();
});

test('queued actions recheck persisted policy even before storage change delivery', async () => {
  const { api, calls, chat, worker, action } = await setup();
  await chat('queued');
  const session = worker.tools.session;
  let resume;
  session.queue = new Promise(resolve => { resume = resolve; });
  action('queued', 'browser_key', { key: 'a' });
  await api.storage.local.set({ [key]: false });
  resume();
  await session.queue;
  assert.ok(!calls.some(c => c[0] === 'input'));
  assert.equal(worker.tools.session, null);
});
