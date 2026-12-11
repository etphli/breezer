import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { JsonLineProcess } from '../../features/ai/host/cli.mjs';
import { HostController } from '../../features/ai/host/controller.mjs';
import { encodeMessage, MAX_OUTPUT_BYTES } from '../../features/ai/host/protocol.mjs';
import { CodexProvider } from '../../features/ai/host/codex.mjs';
import { ClaudeProvider } from '../../features/ai/host/claude.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const delta = text => ({ method: 'item/agentMessage/delta', params: { delta: text } });
const complete = { method: 'turn/completed', params: { turn: { status: 'completed' } } };
const claudeStart = { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'StructuredOutput' } } };
const claudeDelta = text => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: text } } });
const claudeResult = (text, action = null) => ({ type: 'result', subtype: 'success', structured_output: { text, action } });
const frameBytes = message => encodeMessage(message).length - 4;
const deltas = messages => messages.filter(m => m.type === 'delta');
function canonical(events) {
  const result = [];
  for (const event of events) {
    if (event.type === 'delta' && result.at(-1)?.type === 'delta' && event.id === result.at(-1).id) result.at(-1).text += event.text;
    else result.push({ ...event, ...(event.type === 'tool' ? { requestId: '<uuid>' } : {}) });
  }
  return result;
}
// Real controller and JSON-lines transport over a fake child; `custom` replaces the provider.
async function fixture({ kind = 'codex', onSend, custom } = {}) {
  const child = new EventEmitter(), messages = [], writes = [];
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
  const lines = values => values.map(value => JSON.stringify(value)).join('\n') + '\n';
  child.stdin = new Writable({ write(chunk, _encoding, callback) {
    const message = JSON.parse(String(chunk)); writes.push(message); callback();
    if (message.id && ['thread/start', 'turn/start'].includes(message.method)) queueMicrotask(() => child.stdout.write(lines([{ id: message.id, result: message.method === 'thread/start' ? { thread: { id: 'thread' } } : { turn: { id: 'turn' } } }])));
  } });
  child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; queueMicrotask(() => child.emit('close', 0)); } return true; };
  const rpc = new JsonLineProcess('/fake-only', [], { env: {}, cwd: '/fake-only', spawnProcess: () => child });
  let provider;
  if (custom) provider = { id: 'codex', discover: async () => ({}), chat: (_chat, api) => new Promise((resolve, reject) => {
    rpc.on('message', event => custom(event, api, resolve, reject));
    rpc.on('closed', reject);
    api.signal.addEventListener('abort', () => { rpc.close(); resolve(); }, { once: true });
  }) };
  else if (kind === 'claude') {
    const real = new ClaudeProvider();
    // The actual structured-output parser and emitter, without filesystem setup.
    provider = { id: 'claude', discover: async () => ({}), async chat(_chat, api) {
      const result = await real.round(rpc, [], api.emit);
      if (result.action) await api.callTool(result.action.name, result.action.args);
      await rpc.close();
    } };
  } else {
    provider = new CodexProvider();
    provider.status = { available: true }; provider.authenticated = true;
    provider.models = [{ id: 'fixture', reasoningEfforts: [] }];
    provider.discover = async () => ({}); provider.isolate = async () => ({ cleanup: async () => {} });
    provider.preflight = async () => {}; provider.start = async () => rpc;
  }
  const host = new HostController([provider], message => { encodeMessage(message); messages.push(message); onSend?.(message, host); });
  const run = host.receive({ type: 'chat', id: 'stream', provider: provider.id, model: 'fixture', message: 'test', control: true });
  await tick();
  return { rpc, child, host, run, messages, writes,
    push(values) { child.stdout.write(lines(values)); },
    async dispose() { host.close(); await rpc.close(); await run; child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); },
  };
}

test('a nested provider notification flushes before terminal completion', async () => {
  const f = await fixture();
  try {
    f.rpc.once('message', () => f.child.stdout.emit('data', JSON.stringify(delta('nested')) + '\n'));
    f.push([delta('a'), delta('b')]);
    f.push([complete]);
    await f.run;
    assert.deepEqual(canonical(f.messages).map(m => m.text ?? m.type), ['abnested', 'complete']);
  } finally { await f.dispose(); }
});

test('Codex and Claude batch several text lines from one chunk into one native frame', async () => {
  for (const kind of ['codex', 'claude']) {
    const f = await fixture({ kind });
    try {
      f.push(kind === 'codex' ? [delta('hello '), delta('é'), delta('😀'), complete] : [claudeStart, claudeDelta('{"text":"hello '), claudeDelta('é'), claudeDelta('😀'), claudeResult('hello é😀')]);
      // The parser turn flushes before write returns, without a microtask or timer.
      assert.deepEqual(deltas(f.messages), [{ type: 'delta', text: 'hello é😀', id: 'stream' }]);
      await f.run;
      assert.deepEqual(f.messages.at(-1), { type: 'complete', id: 'stream' });
    } finally { await f.dispose(); }
  }
});

test('separate parser turns and every UTF-8 split preserve text, IDs and completion', async () => {
  const wire = Buffer.from([delta('é😀'), delta('\0"\\\ud800'), complete].map(JSON.stringify).join('\n') + '\n');
  for (let split = 0; split <= wire.length; split++) {
    const f = await fixture();
    try {
      f.child.stdout.write(wire.subarray(0, split)); f.child.stdout.write(wire.subarray(split)); await f.run;
      assert.deepEqual(canonical(f.messages), [{ type: 'delta', id: 'stream', text: 'é😀\0"\\\ud800' }, { type: 'complete', id: 'stream' }]);
    } finally { await f.dispose(); }
  }
  const f = await fixture();
  try { f.push([delta('a')]); assert.equal(f.messages.length, 1); f.push([delta('b')]); assert.equal(f.messages.length, 2); f.push([complete]); await f.run; }
  finally { await f.dispose(); }
});

test('nontext parser messages break batches, including deferred Codex tool requests', async () => {
  const f = await fixture();
  try {
    f.push([delta('a'), { id: 77, method: 'item/tool/call', params: { tool: 'browser_snapshot', arguments: {} } }, delta('b')]);
    assert.deepEqual(f.messages.map(m => m.text), ['a', 'b']);
    await tick(); const tool = f.messages.find(m => m.type === 'tool'); assert.ok(tool);
    await f.host.receive({ type: 'toolResult', id: 'stream', requestId: tool.requestId, result: { text: 'ok' } });
    await tick(); assert.equal(f.writes.find(m => m.id === 77).result.success, true);
    f.push([complete]); await f.run;
  } finally { await f.dispose(); }
});

test('nontext emissions and synchronous tool calls flush pending text first', async () => {
  const between = await fixture({ custom(event, api, resolve) {
    if (event.type === 'tool') { void api.callTool('browser_snapshot', {}).catch(() => {}); }
    else if (event.type === 'done') resolve();
    else api.emit(event);
  } });
  try {
    between.push([{ type: 'delta', text: 'a' }, { type: 'usage', value: 2 }, { type: 'delta', text: 'b' }, { type: 'tool' }, { type: 'done' }]);
    await between.run; assert.deepEqual(between.messages.map(m => m.type), ['delta', 'usage', 'delta', 'tool', 'complete']);
  } finally { await between.dispose(); }
  const inside = await fixture({ custom(event, api, resolve) {
    if (event.method === 'done') { resolve(); return; }
    api.emit({ type: 'delta', text: event.params.delta });
    if (event.params.usage) api.emit({ type: 'usage', value: 1 });
  } });
  try {
    inside.push([delta('a'), { method: 'item/agentMessage/delta', params: { delta: 'b', usage: true } }, delta('c'), { method: 'done' }]);
    await inside.run; assert.deepEqual(canonical(inside.messages), [
      { type: 'delta', id: 'stream', text: 'ab' }, { type: 'usage', id: 'stream', value: 1 }, { type: 'delta', id: 'stream', text: 'c' }, { type: 'complete', id: 'stream' },
    ]);
  } finally { await inside.dispose(); }
});

test('batched text fills exact UTF-8 frame limits without splitting characters or escapes', async () => {
  const capacity = MAX_OUTPUT_BYTES - frameBytes({ type: 'delta', text: '', id: 'stream' });
  const cases = [[['x'.repeat(10), 'x'.repeat(capacity - 10)], 1], [['\ud83d', '\ude00'], 1], [Array(300).fill(''), 2]];
  for (const unit of ['x', 'é', '😀', '"\n\\', '\ud800']) {
    const unitBytes = Buffer.byteLength(JSON.stringify(unit)) - 2;
    const text = unit.repeat(Math.floor(capacity / unitBytes)) + 'x'.repeat(capacity % unitBytes);
    cases.push([[text.slice(0, 2), text.slice(2), '!'], 2, unit !== '😀']);
  }
  for (const [parts, frames, exactFill] of cases) {
    const f = await fixture();
    try {
      f.push([...parts.map(delta), complete]); await f.run;
      const sent = deltas(f.messages);
      assert.equal(sent.map(m => m.text).join(''), parts.join(''));
      assert.equal(sent.length, frames);
      for (const m of f.messages) assert.ok(frameBytes(m) <= MAX_OUTPUT_BYTES);
      if (exactFill) assert.equal(frameBytes(sent[0]), MAX_OUTPUT_BYTES);
    } finally { await f.dispose(); }
  }
  const f = await fixture();
  try { f.push([delta('x'.repeat(capacity + 1)), complete]); await f.run; assert.match(f.messages.at(-1).error, /Invalid CLI response: Native response is too large/); }
  finally { await f.dispose(); }
});

test('malformed JSON, listener, provider and send failures keep text before the terminal error', async () => {
  const failures = {
    malformed: /Invalid CLI response: .*JSON/, listener: /^Invalid CLI response: listener failed$/, provider: /^provider failed$/,
    send: /^Invalid CLI response: send failed$/, exit: /^Invalid CLI response: send failed$/,
  };
  for (const [mode, error] of Object.entries(failures)) {
    let failed = false;
    const f = await fixture({ onSend(m) { if (['send', 'exit'].includes(mode) && m.type === 'delta' && !failed) { failed = true; throw new Error('send failed'); } } });
    try {
      if (mode === 'listener') f.rpc.on('message', m => { if (m.method === 'fixture-error') throw new Error('listener failed'); });
      if (mode === 'malformed') f.child.stdout.write(JSON.stringify(delta('kept')) + '\n{broken}\n');
      // `exit` throws when the batch flushes at parser-turn exit, with no later line.
      else f.push([delta('kept'), ...{ send: [complete], exit: [], listener: [{ method: 'fixture-error' }], provider: [{ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'provider failed' } } } }] }[mode]]);
      await f.run;
      assert.deepEqual(f.messages.map(m => m.type), ['delta', 'error'], mode);
      assert.equal(f.messages[0].text, 'kept'); assert.match(f.messages[1].error, error, mode);
    } finally { await f.dispose(); }
  }
});

test('cancel reentrancy, shutdown and late output never leak buffered text across runs', async () => {
  for (const ending of ['cancel', 'close', 'before-flush']) {
    const f = await fixture({ onSend(message, host) { if (message.type !== 'delta') return; if (ending === 'cancel') void host.receive({ type: 'cancel', id: 'stream' }); else if (ending === 'close') host.close(); } });
    try {
      if (ending === 'before-flush') f.rpc.once('message', () => f.host.close());
      f.push([delta('a'), delta('b'), complete]); await f.run;
      // Cancelling while flushing keeps the batch; cancelling before the flush drops later lines.
      assert.deepEqual(f.messages, [{ type: 'delta', text: ending === 'before-flush' ? 'a' : 'ab', id: 'stream' }, { type: 'complete', id: 'stream', cancelled: true }]);
      f.push([delta('late')]); assert.equal(f.messages.length, 2);
    } finally { await f.dispose(); }
  }
});

test('Claude terminal suffix, separator, action and failure sequences keep their order', async () => {
  for (const failed of [false, true]) {
    const f = await fixture({ kind: 'claude' });
    try {
      f.push([claudeStart, claudeDelta('{"text":"a'), failed ? { type: 'result', subtype: 'error', errors: ['Claude fixture failure'] } : claudeResult('abcd', { name: 'browser_snapshot', args: {} })]);
      await tick();
      if (!failed) {
        const tool = f.messages.find(m => m.type === 'tool'); assert.ok(tool);
        assert.deepEqual(deltas(f.messages).map(m => m.text), ['a', 'bcd', '\n\n']);
        await f.host.receive({ type: 'toolResult', id: 'stream', requestId: tool.requestId, result: { text: 'ok' } });
      }
      await f.run;
      assert.deepEqual(canonical(f.messages), failed
        ? [{ type: 'delta', text: 'a', id: 'stream' }, { type: 'error', id: 'stream', error: 'Claude fixture failure' }]
        : [{ type: 'delta', text: 'abcd\n\n', id: 'stream' }, { type: 'tool', id: 'stream', requestId: '<uuid>', name: 'browser_snapshot', args: {} }, { type: 'complete', id: 'stream' }]);
    } finally { await f.dispose(); }
  }
});

test('replacement runs cannot receive pending or late text from a cancelled run', async () => {
  const f = await fixture({ custom(event, api, resolve) {
    if (event.method === 'done') resolve();
    else api.emit({ type: 'delta', text: event.params.delta });
  } });
  try {
    f.push([delta('old')]); await f.host.receive({ type: 'cancel', id: 'stream' }); await f.run;
    const next = f.host.receive({ type: 'chat', id: 'replacement', provider: 'codex', message: 'next' });
    await tick(); f.push([delta('new'), { method: 'done' }]); await next;
    assert.deepEqual(f.messages.map(m => [m.type, m.id, m.text]), [
      ['delta', 'stream', 'old'], ['complete', 'stream', undefined], ['delta', 'replacement', 'new'], ['complete', 'replacement', undefined],
    ]);
  } finally { await f.dispose(); }
});

test('unknown event shapes keep spreading behavior and extra fields', async () => {
  const events = [null, undefined, { type: 'delta', text: 'extra', metadata: 1 }, Object.assign(Object.create({ type: 'delta', text: 'inherited' }), { a: 1, b: 2 })];
  const f = await fixture({ custom(event, api, resolve) {
    if (event.method === 'done') resolve();
    else for (const value of events) api.emit(value);
  } });
  try {
    f.push([delta('trigger'), { method: 'done' }]); await f.run;
    assert.deepEqual(f.messages, [...events.map(event => ({ ...event, id: 'stream' })), { type: 'complete', id: 'stream' }]);
  } finally { await f.dispose(); }
});
