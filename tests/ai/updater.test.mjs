import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRelease, validateManifest } from '../../features/ai/host/updater.mjs';
import { replaceApp } from '../../features/ai/host/update-worker.mjs';
const commit = 'a'.repeat(40), next = 'b'.repeat(40);
const manifest = { schema: 1, platform: 'darwin-arm64', commit: next, sha256: 'c'.repeat(64), asset: 'Breezer-v1.2.0-arm64.dmg' };
const release = { tag_name: 'v1.2.0', assets: [
  { name: 'breezer-update.json', browser_download_url: 'https://github.com/etphli/breezer/releases/download/v1.2.0/breezer-update.json' },
  { name: manifest.asset, browser_download_url: 'https://github.com/etphli/breezer/releases/download/v1.2.0/Breezer-v1.2.0-arm64.dmg', size: 1234, digest: 'sha256:' + manifest.sha256 },
] };
const fetchJSON = status => async url => url.endsWith('/latest') ? release : url.endsWith('.json') ? manifest : { status };
test('current builds need only the public GitHub manifest even when the API quota is exhausted', async () => {
  const calls = [];
  const result = await checkRelease({ commit: next }, async url => {
    calls.push(url);
    if (url.includes('/releases/latest/download/')) return manifest;
    throw Error('GitHub is limiting update checks.');
  });
  assert.equal(result.notice, 'Breezer is up to date.');
  assert.deepEqual(calls, ['https://github.com/etphli/breezer/releases/latest/download/breezer-update.json']);
});

test('a cached release must match GitHub and prove ancestry before offering an update', async () => {
  const cache = { ...release, commits: [next, commit] };
  const read = async url => {
    if (url.startsWith('https://breezer-browser.vercel.app/')) return cache;
    if (url.endsWith('.json')) return manifest;
    throw Error('GitHub is limiting update checks.');
  };
  assert.equal((await checkRelease({ commit }, read)).candidate.sha256, manifest.sha256);
  cache.commits = [commit, next];
  await assert.rejects(checkRelease({ commit }, read), /limiting/);
  const fallback = url => url.includes('vercel.app') ? Promise.resolve(cache) : fetchJSON('ahead')(url);
  assert.equal((await checkRelease({ commit }, fallback)).available, true, 'stale snapshot uses the direct comparison');
  cache.commits = [next, commit];
  cache.assets = structuredClone(release.assets);
  cache.assets[1].digest = 'sha256:' + 'e'.repeat(64);
  await assert.rejects(checkRelease({ commit }, read), /disagree/);
});

test('offers only a stable descendant release, not older or diverged commits', async () => {
  assert.equal((await checkRelease({ commit }, fetchJSON('ahead'))).available, true);
  for (const status of ['behind', 'identical', 'diverged']) assert.equal((await checkRelease({ commit }, fetchJSON(status))).available, false);
  assert.equal((await checkRelease({ commit: next }, fetchJSON('ahead'))).available, false);
});
test('rejects missing identity, prereleases, untrusted assets, checksum conflicts and wrong architecture', async () => {
  await assert.rejects(checkRelease({}, fetchJSON('ahead')), /identity/);
  await assert.rejects(checkRelease({ commit }, async () => ({ ...release, prerelease: true })), /stable/);
  for (const patch of [{ platform: 'linux' }, { sha256: 'd'.repeat(64) }, { asset: '../Breezer.dmg' }, { commit: 'main' }]) assert.throws(() => validateManifest({ ...manifest, ...patch }, release));
  const bad = structuredClone(release); bad.assets[1].browser_download_url = 'https://evil.test/Breezer.dmg';
  assert.throws(() => validateManifest(manifest, bad));
});
test('older releases without metadata explain why update cannot proceed', async () => {
  const value = await checkRelease({ commit }, async () => ({ ...release, assets: [] }));
  assert.equal(value.available, false); assert.match(value.notice, /does not support/);
});
for (const failure of ['verify', 'launch', null]) test(`transaction keeps profile and ${failure ? 'rolls back after ' + failure : 'retains old app backup'}`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'breezer-updater-test-'));
  try {
    const app = join(root, 'Breezer.app'), staged = join(root, 'staged.app'), backup = join(root, 'backup.app');
    await mkdir(app); await mkdir(staged); await writeFile(join(app, 'version'), 'old'); await writeFile(join(staged, 'version'), 'new'); await writeFile(join(root, 'profile'), 'private');
    const verify = async () => { if (failure === 'verify') throw new Error('verify failed'); };
    const launch = async path => { if (failure === 'launch' && await readFile(join(path, 'version'), 'utf8') === 'new') throw new Error('launch failed'); };
    const operation = replaceApp(staged, app, backup, verify, launch);
    if (failure) await assert.rejects(operation); else await operation;
    assert.equal(await readFile(join(app, 'version'), 'utf8'), failure ? 'old' : 'new');
    assert.equal(await readFile(join(root, 'profile'), 'utf8'), 'private');
    if (!failure) assert.equal(await readFile(join(backup, 'version'), 'utf8'), 'old');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('update settings require an explicit install click and show helper errors', async () => {
  const { readFileSync } = await import('node:fs');
  const { createDom, userClick } = await import('./settings-dom.mjs');
  const { event } = await import('./browser-api-fixture.mjs');
  const { mountUpdates } = await import('../../features/ai/extension/settings.js');
  const dom = createDom(readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8'));
  Object.assign(globalThis, dom.globals);
  globalThis.window = globalThis;
  const sent = [], port = { onMessage: event(), onDisconnect: event(), postMessage: message => sent.push(message), disconnect() {} };
  const mounted = mountUpdates({ runtime: { connect: () => port } });
  try {
    assert.equal(sent[0].type, 'update-check');
    port.onMessage.emit({ id: sent[0].id, ok: true, value: { available: true, version: 'v1.2.0' } });
    const button = dom.document.getElementById('update-install');
    assert.equal(button.hidden, false); assert.equal(sent.length, 1);
    userClick(button); assert.equal(sent[1].type, 'update-install');
    port.onMessage.emit({ id: sent[1].id, ok: false, error: 'Checksum mismatch' });
    assert.match(dom.document.getElementById('update-status').textContent, /Checksum mismatch/);
  } finally { mounted.dispose(); }
});

async function updateSettingsFixture() {
  const { readFileSync } = await import('node:fs');
  const { createDom, userClick } = await import('./settings-dom.mjs');
  const { event } = await import('./browser-api-fixture.mjs');
  const { mountUpdates } = await import('../../features/ai/extension/settings.js');
  const dom = createDom(readFileSync(new URL('../../features/ai/extension/preferences.html', import.meta.url), 'utf8'));
  Object.assign(globalThis, dom.globals); globalThis.window = globalThis;
  const ports = [];
  const api = { runtime: { connect() {
    const port = { sent: [], closed: false, onMessage: event(), onDisconnect: event(),
      postMessage(message) { if (this.closed) throw new Error('Disconnected'); this.sent.push(message); },
      disconnect() { this.closed = true; this.onDisconnect.emit(); },
    };
    ports.push(port); return port;
  } } };
  const mounted = mountUpdates(api);
  return { ports, mounted, userClick, get: id => dom.document.getElementById(id) };
}

test('idle update settings preserve status and reconnect on the next explicit check', async () => {
  const { ports, mounted, userClick, get } = await updateSettingsFixture();
  try {
    const first = ports[0];
    first.onMessage.emit({ id: first.sent[0].id, ok: true, value: { available: false, notice: 'Breezer is up to date.' } });
    first.disconnect();
    assert.equal(get('update-status').textContent, 'Breezer is up to date.');
    assert.equal(get('update-check').disabled, false);
    assert.equal(ports.length, 1, 'idle disconnect does not eagerly reconnect');
    userClick(get('update-check'));
    assert.equal(ports.length, 2);
    assert.equal(ports[1].sent[0].type, 'update-check');
    first.onDisconnect.emit();
    first.onMessage.emit({ id: ports[1].sent[0].id, ok: false, error: 'Late old reply' });
    assert.equal(get('update-status').textContent, 'Checking GitHub releases…');
    ports[1].onMessage.emit({ id: ports[1].sent[0].id, ok: false, error: 'Network unavailable' });
    assert.equal(get('update-status').textContent, 'Network unavailable');
    assert.equal(get('update-check').disabled, false);
  } finally { mounted.dispose(); }
});

test('a lost updater connection invalidates the install action and never replays installation', async () => {
  const { ports, mounted, userClick, get } = await updateSettingsFixture();
  try {
    const first = ports[0];
    first.onMessage.emit({ id: first.sent[0].id, ok: true, value: { available: true, version: '1.2.0' } });
    userClick(get('update-install'));
    assert.equal(first.sent.at(-1).type, 'update-install');
    first.disconnect();
    assert.equal(get('update-install').hidden, true, 'a new host has no checked release');
    assert.equal(get('update-check').disabled, false);
    assert.match(get('update-status').textContent, /Choose Check for updates to retry/);
    assert.equal(ports.length, 1, 'no automatic replay of the install request');
    userClick(get('update-check'));
    assert.equal(ports.length, 2);
    assert.deepEqual(ports[1].sent.map(message => message.type), ['update-check']);
  } finally { mounted.dispose(); }
});

test('an unanswered install restores the visible check action after timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ports, mounted, userClick, get } = await updateSettingsFixture();
  try {
    const port = ports[0];
    port.onMessage.emit({ id: port.sent[0].id, ok: true, value: { available: true, version: '1.2.0' } });
    assert.equal(get('update-check').hidden, true);
    userClick(get('update-install'));
    t.mock.timers.tick(65_000);
    assert.match(get('update-status').textContent, /Choose Check for updates/);
    assert.equal(get('update-check').hidden, false, 'the named recovery action is visible');
    assert.equal(get('update-check').disabled, false);
    userClick(get('update-check'));
    assert.equal(port.sent.at(-1).type, 'update-check');
  } finally { mounted.dispose(); }
});

test('handoff reuses the existing runtime and waits for the worker to acknowledge startup', async () => {
  const { startUpdateWorker } = await import('../../features/ai/host/updater.mjs');
  const { readdir, stat } = await import('node:fs/promises');
  const { spawn } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'breezer-handoff-'));
  try {
    const host = join(root, 'host'); await mkdir(host);
    await writeFile(join(host, 'update-worker.mjs'), `import {writeFile} from 'node:fs/promises';\nawait writeFile(process.argv[2]+'/runtime.json',JSON.stringify({runtime:process.execPath}));\nprocess.send({type:'update-worker-ready'});\nprocess.on('disconnect',()=>process.exit(0));`);
    let command;
    const { work } = await startUpdateWorker(join(root, 'Breezer.app'), manifest, {
      host, spawnProcess: (runtime, args, options) => { command = runtime; return spawn(runtime, args, options); },
    });
    assert.equal(command, process.execPath);
    assert.equal(JSON.parse(await readFile(join(work, 'runtime.json'), 'utf8')).runtime, process.execPath);
    assert.equal((await readdir(work)).includes('node'), false, 'no executable copy can acquire a new quarantine flag');
    assert.equal((await stat(join(work, 'request.json'))).mode & 0o777, 0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const behavior of ['exit', 'silent']) test(`worker ${behavior} cannot be reported as a successful handoff`, async () => {
  const { startUpdateWorker } = await import('../../features/ai/host/updater.mjs');
  const { readdir } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'breezer-handoff-failure-'));
  try {
    const host = join(root, 'host'); await mkdir(host);
    await writeFile(join(host, 'update-worker.mjs'), behavior === 'exit' ? 'process.exit(23);' : 'setInterval(()=>{},1000);');
    await assert.rejects(startUpdateWorker(join(root, 'Breezer.app'), manifest, { host, startupTimeoutMs: behavior === 'exit' ? 3000 : 150 }), /helper (?:stopped|did not start)/);
    assert.deepEqual(await readdir(root), ['host'], 'failed handoff staging is removed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the running worker survives replacement and deletion of its original runtime path', async () => {
  const { startUpdateWorker } = await import('../../features/ai/host/updater.mjs');
  const { copyFile, chmod, rename } = await import('node:fs/promises');
  // macOS can reject executable copies under its per-user temporary folder.
  const { fileURLToPath } = await import('node:url');
  const fixtureRoot = fileURLToPath(new URL('../../build/', import.meta.url)); await mkdir(fixtureRoot, { recursive: true });
  const root = await mkdtemp(join(fixtureRoot, 'breezer-runtime-lifetime-'));
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  let worker;
  try {
    const app = join(root, 'runtime-directory'), host = join(root, 'host'), marker = join(root, 'completed');
    await mkdir(app); await mkdir(host);
    const runtime = join(app, 'node'); await copyFile(process.execPath, runtime); await chmod(runtime, 0o700);
    // Use a test-only pipe as a barrier. The worker can prove liveness only
    // after the parent has deleted the old runtime and closed its input.
    await writeFile(join(host, 'update-worker.mjs'), `
      import { writeFile } from 'node:fs/promises';
      process.once('disconnect', async () => {
        let message = '';
        for await (const chunk of process.stdin) message += chunk;
        if (message === 'removed') await writeFile(${JSON.stringify(marker)}, 'alive');
      });
      process.send({ type: 'update-worker-ready' });
    `);
    await startUpdateWorker(app, manifest, {
      host, runtime,
      spawnProcess(command, args, options) {
        worker = spawn(command, args, { ...options, stdio: ['pipe', ...options.stdio.slice(1)] });
        return worker;
      },
    });
    worker.ref();
    await rename(app, app + '.old'); await mkdir(app); await rm(app + '.old', { recursive: true });
    const exited = once(worker, 'exit', { signal: AbortSignal.timeout(3000) });
    worker.stdin.end('removed');
    assert.deepEqual(await exited, [0, null]);
    assert.equal(await readFile(marker, 'utf8'), 'alive');
  } finally {
    if (worker?.exitCode === null) worker.kill();
    await rm(root, { recursive: true, force: true });
  }
});
