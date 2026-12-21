#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { commands, methodsDocument, validate } from '../host/agent-commands.mjs';

function help(command) {
  if (!command) return ['breezer <command> [arguments] [--json] [--timeout ms] [--session name]',
    'Commands in one --session (default "default", or $BREEZER_SESSION) share tabs and refs.',
    ...methodsDocument().map(c => c.usage.padEnd(32)+c.description),
    'mcp                             Serve browser tools over stdio.',
    'doctor                          Check discovery, permissions and approval.',
    'Run breezer <command> --help for flags.'].join('\n');
  return ['breezer '+command.usage+' [--json] [--timeout ms]', command.description,
    ...Object.entries(command.params.properties).map(([key, rule]) =>
      '--'+key+' '+(rule.enum?.join('|') ?? rule.type ?? (rule.const ? '' : 'value'))),
    ...(command.name === 'batch' ? ['Read JSON steps from a file or stdin (-).'] : [])].join('\n');
}

export function parse(argv) {
  const [name, ...args] = argv;
  if (!name || name === '--help' || name === '-h') return { help: help() };
  const command = name === 'doctor' || name === 'mcp' ? commands.status : commands[name];
  if (!command) throw Error('Unknown command. Run breezer --help');
  const properties = command.params.properties;
  const options = { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, timeout: { type: 'string' }, session: { type: 'string' } };
  for (const [key, rule] of Object.entries(properties))
    options[key] = { type: rule.type === 'boolean' || rule.const === true ? 'boolean' : 'string' };
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  if (name === 'mcp' && values.help) return { help: 'breezer mcp [--session name] [--timeout ms]\nServe MCP over stdin/stdout.' };
  if (values.help) return { help: name === 'doctor' ? 'breezer doctor [--json]' : help(command) };
  const { json, timeout, session = process.env.BREEZER_SESSION || 'default', ...params } = values;
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(session)) throw Error('Use a --session name of 1-64 letters, digits, dots, dashes or underscores');
  const ms = timeout === undefined ? undefined : Number(timeout);
  if (ms !== undefined && (!Number.isInteger(ms) || ms < 1 || ms > 2147483647)) throw Error('Expected positive --timeout in milliseconds');
  if (name === 'mcp') {
    if (json || positionals.length) throw Error('Usage: breezer mcp [--session name] [--timeout ms]');
    return { name, session, timeout: ms };
  }
  if (name === 'wait-for' && ms !== undefined) params.timeout = ms;
  const keys = command.positional.filter(key => !Object.hasOwn(params, key));
  if (positionals.length > keys.length) throw Error('Usage: breezer '+command.usage);
  positionals.forEach((value, index) => { params[keys[index]] = value; });
  if (name === 'batch') {
    // Steps come inline as JSON, from a file, or from stdin with -.
    const inline = typeof params.steps === 'string' && /^\s*[[{]/.test(params.steps);
    const input = JSON.parse(inline ? params.steps : fs.readFileSync(!params.steps || params.steps === '-' ? 0 : params.steps, 'utf8'));
    params.steps = Array.isArray(input) ? input : input?.steps;
  }
  for (const [key, value] of Object.entries(params)) {
    if (['integer', 'number'].includes(properties[key].type)) params[key] = value === '' ? NaN : Number(value);
    if (key === 'modifiers') params[key] = value.split(',');
    if (key === 'value') {
      try { params.value = JSON.parse(value); } catch { /* Plain field text. */ }
    }
  }
  const error = validate(command.name, params);
  if (error) throw Error(error);
  return { name, params, json, session, timeout: name === 'wait-for' ? (ms ?? 30000)+5000 : ms };
}

function discover() {
  if (process.env.BREEZER_AGENT_SOCKET) return process.env.BREEZER_AGENT_SOCKET;
  const directory = join(homedir(), 'Library/Application Support/Breezer/AgentControl');
  const file = join(directory, 'current.json');
  privatePath(directory, 'isDirectory', 0o700);
  privatePath(file, 'isFile', 0o600);
  const info = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (info.version !== 1 || !info.socket) throw Error('Invalid Breezer discovery file');
  return info.socket;
}

function privatePath(path, kind, mode) {
  const stat = fs.lstatSync(path);
  if (!stat[kind]() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== mode)
    throw Error('Expected user-owned '+path+' with mode 0'+mode.toString(8));
}

export function sandboxHint(path) {
  return 'Codex sandbox may block this socket. Replace <profile> with your active profile in config.toml.\n'+
    '[permissions.<profile>.network.unix_sockets]\n'+JSON.stringify(path)+' = "allow"';
}

// The session token lets the next breezer process resume this session's tabs and refs.
export function tokenPath(socketPath, session) {
  const id = createHash('sha256').update(socketPath + ':' + process.ppid).digest('hex').slice(0, 12);
  return join(dirname(socketPath), 'sessions', id + '-' + session + '.token');
}

function readToken(file) {
  try {
    privatePath(file, 'isFile', 0o600);
    const token = fs.readFileSync(file, 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(token) ? token : undefined;
  } catch { return undefined; }
}

function saveToken(file, token) {
  try {
    if (!token) return fs.rmSync(file, { force: true });
    fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    privatePath(dirname(file), 'isDirectory', 0o700);
    const temp = file + '.' + process.pid;
    fs.writeFileSync(temp, token, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (error) {
    console.error('breezer: could not save the session token (' + error.code + '); the next command starts a new session.');
  }
}

export async function run({ name, params, timeout, session = 'default', onCreated, resumeToken }, path = discover()) {
  privatePath(path, 'isSocket', 0o600);
  const socket = net.connect(path);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  let dispatched = false;
  async function call(id, method, params, ms) {
    const data = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    if (Buffer.byteLength(data) > 1048576) throw Error('Request exceeds 1 MiB');
    const timer = setTimeout(() => socket.destroy(Error('Breezer timed out')), ms);
    try {
      socket.write(data+'\n');
      dispatched = id !== 1;
      for (;;) {
        const line = await lines.next();
        if (line.done) throw Error('Breezer disconnected');
        const reply = JSON.parse(line.value);
        if (reply.method === 'event') continue;
        if (reply.id !== id) throw Error('Unexpected response ID');
        if (reply.error) {
          const { code, effect, recovery, ...details } = reply.error.data;
          const failure = { ok: false, effect, error: { code, message: reply.error.message, recovery } };
          if (Object.keys(details).length) failure.data = details;
          return failure;
        }
        return reply.result;
      }
    } finally { clearTimeout(timer); }
  }
  const waiting = setTimeout(() => console.error('waiting for approval in Breezer…'), 250);
  try {
    const file = tokenPath(path, session), token = resumeToken ?? readToken(file);
    const hello = await call(1, 'hello', { client: 'breezer-cli', version: '1.0.0', label: 'Breezer CLI', session, ...(token && { token }),
      ...(resumeToken && { resumeOnly: true }) }, resumeToken ? 3000 : 65000);
    clearTimeout(waiting);
    if (hello.ok === false) return hello;
    if (hello.protocol !== 1 || !hello.grant) throw Error('Invalid bridge hello');
    if (resumeToken && hello.session?.token !== resumeToken) throw Error('Session already ended');
    if (hello.session?.created && hello.session.token) {
      onCreated?.(() => run({ name: 'close-session', params: {}, timeout: 3000, session, resumeToken: hello.session.token }, path));
    }
    if (hello.session?.token !== token) saveToken(file, hello.session?.token);
    if (name === 'doctor') return { ok: true, effect: 'none', data: { ...hello, session: { name: session } },
      text: path+' (0600)\n'+hello.browser+' '+hello.profile+'\ngrant '+JSON.stringify(hello.grant) };
    const result = await call(2, name, params, timeout ?? (name === 'batch' ? 1800000 : name === 'handoff' ? 600000 : name === 'claim-tab' ? 90000 : 60000));
    if (name === 'close-session' && result.ok && readToken(file) === hello.session?.token) saveToken(file);
    return result;
  } catch (error) {
    if (error.code === 'EPERM') error.message += '\n'+sandboxHint(path);
    error.dispatched = dispatched;
    throw error;
  } finally { clearTimeout(waiting); socket.destroy(); }
}

function saveImages(result, request) {
  if (!result || typeof result !== 'object') return;
  const image = result.data?.base64 ?? result.data?.png;
  if (typeof image === 'string') {
    const path = resolve(request?.params?.path || join(fs.mkdtempSync(join(tmpdir(), 'breezer-')), 'capture.png'));
    fs.writeFileSync(path, Buffer.from(image, 'base64'), { flag: 'wx', mode: 0o600 });
    result.data = { path };
    result.text = path;
  }
  const results = result.data?.results ?? result.data?.steps ?? result.data;
  if (request?.name === 'batch' && Array.isArray(results)) {
    results.forEach((item, index) => saveImages(item.result ?? item, request.params.steps[index]));
    result.text = results.map(item => (item.result ?? item).text).join('\n');
  }
}

function output(result, json) {
  if (json) return console.log(JSON.stringify(result));
  if (result.ok) {
    console.log('ok tab='+(result.tab_id ?? '-')+' gen='+(result.generation ?? '-'));
    if (result.text) console.log(result.text);
    if (result.next_cursor != null) console.log('continue --cursor '+result.next_cursor);
  } else {
    console.log('error code='+result.error.code+' effect='+result.effect);
    if (result.text) console.log(result.text);
    console.log(result.error.message);
    if (result.data?.skipped != null) console.log('skipped='+result.data.skipped);
    if (result.error.recovery) console.log(result.error.recovery);
  }
}

async function main() {
  let request;
  try {
    if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Breezer requires Node 22 or newer');
    request = parse(process.argv.slice(2));
    if (request.help) return console.log(request.help);
    if (request.name === 'methods') return console.log(JSON.stringify(methodsDocument()));
    if (request.name === 'mcp') {
      const { serve } = await import('./mcp.mjs');
      // MCP has a real end-of-task signal. A shell command instead keeps
      // its named session alive for the next invocation.
      let close;
      try {
        await serve({ ...request, onCreated: cleanup => { close = cleanup; } }, async options => {
          const result = await run(options);
          if (options.name === 'close-session' && result.ok) close = undefined;
          return result;
        });
      } finally {
        if (close) await close().catch(() => console.error('Breezer session cleanup unavailable. Check its tab folder.'));
      }
      return;
    }
    const result = await run(request);
    if (result.ok && request.name === 'table' && request.params.csv && !request.json) return console.log(result.text);
    try { saveImages(result, request); }
    catch (error) {
      process.exitCode = 1;
      return output({ ok: false, effect: result.effect, error: { code: 'invalid_params',
        message: error.message, recovery: 'breezer screenshot --help' } }, request.json);
    }
    output(result, request.json);
    if (!result.ok) process.exitCode = ['not_granted', 'disabled'].includes(result.error.code) ? 3 : 1;
  } catch (error) {
    process.exitCode = request ? 3 : 2;
    if (process.argv[2] === 'mcp') return console.error(error.message);
    output({ ok: false, effect: error.dispatched ? 'unknown' : 'none',
      error: { code: request ? 'disabled' : 'invalid_params', message: error.message,
        recovery: request ? 'breezer doctor' : 'breezer --help' } }, request?.json ?? process.argv.includes('--json'));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
