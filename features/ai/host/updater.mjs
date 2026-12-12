import { readFile, readdir, mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';

export const REPO = 'etphli/breezer';
const API = `https://api.github.com/repos/${REPO}`;
const HOST = dirname(fileURLToPath(import.meta.url));
const appEnd = HOST.indexOf('/Breezer.app/');
const APP = appEnd < 0 ? null : HOST.slice(0, appEnd + '/Breezer.app'.length);
function validateIdentity(value) {
  if (value?.schema !== 1 || value.platform !== 'darwin-arm64' || !/^[a-f0-9]{40}$/.test(value.commit) || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new Error('This release has invalid update metadata.');
}
export function validateManifest(value, release) {
  validateIdentity(value);
  const asset = release.assets?.find(a => a.name === value.asset);
  const expected = `https://github.com/${REPO}/releases/download/${encodeURIComponent(release.tag_name)}/${encodeURIComponent(value.asset)}`;
  if (!asset || !/^Breezer[^/]*\.dmg$/.test(value.asset) || asset.browser_download_url !== expected || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 4 * 1024 ** 3) throw new Error('This release has no supported Breezer download.');
  if (asset.digest && asset.digest !== `sha256:${value.sha256}`) throw new Error('Release checksums disagree.');
  return { ...value, url: expected, size: asset.size, version: release.tag_name };
}
export async function githubJSON(url, fetcher = fetch) {
  const response = await fetcher(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Breezer-Updater', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(response.status === 403 || response.status === 429 ? 'GitHub is limiting update checks. Try again later.' : `Update check failed (${response.status}).`);
  const text = await response.text();
  if (text.length > 2_000_000) throw new Error('Update response is too large.');
  return JSON.parse(text);
}
export async function checkRelease(current, fetchJSON = githubJSON) {
  if (!/^[a-f0-9]{40}$/.test(current?.commit)) throw new Error('This build has no update identity. Install a current Breezer release first.');
  // GitHub's public latest asset bypasses the anonymous REST quota. Read it
  // again on Install so a stale cache can never select a superseded release.
  const latest = await fetchJSON(`https://github.com/${REPO}/releases/latest/download/breezer-update.json`).catch(() => null);
  if (latest?.schema === 1) {
    validateIdentity(latest);
    if (latest.commit === current.commit) return { available: false, notice: 'Breezer is up to date.' };
    const cached = await fetchJSON('https://breezer-browser.vercel.app/api/update').catch(() => null);
    if (Array.isArray(cached?.commits) && cached.commits[0] === latest.commit
        && cached.commits.includes(current.commit) && !cached.draft && !cached.prerelease
        && /^v\d+\.\d+\.\d+$/.test(cached.tag_name) && latest.asset === `Breezer-${cached.tag_name}-arm64.dmg`) {
      const candidate = validateManifest(latest, cached);
      if (cached.assets.find(asset => asset.name === candidate.asset).digest) return { available: true, candidate };
    }
  }
  const release = await fetchJSON(`${API}/releases/latest`);
  if (release.draft || release.prerelease) throw new Error('No stable update is available.');
  const metadata = release.assets?.find(a => a.name === 'breezer-update.json');
  const metadataURL = `https://github.com/${REPO}/releases/download/${encodeURIComponent(release.tag_name)}/breezer-update.json`;
  if (!metadata || metadata.browser_download_url !== metadataURL) return { available: false, notice: 'The latest release does not support in-app updates yet.' };
  const candidate = validateManifest(await fetchJSON(metadataURL), release);
  if (candidate.commit === current.commit) return { available: false, notice: 'Breezer is up to date.' };
  const comparison = await fetchJSON(`${API}/compare/${current.commit}...${candidate.commit}`);
  if (comparison.status !== 'ahead') return { available: false, notice: 'Your build is current or newer than the latest stable release.' };
  return { available: true, candidate };
}

// Keep only data outside the app. Re-executing its existing runtime avoids
// creating a fresh quarantined Mach-O executable during an update.
export async function startUpdateWorker(app, candidate, {
  runtime = process.execPath, host = HOST, spawnProcess = spawn, startupTimeoutMs = 10000,
} = {}) {
  const work = await mkdtemp(join(dirname(app), '.breezer-update-'));
  let child;
  try {
    await copyFile(join(host, 'update-worker.mjs'), join(work, 'worker.mjs'));
    await writeFile(join(work, 'request.json'), JSON.stringify({ app, candidate }), { mode: 0o600 });
    child = spawnProcess(runtime, [join(work, 'worker.mjs'), work], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timer);
        child.off('error', onError); child.off('exit', onExit); child.off('message', onMessage);
        error ? reject(error) : resolve();
      };
      const onError = error => finish(error);
      const onExit = () => finish(new Error('The update helper stopped before starting. macOS may have blocked it.'));
      const onMessage = value => {
        if (value?.type === 'update-worker-ready') finish();
        // The worker reports its real startup error, such as a lock it cannot read.
        if (value?.type === 'update-worker-blocked') finish(new Error(typeof value.notice === 'string' && value.notice ? value.notice.slice(0, 500) : 'The update helper could not start.'));
      };
      const timer = setTimeout(() => finish(new Error('The update helper did not start. Check for a macOS security prompt.')), startupTimeoutMs);
      child.once('error', onError); child.once('exit', onExit); child.on('message', onMessage);
    });
    if (child.connected) child.disconnect();
    child.unref();
    return { work };
  } catch (error) {
    if (child?.pid) child.kill();
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

// Status files written by update-worker.mjs, which must stay standalone.
const statusName = /^\.Breezer-update-status-([a-f0-9-]+)\.json$/;
const ownerName = /^owner-[a-f0-9-]+\.json$/;
const statusFields = ['phase', 'notice', 'version', 'worker', 'updatedAt'];
// The current lock owner's status; without one (or before it has written), the
// status of the worker that most recently acquired the lock.
export async function readUpdateStatus(parent) {
  const records = [];
  for (const name of await readdir(parent).catch(() => [])) {
    const id = name.match(statusName)?.[1];
    if (!id) continue;
    try {
      const record = JSON.parse(await readFile(join(parent, name), 'utf8'));
      if (record && typeof record === 'object') records.push({ ...record, id });
    } catch {}
  }
  const ownerIds = await readdir(join(parent, '.Breezer-update.lock'))
    .then(entries => entries.filter(entry => ownerName.test(entry)).map(entry => entry.slice('owner-'.length, -'.json'.length)), () => []);
  const latest = (a, b) => (Number(b.acquiredAt) || 0) - (Number(a.acquiredAt) || 0) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  const current = records.find(record => ownerIds.includes(record.id)) ?? records.sort(latest)[0];
  if (current) return Object.fromEntries(statusFields.filter(key => current[key] !== undefined).map(key => [key, current[key]]));
  // Written by workers from earlier releases.
  try { return JSON.parse(await readFile(join(parent, '.Breezer-update-status.json'), 'utf8')); } catch { return {}; }
}

export class UpdateController {
  constructor(send) { this.send = send; this.busy = false; this.candidate = null; }
  async receive(message) {
    const id = message.id;
    if (this.busy) { this.send({ type: 'update-result', id, ok: false, error: 'An update operation is already running.' }); return; }
    this.busy = true;
    try {
      if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('In-app updates currently support Apple Silicon Macs.');
      if (message.type === 'update-status') {
        const value = APP ? await readUpdateStatus(dirname(APP)) : {};
        this.send({ type: 'update-result', id, ok: true, value }); return;
      }
      const current = JSON.parse(await readFile(join(HOST, 'build-identity.json'), 'utf8'));
      if (message.type === 'update-check') {
        const result = await checkRelease(current);
        this.candidate = result.candidate || null;
        this.send({ type: 'update-result', id, ok: true, value: { available: result.available, version: result.candidate?.version, notice: result.notice, current: current.commit.slice(0, 8) } });
      } else if (message.type === 'update-install') {
        if (!this.candidate) throw new Error('Check for updates before installing.');
        const result = await checkRelease(current);
        if (!result.available || JSON.stringify(result.candidate) !== JSON.stringify(this.candidate)) throw new Error('The release changed. Check for updates again.');
        if (!APP) throw new Error('Run the installed Breezer app to update.');
        if (![join(homedir(), 'Applications/Breezer.app'), '/Applications/Breezer.app'].includes(APP)) throw new Error('Move Breezer to Applications before updating.');
        await startUpdateWorker(APP, this.candidate);
        this.candidate = null;
        this.send({ type: 'update-result', id, ok: true, value: { installing: true, notice: 'Downloading update. Breezer will close and reopen when it is ready. Your tabs and profile are preserved.' } });
      }
    } catch (error) { this.send({ type: 'update-result', id, ok: false, error: error.message }); }
    finally { this.busy = false; }
  }
}
