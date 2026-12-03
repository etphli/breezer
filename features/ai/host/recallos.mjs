import { execFile } from 'node:child_process';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { userInfo } from 'node:os';

import { join } from 'node:path';
import { withIntegrationLock } from './integration-lock.mjs';

const domainPattern = /^[a-z0-9_-]{1,64}$/;
const tokenPattern = /^rcl_[a-f0-9]{64}$/;
const item = ['-s', 'io.github.etphli.breezer.recallos', '-a', 'breezer'];
const textLimit = 6_000;
const approvalLifetime = 10 * 60_000;

function originOf(value) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:';
  if ((!loopback && url.protocol !== 'https:') || url.pathname !== '/' || url.search
      || url.hash || url.username || url.password) throw new Error('Enter an HTTPS hub origin or an HTTP loopback origin.');
  return url.origin;
}

function connection(origin, domain, token, revision) {
  try {
    if (typeof origin === 'string' && origin.length <= 2048 && typeof domain === 'string'
        && domainPattern.test(domain) && typeof token === 'string' && tokenPattern.test(token)
        && typeof revision === 'string' && /^[a-f0-9-]{36}$/.test(revision)) {
      return { origin: originOf(origin), domain, token, revision };
    }
  } catch { /* Keep URLs and tokens out of errors. */ }
  throw new Error('Use an HTTPS or HTTP loopback hub origin, a domain ID, and a RecallOS client token.');
}

function security(args, input) {
  if (process.platform !== 'darwin') throw new Error('RecallOS setup requires macOS Keychain.');
  return new Promise((resolve, reject) => {
    const options = { env: { ...process.env, HOME: userInfo().homedir }, timeout: 20_000, maxBuffer: 8192 };
    const child = execFile('/usr/bin/security', args, options, (error, stdout) => {
      if (!error) resolve(stdout.trim());
      else if (error.code === 44) resolve(null);
      else reject(new Error('Could not access the RecallOS connection in macOS Keychain.'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function readConnection() {
  const saved = await security(['find-generic-password', ...item, '-w']);
  if (saved === null) return null;
  try {
    const { origin, domain, token, revision } = JSON.parse(Buffer.from(saved, 'base64url').toString());
    return connection(origin, domain, token, revision);
  } catch {
    throw new Error('The RecallOS connection is invalid. Set it up again.');
  }
}

async function readJSON(config, path, signal) {
  let response;
  try {
    response = await fetch(config.origin + path, {
      method: 'GET', headers: { Authorization: 'Bearer ' + config.token },
      redirect: 'error', signal,
    });
  } catch { throw new Error('Could not reach the RecallOS hub. Check the connection.'); }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) throw new Error('RecallOS denied access. Check the client token and domain.');
    throw new Error('RecallOS could not complete the read.');
  }
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (!reader) throw new Error();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) throw new Error();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    void reader?.cancel().catch(() => {});
    throw new Error('The RecallOS reply was incomplete, invalid, or too large.');
  }
}

async function checkScope(config, signal) {
  const client = await readJSON(config, '/v1/access/me', signal);
  if (client?.is_admin !== false || client.write_policy !== 'none'
      || !Array.isArray(client.allowed_domains) || client.allowed_domains.length !== 1
      || client.allowed_domains[0] !== config.domain) {
    throw new Error('Use a non-admin RecallOS client with read access to exactly this domain and write policy None.');
  }
}

function proof(config, { origin, domain, text, truncated, expires }) {
  return createHmac('sha256', config.token)
    .update(JSON.stringify([config.revision, origin, domain, text, truncated, expires])).digest();
}

export async function recallOSPreview() {
  const config = await readConnection();
  if (!config) return null;
  const signal = AbortSignal.timeout(10_000);
  await checkScope(config, signal);
  const response = await readJSON(config, '/v1/profile?domain=' + encodeURIComponent(config.domain), signal);
  if (!Array.isArray(response?.nodes) || response.nodes.some(node =>
    node?.domain_id !== config.domain || node.kind !== 'profile_digest'
    || typeof node.title !== 'string' || typeof node.summary !== 'string')) {
    throw new Error('RecallOS returned an invalid profile for this domain.');
  }
  const digest = response.nodes[0];
  const clean = value => value.replace(/rcl_[a-f0-9]{64}/gi, '[credential removed]')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  const excerpt = digest ? [clean(digest.title), clean(digest.summary)].filter(Boolean).join('\n\n') : '';
  const { origin, domain } = config;
  const text = excerpt.slice(0, textLimit).toWellFormed();
  const preview = { origin, domain, text, truncated: excerpt.length > textLimit, expires: Date.now() + approvalLifetime };
  return { ...preview, proof: proof(config, preview).toString('hex') };
}

export async function reviewedRecallOSProfile(value) {
  const config = await readConnection();
  if (!config || value?.origin !== config.origin || value?.domain !== config.domain
      || typeof value.text !== 'string' || !value.text.trim() || value.text.length > textLimit
      || typeof value.truncated !== 'boolean' || !Number.isSafeInteger(value.expires) || value.expires < Date.now()
      || typeof value.proof !== 'string' || !/^[a-f0-9]{64}$/.test(value.proof)
      || !timingSafeEqual(proof(config, value), Buffer.from(value.proof, 'hex'))) {
    throw new Error('The RecallOS connection changed or the preview expired. Review the profile again.');
  }
  const { origin, domain, text, truncated } = value;
  return { origin, domain, text, truncated };
}

export async function recallOSSettings({ action, origin, domain, token }) {
  if (action === 'status') {
    const config = await readConnection();
    return config ? { origin: config.origin, domain: config.domain } : null;
  }
  if (process.platform !== 'darwin') throw new Error('RecallOS setup requires macOS Keychain.');
  const directory = join(userInfo().homedir, 'Library', 'Application Support', 'io.github.etphli.breezer-integrations');
  return withIntegrationLock(directory, 'recallos-connection.lock', 60, async () => {
    if (action === 'disconnect') {
      await security(['delete-generic-password', ...item]);
      return null;
    }
    if (action !== 'connect') throw new Error('Unknown RecallOS connection action.');
    const config = connection(origin, domain, token, randomUUID());
    await checkScope(config, AbortSignal.timeout(10_000));
    const password = Buffer.from(JSON.stringify(config)).toString('base64url');
    // Pass the credential on stdin so it stays out of the process list.
    await security(['-i'], 'add-generic-password -U ' + item.join(' ') + ' -w ' + password + '\n');
    if ((await readConnection())?.revision !== config.revision) throw new Error('Could not save the RecallOS connection.');
    return { origin: config.origin, domain: config.domain };
  });
}

async function configure([action, origin, domain, ...extra]) {
  if (action === 'disconnect' && origin === undefined) {
    await recallOSSettings({ action });
    console.log('RecallOS is disconnected.');
    return;
  }
  if (action !== 'connect' || !origin || !domain || extra.length || process.stdin.isTTY) {
    throw new Error('Use connect HUB_ORIGIN DOMAIN with the token on stdin, or disconnect.');
  }
  process.stdin.setEncoding('utf8');
  let token = '';
  for await (const chunk of process.stdin) {
    token += chunk;
    if (token.length > 128) throw new Error('Expected one RecallOS client token.');
  }
  await recallOSSettings({ action, origin, domain, token: token.trim() });
  console.log('RecallOS is connected.');
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  try { await configure(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
