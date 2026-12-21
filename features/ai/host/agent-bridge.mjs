import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { commands, methodsDocument, validate } from './agent-commands.mjs';
import { resolvePeer } from './agent-peer.mjs';
import { MAX_OUTPUT_BYTES as limit, MAX_MESSAGE_BYTES as replyLimit } from './protocol.mjs';

export const SESSION_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

function failure(code, message, recovery = 'breezer doctor', effect = 'none') {
  return { code: -32000, message, data: { code, recovery, effect } };
}

function publish(path, info) {
  const temp = path+'.'+info.generation;
  try {
    fs.writeFileSync(temp, JSON.stringify(info), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, path);
  } finally { fs.rmSync(temp, { force: true }); }
}

async function clearStale(path, discovery) {
  const old = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!old) return;
  if (!old.isSocket()) throw Error('Expected a Unix socket');
  const probe = net.connect(path);
  probe.setTimeout(1500, () => probe.destroy(Error('Socket probe timed out')));
  try {
    await once(probe, 'connect');
    throw Error('Breezer bridge already running');
  } catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error;
  } finally { probe.destroy(); }
  if (fs.existsSync(discovery)) {
    const { pid } = JSON.parse(fs.readFileSync(discovery, 'utf8'));
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); throw Error('Breezer bridge PID still running'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  if (fs.lstatSync(path).ino !== old.ino) throw Error('Socket changed during probe');
  fs.unlinkSync(path);
}

export async function startBridge(hello, send, identify = resolvePeer) {
  // TODO(S2): named pipe with a user-only DACL.
  if (process.platform === 'win32') throw Error('Agent control requires Unix sockets in S1');
  const profile = hello.profile || 'Default';
  const hash = hello.profileHash || createHash('sha256').update(hello.profileId || profile).digest('hex').slice(0, 16);
  if (hash === 'current' || !/^[a-zA-Z0-9_-]+$/.test(hash)) throw Error('Invalid profile hash');
  const path = process.env.BREEZER_AGENT_SOCKET || join(homedir(), 'Library/Application Support/Breezer/AgentControl', hash+'.sock');
  const directory = dirname(path);
  if (Buffer.byteLength(path) > (process.platform === 'darwin' ? 103 : 107)) throw Error('Agent socket path too long');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = fs.lstatSync(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700)
    throw Error('AgentControl requires a private directory (0700)');
  const discovery = join(directory, hash+'.json'), current = join(directory, 'current.json');
  const generation = randomUUID();
  const info = { version: 1, socket: path, profile, generation, pid: process.pid };
  const clients = new Map();
  let sequence = 0, closed = false;
  await clearStale(path, discovery);
  const server = net.createServer(socket => {
    const connection = randomUUID(), pending = new Map();
    let helloId, granted = false, announced = false;
    function reply(id, result, error) {
      const line = JSON.stringify({ jsonrpc: '2.0', id, result, error });
      // Results such as full-page screenshots may exceed the request cap.
      if (Buffer.byteLength(line) > replyLimit || socket.writableLength > replyLimit) return socket.destroy();
      socket.write(line+'\n');
    }
    function request({ jsonrpc, id, method, params = {} }) {
      const invalid = message => reply(id, undefined, failure('invalid_params', message, 'breezer methods'));
      if (jsonrpc !== '2.0' || !(Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 128)))
        return socket.destroy();
      if (method === 'hello') {
        if (helloId !== undefined || typeof params?.client !== 'string' || typeof params.version !== 'string')
          return invalid('Send hello once with client and version');
        const session = params.session ?? 'default';
        if (typeof session !== 'string' || !SESSION_NAME.test(session))
          return invalid('Use a session name of 1-64 letters, digits, dots, dashes or underscores');
        const token = params.token;
        if (token !== undefined && (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)))
          return invalid('Session token must be 64 hexadecimal characters');
        helloId = id;
        identify(socket).then(peer => {
          if (closed || socket.destroyed || socket.readableEnded) return;
          if (typeof params.label === 'string') peer.displayLabel = params.label.slice(0, 100);
          announced = true;
          send({ type: 'agent.connect', connection, peer, session, token, resumeOnly: params.resumeOnly === true });
        }).catch(() => socket.destroy());
        return;
      }
      if (!granted) return reply(id, undefined, failure('not_granted', 'Complete hello first'));
      if (pending.size >= 32) return reply(id, undefined, failure('session_busy', 'Wait for outstanding calls'));
      const problem = validate(method, params);
      if (problem) return invalid(problem);
      if (method === 'methods') return reply(id, { ok: true, effect: 'none', text: JSON.stringify(methodsDocument()), data: methodsDocument() });
      const call = { type: 'agent.call', connection, id: ++sequence, method, params };
      if (Buffer.byteLength(JSON.stringify(call)) > limit) return invalid('Reduce request size');
      pending.set(call.id, id);
      send(call);
    }
    clients.set(connection, {
      receive(message) {
        if (message.type === 'agent.connected' && announced && !granted) {
          granted = Boolean(message.grant && !message.error);
          if (!granted) {
            reply(helloId, undefined, message.error || failure('not_granted', 'Approval denied'));
            return socket.destroySoon();
          }
          reply(helloId, { protocol: 1, browser: hello.browser || 'Breezer '+hello.version,
            profile, grant: message.grant, session: message.session, methods: Object.keys(commands) });
        } else if (message.type === 'agent.event' && granted) {
          const line = JSON.stringify({ jsonrpc: '2.0', method: 'event', params: message.event });
          if (Buffer.byteLength(line) > limit || socket.writableLength > limit) return socket.destroy();
          socket.write(line+'\n');
        } else if (message.type === 'agent.result' && pending.has(message.id)) {
          const id = pending.get(message.id);
          pending.delete(message.id);
          reply(id, message.result, message.error);
        }
      },
      stop() {
        if (socket.writableEnded || socket.destroyed) return;
        if (!granted && helloId !== undefined) reply(helloId, undefined, failure('disabled', 'Bridge closed'));
        for (const id of pending.values()) reply(id, undefined, failure('disabled', 'Bridge closed', 'breezer doctor', 'unknown'));
        socket.end();
        socket.destroySoon();
      },
    });
    socket.on('error', () => socket.destroy()).on('close', () => {
      clients.delete(connection);
      if (!closed && announced) send({ type: 'agent.disconnect', connection });
    });
    let chunks = [], length = 0;
    socket.on('data', chunk => {
      while (chunk.length && !socket.destroyed && !closed) {
        const end = chunk.indexOf(10);
        const part = end < 0 ? chunk : chunk.subarray(0, end);
        length += part.length;
        if (length > limit) return socket.destroy();
        chunks.push(part);
        if (end < 0) return;
        try { request(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)))); }
        catch { return socket.destroy(); }
        chunks = [];
        length = 0;
        chunk = chunk.subarray(end+1);
      }
    });
  });
  function close() {
    if (closed) return;
    closed = true;
    for (const client of clients.values()) client.stop();
    for (const file of [current, discovery]) {
      try {
        if (JSON.parse(fs.readFileSync(file, 'utf8')).generation === generation) fs.unlinkSync(file);
      } catch (error) { if (error.code !== 'ENOENT') console.error(error.message); }
    }
    server.close();
  }
  server.listen(path);
  await once(server, 'listening');
  try {
    fs.chmodSync(path, 0o600);
    publish(discovery, info);
    publish(current, info);
    send({ type: 'agent.ready', generation, profile });
  } catch (error) { close(); throw error; }
  return { info, close, receive(message) { clients.get(message?.connection)?.receive(message); } };
}
