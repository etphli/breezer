import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { withWindowsCacheLock } from './organato-windows.mjs';

// Use an OS advisory lock for the write/invalidate transaction across helpers.
// The lock holder releases it when the parent closes its pipe or exits.
export async function withIntegrationLock(directory, filename, timeout, action) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, filename);
  if (process.platform === 'win32') return withWindowsCacheLock(path, action);
  await (await open(path, 'a', 0o600)).close();
  const mac = process.platform === 'darwin';
  const child = spawn(mac ? '/usr/bin/lockf' : '/usr/bin/flock', [
    ...(mac ? ['-k', '-t', String(timeout)] : ['-w', String(timeout)]), path,
    '/bin/sh', '-c', 'printf 1; read -r reply || :',
  ], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  child.stdin.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', () => reject(new Error('Integration lock unavailable.')));
      child.stdout.once('data', data => data.toString() === '1' ? resolve() : reject(new Error('Invalid integration lock response.')));
    });
    return await action();
  } finally {
    child.stdin.end();
    await closed;
  }
}
