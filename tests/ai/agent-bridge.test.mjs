import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { startBridge } from '../../features/ai/host/agent-bridge.mjs';
import { NativeDecoder, encodeMessage } from '../../features/ai/host/protocol.mjs';

const hello = { type: 'agent.hello', profileHash: 'test', profile: 'Work', version: '1.3.7' };
function fixture(t) {
  const dir = fs.mkdtempSync('/tmp/bz-agent-');
  const path = dir+'/test.sock';
  const previous = process.env.BREEZER_AGENT_SOCKET;
  process.env.BREEZER_AGENT_SOCKET = path;
  t.after(() => {
    if (previous === undefined) delete process.env.BREEZER_AGENT_SOCKET;
    else process.env.BREEZER_AGENT_SOCKET = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path };
}

async function setup(t) {
  const { dir, path } = fixture(t);
  const input = new PassThrough({ objectMode: true }), output = new PassThrough({ objectMode: true });
  const frames = output[Symbol.asyncIterator]();
  const next = async () => (await frames.next()).value;
  const bridge = await startBridge(hello, message => output.write(message));
  input.on('data', bridge.receive);
  t.after(bridge.close);
  assert.equal((await next()).type, 'agent.ready');
  function client() {
    const socket = net.connect(path);
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await lines.next()).value);
    const send = (id, method, params) => socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params })+'\n');
    t.after(() => socket.destroy());
    send(1, 'hello', { client: 'fake', version: '1', label: 'untrusted', verified: true });
    return { socket, read, send };
  }
  return { bridge, next, client, emit: frame => input.write(frame), path, dir };
}

test('consent gates forwarding, isolates repeated IDs, normalizes calls, pushes events and disconnects', async t => {
  const { client, next, emit, bridge, path, dir } = await setup(t);
  for (const file of [dir, path, dir+'/current.json', dir+'/test.json'])
    assert.equal(fs.statSync(file).mode & 0o777, file === dir ? 0o700 : 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(dir+'/current.json')), bridge.info);
  const a = client(), connect = await next();
  assert.equal(connect.type, 'agent.connect');
  assert.equal(connect.peer.verified, false);
  assert.equal(connect.peer.displayLabel, 'untrusted');
  assert.equal(connect.session, 'default');
  a.send(2, 'tabs');
  assert.equal((await a.read()).error.data.code, 'not_granted');
  const grant = connection => emit({ type: 'agent.connected', connection, grant: { id: 'ok' } });
  grant(connect.connection);
  assert.equal((await a.read()).result.protocol, 1);
  a.send(3, 'click', { ref: 'bad' });
  assert.equal((await a.read()).error.data.code, 'invalid_params');
  const b = client(), other = await next();
  grant(other.connection);
  await b.read();
  a.send(4, 'click', { ref: '@e5' });
  const first = await next();
  b.send(4, 'tabs');
  const second = await next();
  assert.equal(first.params.ref, 'ref_5');
  assert.notEqual(first.id, second.id);
  emit({ ...second, type: 'agent.result', result: { ok: true } });
  assert.equal((await b.read()).id, 4);
  emit({ type: 'agent.event', connection: connect.connection, event: { type: 'stopped' } });
  assert.deepEqual(await a.read(), { jsonrpc: '2.0', method: 'event', params: { type: 'stopped' } });
  b.socket.end();
  assert.equal((await next()).type, 'agent.disconnect');
  bridge.close();
  assert.equal((await a.read()).error.data.effect, 'unknown');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('limits pending calls to 32 and rejects an unterminated line over 1 MiB', async t => {
  const { client, next, emit } = await setup(t);
  const a = client(), { connection } = await next();
  emit({ type: 'agent.connected', connection, grant: {} });
  await a.read();
  for (let i = 0; i < 33; i++) a.send(i+2, 'tabs');
  assert.equal((await a.read()).error.data.code, 'session_busy');
  const closed = once(a.socket, 'close');
  a.socket.write(Buffer.alloc(1048577, 32));
  await closed;
});

test('refuses a live endpoint and recovers after an abrupt exit', async t => {
  const { path } = fixture(t);
  const child = spawn(process.execPath, ['-e', 'require("net").createServer().listen(process.argv[1],()=>console.log("ready"))', path]);
  t.after(() => child.kill());
  await once(child.stdout, 'data');
  await assert.rejects(startBridge(hello, () => {}), /already running/);
  assert.ok(fs.existsSync(path));
  child.kill('SIGKILL');
  await once(child, 'close');
  const bridge = await startBridge(hello, () => {});
  assert.ok(fs.statSync(path).isSocket());
  bridge.close();
});

for (const stop of ['EOF', 'SIGTERM']) test('native handoff starts bridge and cleans up on '+stop, async t => {
  const { dir, path } = fixture(t);
  const child = spawn(process.execPath, ['features/ai/host/main.mjs',
    'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/', '--breezer-handoff-fd=3'],
    { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] });
  t.after(() => child.kill());
  child.stdio[3].end(encodeMessage(hello));
  const decoder = new NativeDecoder();
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    if (decoder.push(chunk)[0]?.type === 'agent.ready') break;
  }
  assert.ok(fs.existsSync(path));
  const exit = once(child, 'close');
  if (stop === 'EOF') child.stdin.end();
  else child.kill(stop);
  assert.equal((await exit)[0], 0);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a denied hello returns the consent error and closes without forwarding tools', async t => {
  const { client, next, emit } = await setup(t);
  const a = client(), { connection } = await next();
  const closed = once(a.socket, 'close');
  const error = { code: -32000, message: 'Denied', data: { code: 'not_granted', effect: 'none', recovery: 'breezer doctor' } };
  emit({ type: 'agent.connected', connection, error });
  assert.deepEqual((await a.read()).error, error);
  await closed;
  assert.equal((await next()).type, 'agent.disconnect');
});
