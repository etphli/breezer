import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

test('a pending RecallOS connection cannot restore a disconnected credential', { skip: process.platform !== 'darwin' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'breezer-recallos-'));
  const host = new URL('../../features/ai/host/', import.meta.url);
  for (const name of ['integration-lock.mjs', 'organato-windows.mjs']) {
    await copyFile(new URL(name, host), join(directory, name));
  }
  const service = 'breezer.test.' + randomUUID();
  const source = await readFile(new URL('recallos.mjs', host), 'utf8');
  const module = join(directory, 'recallos.mjs');
  await writeFile(module, source.replace('io.github.etphli.breezer.recallos', service)
    .replace("join(userInfo().homedir, 'Library', 'Application Support', 'io.github.etphli.breezer-integrations')", JSON.stringify(directory)));
  const { recallOSSettings } = await import(module);
  t.after(async () => {
    try { await recallOSSettings({ action: 'disconnect' }); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = once(server, 'request', { signal: AbortSignal.timeout(10_000) });
  const connect = spawn(process.execPath, [module, 'connect', origin, 'projects']);
  t.after(() => connect.kill());
  const ended = once(connect, 'exit');
  connect.stdin.end('rcl_' + 'a'.repeat(64));
  const [, response] = await request;
  const disconnect = recallOSSettings({ action: 'disconnect' });
  // Let an independently running Disconnect reach Keychain while the hub is waiting.
  await Promise.race([disconnect, setTimeout(500)]);
  response.end(JSON.stringify({ is_admin: false, write_policy: 'none', allowed_domains: ['projects'] }));
  assert.equal((await ended)[0], 0);
  await disconnect;
  assert.equal(await recallOSSettings({ action: 'status' }), null);
});
