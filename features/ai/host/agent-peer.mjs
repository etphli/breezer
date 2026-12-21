import { lstatSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./agent-peer', import.meta.url));
const intermediary = /^(?:node(js)?|bash|zsh|sh|dash|ksh|fish|env|python[\d.]*|ruby|perl|bun|deno|osascript|terminal|iterm2|warp|ghostty|alacritty|wezterm|login|breezer(?:\.mjs)?)$/i;

// Socket attribution is distinct from signature validation. The S1 probe only
// reads signing metadata. Neither an ancestor nor its team authorizes a grant.
function parseLegacyPeer(output) {
  const [header, ...lines] = output.trimEnd().split('\n');
  const match = /^peer=(\d+) audit.pid=\1$/.exec(header);
  if (!match || !lines.length || lines.length > 20) throw Error('Invalid peer credentials');
  const ancestry = lines.map(line => {
    const parts = /^(\d+) (\/.+?) (?:status=-?\d+|(\S+) (\S+))$/.exec(line);
    if (!parts || /[\r\0]/.test(line)) throw Error('Invalid peer path');
    const [, pid, path, signingId, teamId] = parts;
    return { pid: Number(pid), name: basename(path), path,
      signingId: signingId === '-' ? undefined : signingId, teamId: teamId === '-' ? undefined : teamId };
  });
  const direct = ancestry[0];
  if (direct.pid !== Number(match[1])) throw Error('Peer PID mismatch');
  const candidate = ancestry.find(item => !intermediary.test(item.name));
  const program = candidate ? { name: candidate.name, id: '',
    kind: candidate === direct ? 'unsigned' : 'intermediary' }
    : { name: direct.name, id: '', kind: 'intermediary' };
  return { pid: direct.pid, verified: false, executable: direct.path, signingId: direct.signingId,
    teamId: direct.teamId, ancestry, program };
}

// Only reviewed, dedicated clients can share sessions or receive Always.
// Unknown Developer ID programs include interpreters and general-purpose relays.
const clients = new Map([['2DC432GLL2:codex', 'Codex']]);

function parseReport(output) {
  const { pid, auditPid, ancestry: records, developer } = JSON.parse(output);
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid !== auditPid || !Array.isArray(records) ||
      records.length > 20 || records[0]?.pid !== pid) throw Error('Invalid peer credentials');
  const ancestry = records.map(({ pid, path }) => {
    if (!Number.isSafeInteger(pid) || pid <= 1 || typeof path !== 'string' || !path.startsWith('/') ||
        path.endsWith('/') || path.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(path)) throw Error('Invalid peer path');
    return { pid, name: basename(path), path };
  });
  const direct = ancestry[0];
  const { teamId, signingId } = developer ?? {};
  if (developer !== null && (typeof teamId !== 'string' || !/^[A-Z0-9]{10}$/.test(teamId) ||
      typeof signingId !== 'string' || !/^[a-zA-Z0-9._-]{1,512}$/.test(signingId))) throw Error('Invalid signer');
  const key = teamId + ':' + signingId;
  const name = clients.get(key);
  const program = name ? { name, kind: 'signed', id: 'macos:' + key } :
    { name: direct.name, kind: developer || intermediary.test(direct.name) ? 'intermediary' : 'unsigned', id: '' };
  return { pid, verified: !!developer, executable: direct.path, signingId, teamId, ancestry, program };
}

// Keep S1 fixtures readable. Live probes accept only the structured format.
export function parsePeer(output) {
  return output.startsWith('peer=') ? parseLegacyPeer(output) : parseReport(output);
}

export async function resolvePeer(socket) {
  const file = lstatSync(helper, { throwIfNoEntry: false });
  if (!file) return { verified: false, ancestry: [], program: { name: 'Unknown program', id: '', kind: 'unknown' } };
  if (!file.isFile() || file.mode & 0o022 || ![0, process.getuid()].includes(file.uid)) throw Error('Unsafe peer helper');
  return new Promise((resolve, reject) => {
    // Node pauses streams passed as child stdio. The helper only inspects
    // socket metadata, so keep the bridge reading subsequent CLI requests.
    const flowing = socket.readableFlowing;
    const probe = spawn(helper, [], { stdio: ['ignore', 'pipe', 'ignore', socket],
      env: {}, timeout: 3000, killSignal: 'SIGKILL' });
    if (flowing) socket.resume();
    let size = 0;
    const chunks = [];
    probe.stdout.on('data', chunk => {
      size += chunk.length;
      if (size <= 100000) chunks.push(chunk);
      else probe.kill('SIGKILL');
    });
    probe.stdout.once('error', reject);
    probe.once('error', reject);
    probe.once('close', code => {
      if (code !== 0 || size > 100000) return reject(Error('Peer attribution failed'));
      try { resolve(parseReport(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch (error) { reject(error); }
    });
  });
}
