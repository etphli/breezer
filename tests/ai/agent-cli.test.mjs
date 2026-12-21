import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { parse, sandboxHint, run as request } from '../../features/ai/cli/breezer.mjs';

test('parses typed flags, aliases, form values, timeouts and generated help', () => {
  assert.deepEqual(parse(['click','@e2','--tab','t4','--modifiers','alt,ctrl','--count','2']).params,
    { ref: 'ref_2', tab: 't4', modifiers: ['alt','ctrl'], count: 2 });
  assert.deepEqual(parse(['form-input','e2','["a","b"]']).params.value, ['a','b']);
  assert.equal(parse(['wait-for','--idle','--timeout','500']).params.timeout, 500);
  assert.match(parse(['read-page','--help']).help, /--filter interactive\|all/);
  assert.match(parse(['--help']).help, /form-input/);
  assert.equal(sandboxHint('/a b').split('\n').slice(1).join('\n'),
    '[permissions.<profile>.network.unix_sockets]\n"/a b" = "allow"');
});

async function fake(t) {
  const dir = fs.mkdtempSync('/tmp/bz-cli-'), path = dir+'/rpc';
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    createInterface({ input: socket }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      const send = data => socket.write(JSON.stringify({ jsonrpc: '2.0', id, ...data })+'\n');
      if (method === 'hello') return setTimeout(() => send({ result: {
        protocol: 1, browser: 'Breezer 1', profile: 'Test', grant: { id: 'granted' },
      } }), 300);
      if (method === 'tabs') return socket.end();
      if (method === 'hover') return send({ error: { code: -32000, message: 'Gone',
        data: { code: 'stale_ref', effect: 'none', recovery: 'breezer read-page' } } });
      send({ result: { ok: true, effect: 'none', tab_id: 't4', generation: 8, text: 'clicked '+params.ref,
        data: method === 'screenshot' ? { base64: 'YWJj' } : params } });
    });
  });
  server.listen(path);
  await once(server, 'listening');
  fs.chmodSync(path, 0o600);
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function run(args, input = '') {
    const child = spawn(process.execPath, ['features/ai/cli/breezer.mjs', ...args],
      { env: { ...process.env, BREEZER_AGENT_SOCKET: path } });
    let out = '', err = '';
    child.stdout.on('data', data => out += data);
    child.stderr.on('data', data => err += data);
    child.stdin.end(input);
    const [code] = await once(child, 'close');
    return { code, out, err };
  }
  return { run, dir, path };
}

test('CLI waits for approval, formats success and errors and distinguishes exit codes', async t => {
  const { run } = await fake(t);
  const [success, tool, usage, dropped] = await Promise.all([
    run(['click','e9']), run(['hover','e1']), run(['click']), run(['tabs']),
  ]);
  assert.equal(success.code, 0, success.err);
  assert.match(success.err, /waiting for approval in Breezer…/);
  assert.equal(success.out, 'ok tab=t4 gen=8\nclicked ref_9\n');
  assert.equal(tool.code, 1);
  assert.equal(tool.out, 'error code=stale_ref effect=none\nGone\nbreezer read-page\n');
  assert.equal(usage.code, 2);
  assert.equal(dropped.code, 3);
  assert.match(dropped.out, /effect=unknown/);
});

test('batch stdin, screenshot file, doctor and insecure socket permissions', async t => {
  const { run, dir, path } = await fake(t);
  const file = dir+'/out.png';
  const [batch, screenshot, doctor] = await Promise.all([
    run(['batch','--json'], '[{"method":"click","params":{"ref":"e3"}}]'),
    run(['screenshot',file,'--json']), run(['doctor']),
  ]);
  assert.equal(JSON.parse(batch.out).data.steps[0].params.ref, 'ref_3');
  assert.equal(JSON.parse(screenshot.out).data.path, file);
  assert.doesNotMatch(screenshot.out, /YWJj/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc');
  assert.match(doctor.out, /granted/);
  fs.chmodSync(path, 0o666);
  assert.equal((await run(['doctor'])).code, 3);
});

test('doctor recognizes an EPERM connecting to a private socket', async t => {
  const { path } = await fake(t);
  t.mock.method(net, 'connect', () => {
    const socket = new net.Socket();
    process.nextTick(() => socket.destroy(Object.assign(Error('denied'), { code: 'EPERM' })));
    return socket;
  });
  await assert.rejects(request({ name: 'doctor' }, path), error =>
    error.code === 'EPERM' && error.message.includes(sandboxHint(path)));
});

test('MCP and ordinary commands share session flags without changing CLI timeout semantics', () => {
  assert.match(parse(['--help']).help, /mcp /);
  assert.match(parse(['mcp', '--help']).help, /--session/);
  assert.deepEqual(parse(['mcp', '--session', 'job-1', '--timeout', '500']),
    { name: 'mcp', session: 'job-1', timeout: 500 });
  const wait = parse(['wait-for', '--idle', '--session', 'job-1', '--timeout', '500']);
  assert.equal(wait.session, 'job-1');
  assert.equal(wait.timeout, 5500);
  assert.deepEqual(wait.params, { idle: true, timeout: 500 });
  for (const name of ['mcp', 'tabs']) assert.throws(() => parse([name, '--session', '../bad']), /session/);
  assert.throws(() => parse(['mcp', '--json']), /Usage/);
  assert.throws(() => parse(['mcp', 'file']), /Usage/);
});
