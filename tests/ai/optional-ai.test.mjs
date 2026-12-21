import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stage } from './optional-ai-fixture.mjs';
import { NativeDecoder, encodeMessage } from '../../features/ai/host/protocol.mjs';
import { event, fakeChrome, panel, tick } from './browser-api-fixture.mjs';

const staged = stage();
after(staged.dispose);
const host = join(staged.directory, 'host');
const { component } = await import(pathToFileURL(join(host, 'assistant.mjs')));
const { COMPONENT_KEY, assistantState, installAssistant } = await staged.load('assistant-component.js');
const { installBackground } = await staged.load('background.js');
const archive = join(host, 'assistant.json');
const bundle = component();

function profile(saved = {}) {
  const { api, calls } = fakeChrome();
  api.storage.local = {
    onChanged: event(),
    getKeys: async () => Object.keys(saved),
    remove: async keys => { for (const key of [keys].flat()) delete saved[key]; },
    get: async keys => Object.fromEntries([keys].flat().map(key => [key, saved[key]])),
    set: async updates => {
      Object.assign(saved, updates);
      api.storage.local.onChanged.emit(Object.fromEntries(Object.entries(updates).map(([key, newValue]) => [key, { newValue }])));
    },
  };
  api.action.disable = async () => {};
  api.sidePanel.setOptions = async options => calls.push(['panel', options]);
  api.runtime.sendNativeMessage = async (_, message) => {
    calls.push(['package', message]);
    assert.deepEqual(message, { type: 'assistant-package' });
    return bundle;
  };
  return { api, calls, saved };
}

for (const skipped of [true, false]) test(`${skipped ? 'Skip' : 'Continue without AI'} persists over worker starts and upgrades`, async () => {
  const saved = { 'breezer.setup.v1': { completed: true, skipped }, 'breezer.releaseNotesSeen': '1.4.0' };
  for (const version of ['1.4.1', '1.4.1', '1.5.0']) {
    const { api, calls } = profile(saved);
    api.runtime.getManifest = () => ({ version });
    installBackground(api);
    await tick();
    api.commands.onCommand.emit('toggle-breezer-ai', { id: 1 });
    const port = panel();
    api.runtime.onConnect.emit(port);
    port.onMessage.emit({ type: 'init' });
    await tick();
    assert.deepEqual(calls.filter(([name]) => ['native', 'package', 'open', 'panel'].includes(name)), [['panel', { enabled: false }]]);
    assert.equal(saved[COMPONENT_KEY], null);
    saved.breezerProfile = { name: 'Previous preference' };
    saved['breezer.releaseNotesSeen'] = version;
  }
});

test('old AI choices survive offline migration, failed replacement and retry', async () => {
  const { api, saved } = profile({ breezerModel: { provider: 'claude', model: 'saved' }, unrelated: 42 });
  const state = await assistantState(api, { migrate: true });
  assert.equal(state.payload, bundle.payload);
  assert.equal((await assistantState(api)).payload, bundle.payload);
  assert.deepEqual(saved.breezerModel, { provider: 'claude', model: 'saved' });
  assert.equal(saved.unrelated, 42);
  const previous = saved[COMPONENT_KEY] = { sha256: 'a'.repeat(64), payload: 'old' };
  const send = api.runtime.sendNativeMessage;
  api.runtime.sendNativeMessage = async () => ({ ...bundle, payload: bundle.payload.replace('Claude', 'ClaudX') });
  assert.equal(await assistantState(api, { migrate: true }), null);
  assert.equal(saved[COMPONENT_KEY], previous);
  api.runtime.sendNativeMessage = send;
  assert.deepEqual(await assistantState(api, { migrate: true }), state);
  saved[COMPONENT_KEY].payload += '!';
  assert.equal(await assistantState(api), null);
});

test('private, cancelled and failed writes leave no install', async () => {
  const { api, calls, saved } = profile();
  api.extension = { inIncognitoContext: true };
  await assert.rejects(installAssistant(api));
  assert.equal(await assistantState(api, { migrate: true }), null);
  assert.deepEqual(calls, []);
  api.extension.inIncognitoContext = false;
  const controller = new AbortController();
  const pending = installAssistant(api, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  api.storage.local.set = async () => { throw Error('quota'); };
  await assert.rejects(installAssistant(api), /quota/);
  assert.deepEqual(saved, {});
});

for (const gesture of ['action', 'shortcut']) test(`cold worker keeps the first ${gesture} gesture`, async () => {
  const { api, calls } = profile();
  await installAssistant(api);
  installBackground(api);
  const tab = { id: 7, windowId: 3, url: 'https://example.test/page', incognito: false };
  if (gesture === 'action') api.action.onClicked.emit(tab);
  else api.commands.onCommand.emit('toggle-breezer-ai', tab);
  assert.deepEqual(calls.filter(([name]) => name === 'open'), [['open', { windowId: 3 }]]);
  const enabled = await new Promise(resolve => api.runtime.onMessage.emit({ type: 'assistant-ready' }, { id: api.runtime.id }, resolve));
  assert.equal(enabled, true);
  assert.equal(calls.filter(([name]) => name === 'open').length, 1);
});

test('timed out migration cannot commit a late reply', async t => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const { api, saved } = profile({ breezerModel: 'codex' });
  let reply;
  api.runtime.sendNativeMessage = () => new Promise(resolve => { reply = resolve; });
  const pending = assistantState(api, { migrate: true });
  await tick();
  timeout.abort();
  assert.equal(await pending, null);
  reply(bundle);
  await tick();
  assert.equal(saved[COMPONENT_KEY], undefined);
});

test('expired chats are pruned even when verification fails', async () => {
  const id = '12345678-0000-0000-0000-000000000000';
  const { api, saved } = profile({
    [COMPONENT_KEY]: { sha256: 'old' },
    breezerChats: { version: 1, chats: [{ id, title: 'old', lastActivity: 1, bytes: 123 }] },
    ['breezerChat.' + id]: { messages: [] },
  });
  api.runtime.sendNativeMessage = async () => ({ type: 'error' });
  installBackground(api);
  await tick();
  assert.equal(saved['breezerChat.' + id], undefined);
  assert.deepEqual(saved.breezerChats.chats, []);
  assert.equal(saved[COMPONENT_KEY].sha256, 'old');
});

async function request(...frames) {
  const child = spawn(process.execPath, [join(host, 'main.mjs'), 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/'],
    { env: { HOME: staged.directory, PATH: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const timer = setTimeout(() => child.kill(), 5000);
  const closed = once(child, 'close');
  try {
    child.stdin.write(Buffer.concat(frames.map(encodeMessage)));
    const decoder = new NativeDecoder();
    for await (const chunk of child.stdout) {
      const [reply] = decoder.push(chunk);
      if (reply) return reply;
    }
    assert.fail('No native reply');
  } finally { child.stdin.end(); await closed; clearTimeout(timer); }
}

test('staged host requires exact installed bytes before loading the controller', async t => {
  const names = Object.keys(JSON.parse(bundle.payload));
  for (const name of names) assert.equal(existsSync(join(host, name)), false);
  const size = names.reduce((n, name) => n + statSync(join('features/ai/host', name)).size, 0);
  assert.ok(statSync(archive).size < size);
  t.diagnostic(`${size} loose bytes, ${statSync(archive).size} archive bytes, ${Buffer.byteLength(bundle.payload)} installed bytes`);
  const chat = { type: 'chat', provider: 'unknown', id: 'fixture', message: 'invalid' };
  assert.deepEqual(await request({ type: 'assistant-package' }), bundle);
  assert.match((await request(chat)).error, /Cannot find module|install/i);
  assert.match((await request({ ...chat, assistant: 'bad' })).error, /Reinstall/);
  assert.match((await request({ type: 'assistant-activate', assistant: bundle.payload }, chat)).error, /Choose Codex or Claude/);
  assert.match((await request({ ...chat, assistant: bundle.payload })).error, /Choose Codex or Claude/);
  writeFileSync(archive, '{}');
  assert.equal((await request({ type: 'assistant-package' })).type, 'error');
});
