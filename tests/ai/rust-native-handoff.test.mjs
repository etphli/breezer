import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { NativeDecoder, encodeMessage } from '../../features/ai/host/protocol.mjs';

const origin = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/';
const binary = process.env.BREEZER_RUST_HOST_TEST_BINARY;
const hostSource = fileURLToPath(new URL('../../features/ai/host/', import.meta.url));
const build = fileURLToPath(new URL('../../build/', import.meta.url));
const localRequest = { id: 'local', type: 'organato-configure', settings: { enabled: 'invalid-fixture' } };
const statusRequest = { id: 'status', type: 'update-status' };
const nextRequest = { id: 'next', type: 'update-status' };
const statusReply = id => ({
  id, type: 'update-result',
  ...(process.platform === 'darwin' && process.arch === 'arm64'
    ? { ok: true, value: {} }
    : { ok: false, error: 'In-app updates currently support Apple Silicon Macs.' }),
});

async function stageHost(t) {
  await mkdir(build, { recursive: true });
  const directory = await mkdtemp(join(build, 'native-handoff-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const host = join(directory, 'host');
  const runtime = join(directory, 'runtime');
  await cp(hostSource, host, { recursive: true });
  await mkdir(runtime);
  const executable = join(host, 'launch.sh');
  await copyFile(resolve(binary), executable);
  await chmod(executable, 0o755);
  return { executable, node: join(runtime, 'node') };
}

async function runHost(t, requests, check) {
  const { executable, node } = await stageHost(t);
  await symlink(process.execPath, node);
  const child = spawn(executable, [origin], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  const decoder = new NativeDecoder();
  const replies = [];
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });

  try {
    const received = new Promise((resolveReplies, reject) => {
      child.stdout.on('data', chunk => {
        try {
          replies.push(...decoder.push(chunk));
          if (replies.length >= requests.length) resolveReplies(replies);
        } catch (error) { reject(error); }
      });
      child.once('exit', () => reject(new Error('Native host exited before replying. ' + stderr)));
      child.once('error', reject);
      child.stdin.once('error', reject);
    });
    child.stdin.write(Buffer.concat(requests.map(encodeMessage)));
    const replyDeadline = delay(5_000, undefined, { ref: false }).then(() => {
      throw new Error('Native host reply timed out. ' + stderr);
    });
    await check(child.pid, await Promise.race([received, replyDeadline]));
    child.stdin.end();
    assert.deepEqual(await exited, [0, null], stderr);
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
  }
}

test('a small Node fallback takes over the same process and preserves queued frames',
  { skip: !binary, timeout: 10_000 }, async t => {
    await runHost(t, [localRequest, statusRequest, nextRequest], (pid, replies) => {
      assert.deepEqual(replies[0], {
        id: 'local', type: 'organato-result', ok: false, error: 'Invalid Organato setting.',
      });
      assert.deepEqual(replies.slice(1).sort((a, b) => a.id.localeCompare(b.id)),
        [statusReply('next'), statusReply('status')]);
      const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
      assert.match(command, /\/host\/main\.mjs/, 'Node should own the original native messaging process');
    });
  });

test('a large first fallback frame and its queued successor both reach Node',
  { skip: !binary, timeout: 10_000 }, async t => {
    await runHost(t, [{ ...statusRequest, padding: 'x'.repeat(32 * 1024) }, nextRequest], (_pid, replies) => {
      assert.deepEqual(replies.sort((a, b) => a.id.localeCompare(b.id)),
        [statusReply('next'), statusReply('status')]);
    });
  });

test('native launcher forwards standalone provider discovery to the bundled runtime',
  { skip: !binary, timeout: 10_000 }, async t => {
    const { executable, node } = await stageHost(t);
    await writeFile(node, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const args = execFileSync(executable, ['--discover'], { encoding: 'utf8' }).trim().split('\n');
    assert.equal(args.length, 2);
    assert.match(args[0], /\/host\/main\.mjs$/);
    assert.equal(args[1], '--discover');
  });
