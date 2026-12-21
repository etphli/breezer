import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parsePeer } from '../../features/ai/host/agent-peer.mjs';

const developer = { teamId: '2DC432GLL2', signingId: 'codex' };
const report = { pid: 45, auditPid: 45, developer, ancestry: [{ pid: 45, path: '/Some App/codex' }] };
const parse = changes => parsePeer(JSON.stringify({ ...report, ...changes }));

test('only reviewed direct Developer ID pairs receive stable keys', () => {
  assert.deepEqual(parse({}).program, { kind: 'signed', name: 'Codex', id: 'macos:2DC432GLL2:codex' });
  for (const identity of [null, { ...developer, signingId: 'node' }, { ...developer, teamId: 'OTHER12345' }]) {
    const peer = parse({ developer: identity, ancestry: [
      { pid: 45, path: '/tmp/codex' }, { pid: 33, path: '/bin/codex', ...developer }
    ] });
    assert.equal(peer.program.id, '');
    assert.notEqual(peer.program.kind, 'signed');
    assert.equal(peer.verified, !!identity);
  }
  assert.equal(parsePeer('peer=45 audit.pid=45\n45 /bin/codex codex 2DC432GLL2').verified, false);
});

test('rejects inconsistent credentials, ambiguous paths and malformed signers', () => {
  for (const changes of [{ auditPid: 44 }, { ancestry: [] }, { ancestry: [{ pid: 44, path: '/bin/a' }] },
    { ancestry: [{ pid: 45, path: '/tmp/a\n45 /bin/codex' }] }, { developer: {} },
    { developer: { ...developer, signingId: 'codex:other' } }, { ancestry: Array(21).fill(report.ancestry[0]) }])
    assert.throws(() => parse(changes));
});

test('macOS probes live socket clients and ignores ad hoc signing claims', {
  skip: process.platform !== 'darwin', timeout: 20000
}, async t => {
  const dir = mkdtempSync(join(homedir(), 'breezer-peer-'));
  const sockets = mkdtempSync('/tmp/bz-peer-');
  t.after(() => {
    for (const path of [dir, sockets]) rmSync(path, { recursive: true, force: true });
  });
  const source = new URL('../../features/ai/host/', import.meta.url);
  copyFileSync(new URL('agent-peer.mjs', source), join(dir, 'agent-peer.mjs'));
  const helper = join(dir, 'agent-peer');
  execFileSync('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-fobjc-arc',
    'agent-peer.m', '-framework', 'Foundation', '-framework', 'Security', '-lbsm', '-o', helper], { cwd: source });
  assert.equal(spawnSync(helper).status, 1, 'reject missing socket');
  const { resolvePeer } = await import(join(dir, 'agent-peer.mjs'));
  const path = join(sockets, 'test.sock');
  const server = net.createServer();
  server.listen(path);
  await once(server, 'listening');
  try {
    const accepted = once(server, 'connection');
    const client = net.connect(path);
    const [socket] = await accepted;
    try {
      socket.resume();
      const peer = await resolvePeer(socket);
      assert.equal(socket.isPaused(), false, 'the next CLI command must reach the bridge after approval');
      const nextCommand = once(socket, 'data');
      client.write('tabs');
      assert.equal((await nextCommand)[0].toString(), 'tabs');
      assert.equal(peer.pid, process.pid);
      assert.equal(peer.program.id, '');
      assert.notEqual(peer.program.kind, 'signed');
      // Source builds of Node may be unsigned. Official macOS builds give
      // us a real positive signature check without invoking an agent.
      const signature = spawnSync('/usr/bin/codesign', ['-dv', process.execPath], { encoding: 'utf8' });
      if (signature.stderr.includes('TeamIdentifier=HX7739G8FX')) {
        assert.equal(peer.verified, true);
        assert.equal(peer.signingId, 'node');
        assert.equal(peer.teamId, 'HX7739G8FX');
      }
      chmodSync(helper, 0o777);
      await assert.rejects(resolvePeer(socket), /Unsafe peer helper/);
      chmodSync(helper, 0o755);
    } finally {
      client.destroy();
      socket.destroy();
    }

    const fake = join(dir, 'codex');
    copyFileSync('/usr/bin/nc', fake);
    chmodSync(fake, 0o755);
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'codex', fake]);
    const next = once(server, 'connection');
    const child = spawn(fake, ['-U', path]);
    try {
      const [socket] = await Promise.race([next, once(child, 'exit').then(() => { throw Error('Client exited'); })]);
      try {
        const peer = await resolvePeer(socket);
        assert.equal(peer.pid, child.pid);
        assert.equal(peer.verified, false);
        assert.deepEqual(peer.program, { name: 'codex', id: '', kind: 'unsigned' });
      } finally { socket.destroy(); }
    } finally { child.kill(); }
  } finally { server.close(); }
});
