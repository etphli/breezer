#!/usr/bin/env node
// Native, isolated-profile macOS comparison. No browser automation defaults.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(done => setTimeout(done, ms));
export const commonFlags = ['--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--window-size=1280,900', '--use-mock-keychain'];
export function comparisonPlan({ trials, initializedProfiles, baselineBreezer, physicalFootprint }) {
  if (physicalFootprint) assert.ok(initializedProfiles, '--physical-footprint requires --initialized-profiles');
  if (baselineBreezer) {
    assert.ok(initializedProfiles, '--baseline-breezer requires --initialized-profiles');
    assert.equal(trials % 6, 0, 'Three-browser trials must be a multiple of six for balanced order');
  }
  const orders = baselineBreezer ? [
    ['breezer', 'baselineBreezer', 'chrome'],
    ['chrome', 'baselineBreezer', 'breezer'],
    ['baselineBreezer', 'breezer', 'chrome'],
    ['chrome', 'breezer', 'baselineBreezer'],
    ['breezer', 'chrome', 'baselineBreezer'],
    ['baselineBreezer', 'chrome', 'breezer'],
  ] : [['breezer', 'chrome'], ['chrome', 'breezer']];
  return {
    protocol: initializedProfiles
      ? `installed-browser-v${physicalFootprint ? 10 : 9}-initialized-${baselineBreezer ? 'three-way' : 'foreground'}${physicalFootprint ? '-footprint' : ''}`
      : 'installed-browser-v9-fresh-profile-observed-cpu',
    roundOrders: Array.from({ length: trials }, (_, index) => [...orders[index % orders.length]]),
  };
}
// Full comparisons keep all participants together on each Mac. A smoke
// check runs just one application per machine and cannot rank browsers.
export const smokeBrowsers = ['breezer', 'baselineBreezer', 'chrome'];
export function hostedPlan(options) {
  const { shard, baselineBreezer, initializedProfiles, trials, quick } = options;
  assert.ok(Number.isInteger(shard) && shard >= 1 && shard <= 3, 'Expected --shard 1, 2 or 3');
  if (quick) {
    assert.ok(initializedProfiles && trials === 1 && !options.physicalFootprint,
      'Smoke checks use one initialized round and RSS');
    return { protocol: 'installed-browser-v9-hosted-smoke', roundOrders: [[smokeBrowsers[shard - 1]]] };
  }
  assert.ok(baselineBreezer && initializedProfiles && trials === 6, 'Shards require six initialized three-way trials');
  const plan = comparisonPlan(options);
  const order = plan.roundOrders[[0, 3, 5][shard - 1]];
  return {
    protocol: plan.protocol + (options.continuous ? '-hosted-v2' : '-hosted'),
    roundOrders: [order, [...order].reverse()],
  };
}

export function nativeForegroundReady(snapshot, pid) {
  return snapshot.pid === pid && snapshot.active === true && snapshot.hidden === false
    && snapshot.terminated === false && snapshot.frontmostPid === pid
    && Array.isArray(snapshot.windows) && snapshot.windows.some(window => window.layer === 0
      && window.onScreen === true && window.bounds?.Width >= 320 && window.bounds?.Height >= 200);
}
export function parseProcesses(text) {
  return text.trim().split('\n').filter(Boolean).map(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) throw new Error(`Cannot parse ps row: ${line}`);
    return { pid: Number(match[1]), ppid: Number(match[2]), rssKiB: Number(match[3]), command: match[4] };
  });
}
export function processTree(rows, pid) {
  const owned = new Set([pid]);
  let count;
  do {
    count = owned.size;
    for (const row of rows) if (owned.has(row.ppid)) owned.add(row.pid);
  } while (count !== owned.size);
  return rows.filter(row => owned.has(row.pid));
}
export function processRole(command) {
  return command.match(/(?:^|\s)--type=([^\s]+)/)?.[1] || 'browser';
}
export function parseProcessLoad(text) {
  return text.trim().split('\n').filter(Boolean).map(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/);
    if (!match) throw new Error(`Cannot parse process load row: ${line}`);
    const started = Date.parse(match[6]);
    return { pid: Number(match[1]), ppid: Number(match[2]), rssKiB: Number(match[3]), cpuPercent: Number(match[4]), cpuTime: match[5], startedAt: Number.isFinite(started) ? new Date(started).toISOString() : null, command: match[7], role: processRole(match[7]) };
  });
}
export function cpuTimeCentiseconds(value) {
  const match = typeof value === 'string' && value.match(/^(\d+):([0-5]\d)\.(\d{2})$/);
  if (!match) return null;
  const total = Number(match[1]) * 6000 + Number(match[2]) * 100 + Number(match[3]);
  return Number.isSafeInteger(total) ? total : null;
}
export function observedCpuWindow(samples, rootPid) {
  const coverage = 'Sampled process tree only; processes born and exited between listings are unobserved. No full-browser CPU or efficiency ratio.';
  const counterResolutionSeconds = 0.01;
  const unavailable = reason => ({ status: 'unavailable', reason, coverage, counterResolutionSeconds });
  if (samples.length < 2) return unavailable('At least two samples are required');
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];
    if (!Number.isFinite(sample.monotonicStartedMs) || !Number.isFinite(sample.monotonicEndedMs) || sample.monotonicEndedMs < sample.monotonicStartedMs ||
        (index && sample.monotonicStartedMs <= samples[index - 1].monotonicEndedMs)) return unavailable('Missing or non-increasing monotonic capture timestamps');
    if (!sample.processes?.length || !sample.processes.some(row => row.pid === rootPid) || new Set(sample.processes.map(row => row.pid)).size !== sample.processes.length) return unavailable('Missing browser root, empty tree, or duplicate PID');
  }
  const first = samples[0];
  const captureStartedAt = Date.parse(first.captureStartedAt);
  if (!Number.isFinite(captureStartedAt)) return unavailable('Missing capture wall time for process identity checks');
  let observedCentiseconds = 0;
  let lowerBoundCentiseconds = 0;
  for (const process of first.processes) {
    const started = Date.parse(process.startedAt);
    // lstart has one-second resolution. Reject identities that could have been
    // born during the first listing, including same-second PID reuse.
    if (!Number.isFinite(started) || captureStartedAt - started <= 1000) return unavailable('Missing or too-recent process start time');
    let previous;
    let initial;
    for (const sample of samples) {
      if (sample.processes.length !== first.processes.length) return unavailable('Observed process tree changed during the window');
      const row = sample.processes.find(row => row.pid === process.pid);
      if (!row || row.startedAt !== process.startedAt || row.ppid !== process.ppid || row.executable !== process.executable || row.role !== process.role) return unavailable('Process identity or tree membership changed during the window');
      const current = cpuTimeCentiseconds(row.cpuTime);
      if (current === null || (previous !== undefined && current < previous)) return unavailable('Missing, unsupported, or reset CPU counter');
      initial ??= current;
      previous = current;
    }
    const delta = previous - initial;
    observedCentiseconds += delta;
    // Allow one displayed centisecond of error at each endpoint per process.
    lowerBoundCentiseconds += Math.max(0, delta - 2);
  }
  const elapsedSeconds = (samples.at(-1).monotonicEndedMs - first.monotonicStartedMs) / 1000;
  const counterUncertaintyCpuSeconds = first.processes.length * 2 / 100;
  const observation = { sampledProcessCount: first.processes.length, sampleCount: samples.length, elapsedSeconds, counterResolutionSeconds,
    counterUncertaintyCpuSeconds, counterUncertaintyCpuSecondsPerElapsedSecond: counterUncertaintyCpuSeconds / elapsedSeconds };
  if (observedCentiseconds <= first.processes.length * 2) return { ...unavailable('Observed CPU does not exceed aggregate counter uncertainty'), ...observation };
  const cpuSecondsLowerBound = lowerBoundCentiseconds / 100;
  return { status: 'observed-lower-bound', coverage, ...observation, observedCpuSeconds: observedCentiseconds / 100, cpuSecondsLowerBound,
    cpuSecondsPerElapsedSecondLowerBound: cpuSecondsLowerBound / elapsedSeconds };
}
const footprintCoverage = 'Sequential kernel reads of the bracketed observed process tree. Unobserved short-lived children and simultaneous peaks are not covered. Footprint includes charged compressed/swapped memory; it is not current resident or unique physical RAM.';
export function observedPhysicalFootprint({ rootPid, captureStartedAt, before, after, usageBefore, usageAfter }) {
  const unavailable = reason => ({ status: 'unavailable', reason, coverage: footprintCoverage });
  const wallStart = Date.parse(captureStartedAt);
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0 || !Number.isFinite(wallStart)) return unavailable('Missing root or capture wall time');
  for (const tree of [before, after]) {
    if (!Array.isArray(tree) || !tree.length || !tree.some(row => row.pid === rootPid)
        || new Set(tree.map(row => row.pid)).size !== tree.length
        || processTree(tree, rootPid).length !== tree.length) return unavailable('Missing root, duplicate PID or invalid owned tree');
  }
  if (before.length !== after.length) return unavailable('Observed process tree changed during capture');
  for (const row of before) {
    const next = after.find(item => item.pid === row.pid);
    const started = typeof row.startedAt === 'string' ? Date.parse(row.startedAt) : NaN;
    if (!Number.isSafeInteger(row.pid) || row.pid <= 0 || !Number.isSafeInteger(row.ppid) || typeof row.command !== 'string'
        || !Number.isFinite(started) || wallStart - started <= 1000) return unavailable('Missing or too-recent process identity');
    if (!next || next.ppid !== row.ppid || next.command !== row.command || next.role !== row.role
        || next.startedAt !== row.startedAt) return unavailable('Process identity changed during capture');
  }
  const kernelTime = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) ? BigInt(value) : null;
  let previousEnd;
  for (const usage of [usageBefore, usageAfter]) {
    if (![1, 2].includes(usage?.schema) || !Array.isArray(usage.processes) || usage.processes.length !== before.length
        || new Set(usage.processes.map(row => row.pid)).size !== before.length) return unavailable('Missing or partial native process capture');
    const start = kernelTime(usage.captureStartedNs), end = kernelTime(usage.captureEndedNs);
    if (start === null || end === null || end < start || (previousEnd !== undefined && start < previousEnd)) return unavailable('Invalid native capture bounds');
    previousEnd = end;
    for (const row of usage.processes) {
      if (!before.some(item => item.pid === row.pid) || row.status !== 'ok'
          || kernelTime(row.startAbstime) === null || typeof row.executableUuid !== 'string' || !/^[a-f0-9]{32}$/.test(row.executableUuid)
          || !Number.isSafeInteger(row.physicalFootprintBytes) || row.physicalFootprintBytes < 0) return unavailable('Missing native identity or footprint counter');
    }
  }
  let bytes = 0;
  for (const row of usageBefore.processes) {
    const next = usageAfter.processes.find(item => item.pid === row.pid);
    if (next.startAbstime !== row.startAbstime || next.executableUuid !== row.executableUuid) return unavailable('Native PID identity changed during capture');
    bytes += row.physicalFootprintBytes;
    if (!Number.isSafeInteger(bytes)) return unavailable('Footprint total exceeds numeric precision');
  }
  return { status: 'observed', miB: bytes / 1024 ** 2, processCount: before.length,
    captureStartedNs: usageBefore.captureStartedNs, captureEndedNs: usageBefore.captureEndedNs,
    identityGuardEndedNs: usageAfter.captureEndedNs, coverage: footprintCoverage };
}
// Each process is read at a slightly different time. Rates are bounded using
// each read's monotonic interval; they are not a simultaneous whole-tree window.
export function nativeCpuWindow(samples, rootPid) {
  const coverage = 'Stable observed tree only; short-lived children between listings are unobserved. Per-process windows are sequential, not simultaneous. Bounds cover read timing only, assuming accurate instantaneous kernel counters; accounting error is not bounded.';
  const unavailable = reason => ({ status: 'unavailable', reason, coverage });
  if (samples.length < 2) return unavailable('At least two captures required');
  const uint = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : null;
  let reference, timebase;
  const histories = new Map();
  for (const sample of samples) {
    if (observedPhysicalFootprint({ rootPid, ...sample }).status !== 'observed' || sample.usageBefore.schema !== 2 || sample.usageAfter.schema !== 2) return unavailable('Invalid bracketed tree or native capture');
    const keys = sample.before.map(row => `${row.pid}:${row.ppid}:${row.startedAt}:${row.command}:${row.role}`).sort();
    if (reference && JSON.stringify(keys) !== JSON.stringify(reference)) return unavailable('Observed process tree changed during window');
    reference ??= keys;
    for (const usage of [sample.usageBefore, sample.usageAfter]) {
      if (usage.cpuCounterUnit !== 'mach-absolute-ticks' || usage.clockUnit !== 'nanoseconds' || !Number.isSafeInteger(usage.timebaseNumer) || usage.timebaseNumer <= 0 || !Number.isSafeInteger(usage.timebaseDenom) || usage.timebaseDenom <= 0) return unavailable('Invalid CPU units or timebase');
      const scale = `${usage.timebaseNumer}:${usage.timebaseDenom}`;
      if (timebase && timebase !== scale) return unavailable('CPU timebase changed');
      timebase = scale;
      const captureStart = uint(usage.captureStartedNs), captureEnd = uint(usage.captureEndedNs);
      for (const row of usage.processes) {
        const start = uint(row.readStartedNs), end = uint(row.readEndedNs), user = uint(row.userTicks), system = uint(row.systemTicks);
        if ([start, end, user, system].some(value => value === null) || start < captureStart || end > captureEnd || end < start) return unavailable('Missing counter or invalid read window');
        const history = histories.get(row.pid) ?? [];
        const previous = history.at(-1);
        if (previous && (row.startAbstime !== previous.identity || row.executableUuid !== previous.uuid || start <= previous.end || user < previous.user || system < previous.system)) return unavailable('Identity, counter or window changed');
        history.push({ start, end, user, system, identity: row.startAbstime, uuid: row.executableUuid });
        histories.set(row.pid, history);
      }
    }
  }
  let lower = 0, upper = 0;
  for (const history of histories.values()) {
    const first = history[0], last = history.at(-1);
    const minElapsed = last.start - first.end, maxElapsed = last.end - first.start;
    if (minElapsed <= 0n) return unavailable('Overlapping CPU windows');
    const [numer, denom] = timebase.split(':').map(BigInt);
    const scaledDelta = (last.user - first.user + last.system - first.system) * numer;
    lower += Number(scaledDelta) / Number(maxElapsed * denom);
    upper += Number(scaledDelta) / Number(minElapsed * denom);
  }
  return { status: 'observed-native-window', coverage, sampledProcessCount: histories.size, sampleCount: samples.length,
    cpuSecondsPerElapsedSecondLowerBound: lower, cpuSecondsPerElapsedSecondUpperBound: upper };
}
export function summarizeFootprints(samples) {
  if (!samples.length || samples.some(sample => sample?.status !== 'observed' || !Number.isFinite(sample.miB) || sample.miB < 0)) {
    return { status: 'unavailable', sampleCount: samples.length, reason: 'Every footprint observation is required; missing or invalid captures cannot be pooled.' };
  }
  return { status: 'observed', ...summarize(samples.map(sample => sample.miB)) };
}
export function capturePhysicalFootprint({ rootPid, before, captureStartedAt, captureLoad, probeExecutable }) {
  let usageBefore, after, usageAfter;
  const probe = () => JSON.parse(execFileSync(probeExecutable, before.map(row => String(row.pid)), { encoding: 'utf8', timeout: 2000 }));
  try {
    usageBefore = probe();
    after = captureLoad();
    usageAfter = probe();
    return { ...observedPhysicalFootprint({ rootPid, before, after, captureStartedAt, usageBefore, usageAfter }),
      before, after, usageBefore, usageAfter, captureStartedAt };
  } catch (error) {
    return { status: 'unavailable', reason: `Native footprint capture failed: ${error.message}`, coverage: footprintCoverage,
      before, after, usageBefore, usageAfter, captureStartedAt };
  }
}
const sidebarPrefix = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/workspace.html#/sidebar?w=';
const breezerExtensionId = 'namgcidocfgliiedlkdafcmifpdfiakj';
const breezerExtensionUrl = `chrome-extension://${breezerExtensionId}/`;
export async function initializeBreezerProfile(cdp, targets, state) {
  const welcomeUrl = `${breezerExtensionUrl}workspace.html#/welcome`;
  const notesUrl = `${breezerExtensionUrl}whats-new.html`;
  const welcome = targets.find(target => target.type === 'page' && target.url === welcomeUrl);
  const reader = welcome
    || targets.find(target => target.type === 'page' && target.url === notesUrl)
    || targets.find(target => target.type === 'page' && target.url.startsWith(sidebarPrefix) && /^\d+$/.test(target.url.slice(sidebarPrefix.length)))
    || targets.find(target => target.type === 'service_worker' && target.url === `${breezerExtensionUrl}background.js`);
  if (!reader) return false;
  const session = await cdp.attach(reader.targetId);
  let saved;
  try {
    saved = await cdp.evaluate(session, `(async () => {
      const value = await chrome.storage.local.get(['breezer.releaseNotesSeen', 'breezer.setup.v1']);
      return { extensionId: chrome.runtime.id, seen: value['breezer.releaseNotesSeen'], setup: value['breezer.setup.v1'] };
    })()`);
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId: session });
  }
  assert.equal(saved?.extensionId, breezerExtensionId, 'Setup state must come from the bundled component');
  if (typeof saved.seen !== 'string' || !/^\d+\.\d+\.\d+$/.test(saved.seen)) return false;
  if (welcome && !state.clickedWelcomeTargets.has(welcome.targetId)) {
    const welcomeSession = await cdp.attach(welcome.targetId);
    let clicked;
    try {
      clicked = await cdp.evaluate(welcomeSession, `(() => {
        if (location.href !== ${JSON.stringify(welcomeUrl)} || chrome.runtime.id !== ${JSON.stringify(breezerExtensionId)}) return false;
        // 1.3.7 opens on a one-click "Start browsing" step; earlier releases show Skip setup.
        const button = ['wl-skip', 'wl-start'].map(id => document.getElementById(id))
          .find(candidate => candidate && !candidate.disabled && candidate.getClientRects().length);
        if (!button) return false;
        button.click();
        return true;
      })()`);
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId: welcomeSession });
    }
    if (clicked) {
      state.clickedWelcomeTargets.add(welcome.targetId);
      state.actions.push({ action: 'skip-setup', targetId: welcome.targetId, url: welcomeUrl, via: 'normal Skip setup button' });
    }
    return false;
  }
  if (welcome) return false;
  for (const targetId of state.clickedWelcomeTargets) {
    if (saved.setup?.completed !== true) return false;
    const target = targets.find(item => item.targetId === targetId);
    if (!target) continue;
    if (!['chrome://newtab/', `${breezerExtensionUrl}newtab.html`].includes(target.url)) return false;
    await cdp.send('Target.closeTarget', { targetId });
    state.actions.push({ action: 'close-completed-setup-tab', targetId, url: target.url });
  }
  for (const target of targets.filter(item => item.type === 'page' && item.url === notesUrl)) {
    await cdp.send('Target.closeTarget', { targetId: target.targetId });
    state.actions.push({ action: 'close-first-run-notes', targetId: target.targetId, url: target.url });
  }
  return true;
}
export function accountPageTargets(targets, evidence = {}) {
  const contentPages = [];
  const excludedSidebarHosts = [];
  for (const target of targets.filter(item => item.type === 'page')) {
    const proof = evidence[target.targetId];
    const context = proof?.contexts?.find(item => item.documentUrl === target.url && item.contextType === 'SIDE_PANEL' && item.tabId === -1);
    const isActualTab = proof?.tabs?.some(tab => (tab.url || tab.pendingUrl) === target.url);
    if (target.url.startsWith(sidebarPrefix) && /^\d+$/.test(target.url.slice(sidebarPrefix.length)) && context && proof.tabs && !isActualTab) {
      excludedSidebarHosts.push({ targetId: target.targetId, url: target.url, contextType: context.contextType, tabId: context.tabId });
    } else contentPages.push({ targetId: target.targetId, url: target.url });
  }
  return { contentPages, excludedSidebarHosts, contentPageCount: contentPages.length };
}
async function pageInventory(cdp) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const evidence = {};
  for (const target of targetInfos.filter(item => item.type === 'page' && item.url.startsWith(sidebarPrefix))) {
    const session = await cdp.attach(target.targetId);
    try {
      evidence[target.targetId] = await cdp.evaluate(session, '(async () => ({ contexts: await chrome.runtime.getContexts({}), tabs: await chrome.tabs.query({}) }))()');
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId: session });
    }
  }
  return accountPageTargets(targetInfos, evidence);
}
function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  assert.ok(sorted.length && sorted.every(Number.isFinite), 'Expected finite measurements');
  return { sorted, at: p => {
    const i = (sorted.length - 1) * p;
    return sorted[Math.floor(i)] + (sorted[Math.ceil(i)] - sorted[Math.floor(i)]) * (i % 1);
  } };
}
export function summarize(values) {
  const { sorted, at } = percentiles(values);
  return { count: sorted.length, median: at(0.5), min: sorted[0], max: sorted.at(-1), p25: at(0.25), p75: at(0.75) };
}
// Linear interpolation between closest ranks, as in summarize().
export function summarizeTail(values) {
  const { sorted, at } = percentiles(values);
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1) };
}
const ps = () => parseProcesses(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', timeout: 2000 }));
const processLoad = pid => processTree(parseProcessLoad(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,time=,lstart=,command='], { encoding: 'utf8', timeout: 2000, env: { ...process.env, LC_ALL: 'C' } })), pid);
const command = (file, args = []) => {
  try { return execFileSync(file, args, { encoding: 'utf8', timeout: 20000 }).trim(); }
  catch (error) { return { error: error.message }; }
};
async function until(label, probe, timeout = 30000, interval = 25) {
  const start = performance.now();
  let last;
  while (performance.now() - start < timeout) {
    try { const result = await probe(); if (result) return result; } catch (error) { last = error; }
    await sleep(interval);
  }
  throw new Error(`${label} timed out: ${last?.message || 'condition never became true'}`);
}
// Signals are asynchronous. Never start a hosted sample while a previous
// browser or helper still owns its profile.
export function waitForBrowserExit(remaining, snapshot = ps, timeout = 2000) {
  const owned = new Map(remaining);
  return until('browser exit', () => !snapshot().some(row => owned.get(row.pid) === row.command), timeout);
}
// After a failure or interrupt, keep the original diagnosis and continue
// finalizing the report even if a teardown step also fails.
export async function cleanupAfterFailure(record, cleanup) {
  try { await cleanup(); }
  catch (error) { (record.cleanupErrors ??= []).push(error.stack || String(error)); }
}
// Target.closeTarget can return before the tab is gone; under load a later
// page count could otherwise still include it.
export async function closeTargetAndWait(cdp, targetId) {
  await cdp.send('Target.closeTarget', { targetId });
  await until(`close ${targetId}`, async () => !(await cdp.send('Target.getTargets')).targetInfos.some(target => target.targetId === targetId), 10000);
}
export class CDP {
  constructor(socket) {
    this.socket = socket;
    this.next = 0;
    this.pending = new Map();
    this.listeners = new Set();
    socket.addEventListener('message', event => {
      const result = JSON.parse(String(event.data));
      if (result.id === undefined) { for (const listener of this.listeners) listener(result); return; }
      const pending = this.pending.get(result.id);
      if (!pending) return;
      this.pending.delete(result.id);
      clearTimeout(pending.timer);
      if (result.error) pending.reject(new Error(JSON.stringify(result.error)));
      else pending.resolve(result.result);
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('CDP socket closed')); }
      this.pending.clear();
    });
  }
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    return new CDP(socket);
  }
  send(method, params = {}, sessionId, timeoutMs = 30000) {
    const id = ++this.next;
    return new Promise((resolveResult, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}${method === 'Runtime.evaluate' ? ` expression=${String(params.expression).slice(0, 180)}` : ''}`)); }, timeoutMs);
      this.pending.set(id, { resolve: resolveResult, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  // Protocol events (messages without an id). Returns an unsubscribe function.
  on(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async attach(targetId) { return (await this.send('Target.attachToTarget', { targetId, flatten: true })).sessionId; }
  async evaluate(session, expression, timeoutMs = 30000) {
    const response = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session, timeoutMs);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result?.value;
  }
}

const windowProbeSource = `import CoreGraphics
import Foundation
import AppKit
let pid = Int32(CommandLine.arguments[1])!
if CommandLine.arguments.contains("--snapshot") {
  let windows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let owned = windows.filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }.map { window in
    return ["number": window[kCGWindowNumber as String] ?? NSNull(), "layer": window[kCGWindowLayer as String] ?? NSNull(), "onScreen": window[kCGWindowIsOnscreen as String] ?? false, "bounds": window[kCGWindowBounds as String] ?? NSNull(), "alpha": window[kCGWindowAlpha as String] ?? NSNull()]
  }
  let app = NSRunningApplication(processIdentifier: pid)
  let state: [String: Any] = ["pid": pid, "active": app?.isActive ?? false, "hidden": app?.isHidden ?? false, "terminated": app?.isTerminated ?? true, "frontmostPid": NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1, "windows": owned]
  let data = try! JSONSerialization.data(withJSONObject: state, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
  exit(0)
}
let requireForeground = CommandLine.arguments.contains("--activate")
var activationRequested = false
let deadline = ProcessInfo.processInfo.systemUptime + 35
while ProcessInfo.processInfo.systemUptime < deadline {
  if requireForeground {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
    let app = NSRunningApplication(processIdentifier: pid)
    if !activationRequested {
      activationRequested = app?.activate(options: [.activateAllWindows, .activateIgnoringOtherApps]) ?? false
    }
    if app?.isActive != true || app?.isHidden != false || NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
      continue
    }
  }
  let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  for window in windows {
    guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
      (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
      let bounds = window[kCGWindowBounds as String] as? [String: Any],
      let width = bounds["Width"] as? NSNumber, let height = bounds["Height"] as? NSNumber,
      width.doubleValue >= 320, height.doubleValue >= 200 else { continue }
    print("visible")
    exit(0)
  }
  if !requireForeground { Thread.sleep(forTimeInterval: 0.01) }
}
fputs("Native window readiness failed for owned browser PID\\n", stderr)
exit(1)
`;
function fixtureHtml() {
  return `<!doctype html><meta charset="utf-8"><title>Breezer benchmark fixture</title>
<style>body{margin:32px;font:16px system-ui;background:#fafafa;color:#172126}main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}article{border:1px solid #cdd4d8;background:white;padding:16px;border-radius:8px}svg{width:100%;height:54px}</style>
<h1>Identical local browser benchmark</h1><p>No external requests. 128 deterministic cards.</p><main>${Array.from({ length: 128 }, (_, i) => `<article><h2>Card ${i + 1}</h2><svg viewBox="0 0 100 30"><path d="M0 25L20 ${i % 20}L40 16L70 4L100 11" fill="none" stroke="#327a8e" stroke-width="2"/></svg><p>Rendering, layout and local navigation fixture ${i + 1}.</p></article>`).join('')}</main><script>window.fixtureReady=true</script>`;
}
export async function pageReady(cdp, session, expectedUrl, productNewTab = false) {
  const started = performance.now();
  let stage = 'document';
  let documentReadyMs;
  try {
    await until('usable document', () => cdp.evaluate(session, `Boolean(document.readyState === 'complete' && document.body && document.body.getBoundingClientRect().width > 0 ${expectedUrl ? `&& location.href === ${JSON.stringify(expectedUrl)}` : ''} ${productNewTab ? `&& location.href !== 'about:blank'` : ''})`));
    documentReadyMs = performance.now() - started;
    stage = 'double-animation-frame';
    await cdp.evaluate(session, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    return { documentReadyMs, animationFramesMs: performance.now() - started - documentReadyMs };
  } catch (error) {
    error.readiness = { stage, session, expectedUrl, productNewTab, documentReadyMs, elapsedMs: performance.now() - started };
    throw error;
  }
}
// "Fully loaded" applies the same browser-neutral rules to every product's new
// tab: in the page and each embedded frame, the document has loaded, fonts are
// ready, every image a visitor could see has loaded or failed, and nothing
// visible is still marked aria-busy (Breezer's shortcuts and Organato panel use
// it while waiting). Open shadow roots are searched, because Chrome's new tab is
// built from web components. Separately, no network request may be in flight.
export const fullLoadQuietMs = 500;
export const fullLoadTimeoutMs = 20000;
export const frameLoadExpression = `(() => {
  const roots = [document], pending = [];
  const onScreen = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) {
    if (el.shadowRoot) roots.push(el.shadowRoot);
    if (el.localName === 'img' && !el.complete && (el.loading !== 'lazy' || onScreen(el))) pending.push('image ' + String(el.currentSrc || el.src).slice(0, 120));
    if (el.getAttribute('aria-busy') === 'true' && el.getClientRects().length) pending.push('busy ' + (el.id || el.localName));
  }
  if (document.readyState !== 'complete') pending.push('document ' + document.readyState);
  if (document.fonts && document.fonts.status !== 'loaded') pending.push('fonts');
  return { url: location.href, bodyWidth: document.body ? document.body.getBoundingClientRect().width : 0, readyState: document.readyState, pending };
})()`;
// Records the wall-clock start of every animation frame in the page, so the
// endpoint can be the first frame that renders the settled page. Re-run on each
// poll: it is a no-op once installed and reinstalls after a redirect.
export const frameRecorderExpression = `(() => {
  if (!window.__benchmarkFrames) {
    const frames = window.__benchmarkFrames = [];
    const tick = time => { frames.push(performance.timeOrigin + time); if (frames.length < 5000) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  return true;
})()`;
// The first recorded frame at or after a host time (both are wall-clock epochs).
export function firstFrameAfter(frames, atEpochMs) {
  return (frames || []).find(frame => frame >= atEpochMs);
}
// Tracks requests across the tab and any frames or workers it starts. Frames
// start paused so their first request is seen before they run.
export function networkTracker(cdp, now = () => performance.now()) {
  const sessions = new Map(); // sessionId -> type
  const inflight = new Map();
  const tracker = { sessions, inflight, events: 0, lastActivityAt: undefined, requests: 0, errors: [] };
  const touch = () => { tracker.events++; tracker.lastActivityAt = now(); };
  tracker.watch = async (sessionId, type) => {
    sessions.set(sessionId, type);
    const steps = [cdp.send('Network.enable', {}, sessionId)];
    if (type !== 'worker') steps.push(cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId));
    await Promise.all(steps);
  };
  const adopt = async ({ sessionId, targetInfo, waitingForDebugger }) => {
    try {
      if (['iframe', 'worker'].includes(targetInfo.type)) await tracker.watch(sessionId, targetInfo.type);
    } catch (error) { tracker.errors.push(`${targetInfo.type} ${targetInfo.url}: ${error.message}`); }
    if (waitingForDebugger) await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
  };
  tracker.stop = cdp.on(({ method, params, sessionId }) => {
    if (!sessionId || !sessions.has(sessionId)) return;
    // A frame in another process reports its document request starting in the
    // parent and finishing in its own session, so requests are keyed by id alone.
    const key = params?.requestId;
    if (method === 'Target.attachedToTarget') void adopt(params);
    else if (method === 'Target.detachedFromTarget') {
      sessions.delete(params.sessionId);
      for (const [pendingKey, request] of inflight) if (request.sessionId === params.sessionId) inflight.delete(pendingKey);
      touch();
    } else if (method === 'Network.requestWillBeSent' && params.type !== 'EventSource') {
      if (!inflight.has(key)) tracker.requests++;
      inflight.set(key, { sessionId, url: params.request.url });
      touch();
    } else if ((method === 'Network.loadingFinished' || method === 'Network.loadingFailed') && inflight.delete(key)) touch();
  });
  return tracker;
}
// Opens one new tab and times both the existing "usable" endpoint and full
// load. The page settles when every check first held and the network had gone
// quiet; that is accepted only after everything stays settled for the quiet
// window. Full load is the first animation frame at or after settling, so the
// finished page has been rendered, not only built.
export async function openFullyLoadedTab(cdp, url, { quietMs = fullLoadQuietMs, timeoutMs = fullLoadTimeoutMs, pollMs = 10 } = {}) {
  const tracker = networkTracker(cdp);
  // New pages start paused, so tracking is on before the tab's first request.
  // Turning this off detaches those sessions, so it stays on until the tab closes.
  const attached = new Map();
  const stopAttached = cdp.on(({ method, params, sessionId }) => {
    if (!sessionId && method === 'Target.attachedToTarget' && params.waitingForDebugger) attached.set(params.targetInfo.targetId, params.sessionId);
  });
  // Pages the browser opens by itself during the sample are resumed at once and
  // closed afterwards, so they neither stall nor outlive the sample.
  const pagesBefore = new Set((await cdp.send('Target.getTargets')).targetInfos.filter(info => info.type === 'page').map(info => info.targetId));
  const strays = [];
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] });
  const started = performance.now();
  let targetId;
  try {
    ({ targetId } = await cdp.send('Target.createTarget', { url }));
    while (!attached.has(targetId)) {
      assert.ok(performance.now() - started < 10000, 'New tab was not attached');
      await sleep(1);
    }
    const session = attached.get(targetId);
    for (const [id, other] of attached) if (id !== targetId) void cdp.send('Runtime.runIfWaitingForDebugger', {}, other).catch(() => {});
    await tracker.watch(session, 'page');
    await cdp.send('Runtime.runIfWaitingForDebugger', {}, session);
    await cdp.send('Target.activateTarget', { targetId });
    let usableMs, settledAt, settledEvents, pending = [], lastKey;
    // Each change in what is still pending, so a slow open shows what it waited on.
    const timeline = [];
    for (;;) {
      const frames = [...tracker.sessions].filter(([, type]) => type !== 'worker').map(([id]) => id);
      const states = await Promise.all(frames.map(id => cdp.evaluate(id, frameLoadExpression, 5000)
        .catch(error => (tracker.sessions.has(id) ? { pending: [`frame ${error.message.slice(0, 80)}`] } : { pending: [] }))));
      // After the checks return, so the page is never counted ready before it was.
      const polledAt = performance.now();
      const main = states[frames.indexOf(session)] || { pending: ['page not evaluated'] };
      const opened = main.url && main.url !== 'about:blank';
      if (opened) await cdp.evaluate(session, frameRecorderExpression, 5000).catch(() => {});
      if (usableMs === undefined && opened && main.readyState === 'complete' && main.bodyWidth > 0) usableMs = polledAt - started;
      pending = [...states.flatMap(state => state.pending), ...(opened ? [] : ['page still about:blank']),
        ...[...tracker.inflight.values()].map(request => `request ${request.url.slice(0, 120)}`)];
      const key = pending.map(item => item.replace(/[?#].*$/, '')).sort().join('\n');
      if (key !== lastKey) { timeline.push({ atMs: Math.round(polledAt - started), pending: key ? key.split('\n').slice(0, 12) : [] }); lastKey = key; }
      const now = performance.now();
      if (pending.length || (settledAt !== undefined && tracker.events !== settledEvents)) settledAt = undefined;
      if (!pending.length && settledAt === undefined) { settledAt = Math.max(polledAt, tracker.lastActivityAt ?? 0); settledEvents = tracker.events; }
      if (settledAt !== undefined && now - settledAt >= quietMs) {
        // The page's own clock, to separate document loading from later work.
        const pageTiming = await cdp.evaluate(session, `(() => { const n = performance.getEntriesByType('navigation')[0]; const paint = Object.fromEntries(performance.getEntriesByType('paint').map(entry => [entry.name, Math.round(entry.startTime)]));
          return n && { responseEnd: Math.round(n.responseEnd), domInteractive: Math.round(n.domInteractive), domContentLoaded: Math.round(n.domContentLoadedEventEnd), loadEnd: Math.round(n.loadEventEnd), ...paint,
            resources: performance.getEntriesByType('resource').map(r => [r.name.split('/').pop().replace(/[?#].*/, ''), Math.round(r.startTime), Math.round(r.responseEnd)]) }; })()`, 5000).catch(() => null);
        const frames = await cdp.evaluate(session, 'window.__benchmarkFrames || []', 5000).catch(() => []);
        const frame = firstFrameAfter(frames, performance.timeOrigin + settledAt);
        const sample = { pageTiming, requestedUrl: url, resolvedUrl: main.url, usableMs, settledMs: settledAt - started,
          fullyLoadedMs: (frame === undefined ? performance.timeOrigin + settledAt : frame) - performance.timeOrigin - started, painted: frame !== undefined, timedOut: false,
          requests: tracker.requests, frames: frames.length, attachErrors: tracker.errors, strays, timeline };
        return sample;
      }
      if (now - started > timeoutMs) {
        return { requestedUrl: url, resolvedUrl: main.url, usableMs, fullyLoadedMs: timeoutMs, timedOut: true,
          pending: pending.slice(0, 20), requests: tracker.requests, frames: frames.length, attachErrors: tracker.errors, strays, timeline };
      }
      await sleep(pollMs);
    }
  } finally {
    tracker.stop();
    stopAttached();
    if (targetId) await closeTargetAndWait(cdp, targetId);
    await cdp.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
    for (const info of (await cdp.send('Target.getTargets')).targetInfos) {
      if (info.type === 'page' && info.targetId !== targetId && !pagesBefore.has(info.targetId)) {
        strays.push(info.url);
        await closeTargetAndWait(cdp, info.targetId);
      }
    }
  }
}
const pageStateExpression =`({url:location.href,visibilityState:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus(),readyState:document.readyState,bodyWidth:document.body?.getBoundingClientRect().width,viewport:{width:innerWidth,height:innerHeight},navigationTiming:performance.getEntriesByType('navigation')[0]?.toJSON()})`;
export async function captureFailureState(instance, error) {
  const operation = { ...instance.operation, benchmarkStage: instance.operation.stage, ...error.readiness };
  const state = { at: new Date().toISOString(), error: error.stack || error.message, operation };
  const probes = {
    page: () => instance.cdp.evaluate(operation.session, pageStateExpression, 1500),
    targets: () => instance.cdp.send('Target.getTargets', {}, undefined, 1500),
    window: () => instance.cdp.send('Browser.getWindowForTarget', { targetId: operation.targetId }, undefined, 1500),
    browserProcesses: () => instance.cdp.send('SystemInfo.getProcessInfo', {}, undefined, 1500),
    nativeWindow: () => instance.nativeWindowSnapshot(),
    processes: () => instance.captureLoad(),
  };
  await Promise.all(Object.entries(probes).map(async ([key, probe]) => {
    try { state[key] = await probe(); } catch (failure) { state[key] = { error: failure.message }; }
  }));
  return state;
}
async function metadata(app) {
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }));
  const executable = join(app, 'Contents/MacOS', plist.CFBundleExecutable);
  await access(executable);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  return { app, executable, bundleId: plist.CFBundleIdentifier, version: plist.CFBundleShortVersionString, build: plist.CFBundleVersion, executableSha256: hash.digest('hex') };
}
function environment() {
  return {
    recordedAt: new Date().toISOString(), platform: process.platform, architecture: process.arch, node: process.version,
    os: command('/usr/bin/sw_vers'), cpu: command('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
    logicalCpus: command('/usr/sbin/sysctl', ['-n', 'hw.logicalcpu']), ramBytes: command('/usr/sbin/sysctl', ['-n', 'hw.memsize']),
    loadAverage: command('/usr/sbin/sysctl', ['-n', 'vm.loadavg']), vmStat: command('/usr/bin/vm_stat'),
    power: command('/usr/bin/pmset', ['-g', 'batt']), thermal: command('/usr/bin/pmset', ['-g', 'therm']),
    gitCommit: command('/usr/bin/git', ['-C', root, 'rev-parse', 'HEAD']),
    gitStatus: command('/usr/bin/git', ['-C', root, 'status', '--short']),
  };
}
async function launch(browser, profile, url, output, label, probeExecutable, { initializedProfiles = false, setup = false, shard } = {}) {
  const args = [`--user-data-dir=${profile}`, ...commonFlags, url];
  const started = performance.now();
  const proc = spawn(browser.executable, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let spawnError;
  proc.on('error', error => { spawnError = error; });
  const logs = [];
  proc.stdout.on('data', chunk => logs.push(chunk));
  proc.stderr.on('data', chunk => logs.push(chunk));
  const result = { pid: proc.pid, profile, command: [browser.executable, ...args], launchLabel: label };
  let cdp;
  let windowProbe;
  let windowResult;
  const owned = new Map();
  const captureOwned = () => {
    const tree = processTree(ps(), proc.pid);
    for (const row of tree) owned.set(row.pid, row.command);
    return tree;
  };
  const instance = { result, captureOwned, captureLoad: () => {
    const tree = processLoad(proc.pid);
    for (const row of tree) owned.set(row.pid, row.command);
    return tree;
  },
    nativeWindowSnapshot: () => JSON.parse(execFileSync(probeExecutable, [String(proc.pid), '--snapshot'], { encoding: 'utf8', timeout: 2000 })),
    operation: { stage: 'launch', expectedUrl: url } };
  instance.captureFailure = async error => {
    result.failure = await captureFailureState(instance, error);
    try { await writeFile(join(output, `${label}.failure.json`), `${JSON.stringify(result, null, 2)}\n`); }
    catch (failure) { result.failure.artifactWriteError = failure.message; }
  };
  const cleanup = async () => {
    captureOwned();
    if (cdp) await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(1500)]);
    await sleep(500);
    const current = new Map(ps().map(row => [row.pid, row]));
    const remaining = [];
    for (const [pid, originalCommand] of owned) {
      if (current.get(pid)?.command !== originalCommand) continue;
      remaining.push([pid, originalCommand]);
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    if (!shard || remaining.length) await sleep(500);
    // Recheck only survivors. A process already gone can never be ours again.
    for (const [pid, originalCommand] of remaining) {
      const row = ps().find(item => item.pid === pid);
      if (row?.command !== originalCommand) continue;
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    // Helpers can inherit the browser's log pipes and outlive the root.
    // End our reads after cleanup so they cannot hold a finished job open.
    proc.stdout.destroy();
    proc.stderr.destroy();
    cdp?.socket.close();
    windowProbe?.kill();
    await writeFile(join(output, `${label}.browser.log`), Buffer.concat(logs));
    if (shard && remaining.length) await waitForBrowserExit(remaining);
  };
  try {
    windowProbe = spawn(probeExecutable, [String(proc.pid), ...(initializedProfiles ? ['--activate'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
    windowResult = new Promise((done, reject) => {
      let text = '';
      windowProbe.stdout.on('data', chunk => { text += chunk; if (text.includes('visible')) done(performance.now() - started); });
      windowProbe.on('exit', code => { if (code !== 0) reject(new Error(`Native window probe exited ${code}`)); });
      windowProbe.on('error', reject);
    });
    // Handle failures immediately even before CDP is ready.
    windowResult.catch(() => {});
    const port = await until('DevToolsActivePort', async () => {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error(`Browser exited ${proc.exitCode}`);
      const content = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
      return content[0] && content[1] ? content : false;
    });
    cdp = await CDP.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
    instance.cdp = cdp;
    const target = await until('initial fixture tab', async () => (await cdp.send('Target.getTargets')).targetInfos.find(item => item.type === 'page' && item.url === url));
    const session = await cdp.attach(target.targetId);
    instance.operation = { stage: 'startup', targetId: target.targetId, session, expectedUrl: url };
    await cdp.send('Target.activateTarget', { targetId: target.targetId });
    if (setup) {
      // Exercise the shipped setup UI outside scoring, without changing feature
      // settings or writing synthetic setup/seen values into the profile.
      const setupState = { actions: [], clickedWelcomeTargets: new Set() };
      result.setupActions = setupState.actions;
      await until('initial setup', async () => {
        const { targetInfos } = await cdp.send('Target.getTargets');
        if (browser.bundleId === 'io.github.etphli.breezer') {
          if (!await initializeBreezerProfile(cdp, targetInfos, setupState)) return false;
        }
        const inventory = await pageInventory(cdp);
        return inventory.contentPageCount === 1 && inventory.contentPages[0].url === url;
      });
      await cdp.send('Target.activateTarget', { targetId: target.targetId });
    }
    result.startupReadiness = await pageReady(cdp, session, url);
    result.startupPageReadyMs = performance.now() - started;
    result.startupNativeWindowMs = await windowResult;
    result.startupUsableMs = Math.max(result.startupPageReadyMs, result.startupNativeWindowMs);
    if (initializedProfiles) {
      instance.operation.stage = 'startup-foreground';
      result.startupNativeForeground = instance.nativeWindowSnapshot();
      assert.ok(nativeForegroundReady(result.startupNativeForeground, proc.pid), 'Startup requires the measured browser PID to be active and frontmost with a visible window');
      result.startupUsableMs = performance.now() - started;
    }
    result.version = await cdp.send('Browser.getVersion');
    result.initialNavigationTiming = await cdp.evaluate(session, 'performance.getEntriesByType("navigation")[0]?.toJSON()');
    result.initialPageInventory = await pageInventory(cdp);
    assert.equal(result.initialPageInventory.contentPageCount, 1, 'Startup must have exactly one content tab for a comparable launch');
    captureOwned();
    return Object.assign(instance, { cdp, session, targetId: target.targetId, cleanup });
  } catch (error) {
    await instance.captureFailure(error);
    error.launchResult = result;
    await cleanupAfterFailure(result, cleanup);
    throw error;
  }
}
async function memorySample(instance, seconds, samples, footprintProbeExecutable) {
  await sleep(seconds * 1000);
  const rows = [];
  for (let index = 0; index < samples; index++) {
    const captureStartedAt = new Date().toISOString();
    const monotonicStartedMs = performance.now();
    const tree = instance.captureLoad();
    const monotonicEndedMs = performance.now();
    assert.ok(tree.length, 'Owned browser process tree disappeared');
    rows.push({ at: new Date().toISOString(), captureStartedAt, monotonicStartedMs, monotonicEndedMs, rssMiB: tree.reduce((sum, row) => sum + row.rssKiB, 0) / 1024,
      processes: tree.map(({ pid, ppid, rssKiB, cpuPercent, cpuTime, startedAt, role, command: cmd }) => ({ pid, ppid, rssKiB, cpuPercent, cpuTime, startedAt, role, executable: cmd.split(' --')[0] })) });
    if (footprintProbeExecutable) rows.at(-1).physicalFootprint = capturePhysicalFootprint({ rootPid: instance.result.pid,
      before: tree, captureStartedAt, captureLoad: instance.captureLoad, probeExecutable: footprintProbeExecutable });
    if (index + 1 < samples) await sleep(1000);
  }
  const result = { rssMiB: summarize(rows.map(row => row.rssMiB)), cpu: footprintProbeExecutable ? nativeCpuWindow(rows.map(row => row.physicalFootprint), instance.result.pid) : observedCpuWindow(rows, instance.result.pid), samples: rows };
  if (footprintProbeExecutable) result.physicalFootprint = summarizeFootprints(rows.map(row => row.physicalFootprint));
  return result;
}
async function exercise(instance, fixtureUrl, options) {
  const { cdp, session, targetId, result } = instance;
  // Full-load samples run first so sample 0 is the launch's first new tab.
  if (options.newTabSamples) {
    result.newTabFullLoads = [];
    for (let index = 0; index < options.newTabSamples; index++) {
      instance.operation = { stage: 'new-tab-full-load', requestedUrl: 'chrome://newtab/', index };
      result.newTabFullLoads.push({ index, ...await openFullyLoadedTab(cdp, 'chrome://newtab/') });
      if (!options.shard) await sleep(300);
    }
  }
  result.newTabs = [];
  for (const tabUrl of ['about:blank', 'chrome://newtab/']) {
    for (let repeat = 0; repeat < options.repetitions; repeat++) {
      const started = performance.now();
      instance.operation = { stage: 'new-tab', requestedUrl: tabUrl, repeat };
      const { targetId: id } = await cdp.send('Target.createTarget', { url: tabUrl });
      const tabSession = await cdp.attach(id);
      Object.assign(instance.operation, { targetId: id, session: tabSession });
      await cdp.send('Target.activateTarget', { targetId: id });
      const readiness = await pageReady(cdp, tabSession, tabUrl === 'about:blank' ? tabUrl : undefined, tabUrl !== 'about:blank');
      result.newTabs.push({ targetId: id, requestedUrl: tabUrl, resolvedUrl: await cdp.evaluate(tabSession, 'location.href'), usableMs: performance.now() - started, readiness });
      await cdp.send('Target.closeTarget', { targetId: id });
    }
  }
  await cdp.send('Target.activateTarget', { targetId });
  result.navigations = [];
  for (let repeat = 0; repeat < options.repetitions; repeat++) {
    const url = `${fixtureUrl}?navigation=${repeat}`;
    instance.operation = { stage: 'navigation', targetId, session, expectedUrl: url, repeat };
    const started = performance.now();
    const navigateResult = await cdp.send('Page.navigate', { url }, session);
    const navigateAckMs = performance.now() - started;
    const readiness = await pageReady(cdp, session, url);
    result.navigations.push({ usableMs: performance.now() - started,
      navigateAckMs, navigateResult, readiness,
      navigationTiming: await cdp.evaluate(session, 'performance.getEntriesByType("navigation")[0].toJSON()') });
  }
  instance.operation = { stage: 'one-tab-memory', targetId, session };
  result.memoryOneTab = await memorySample(instance, options.settleSeconds, options.memorySamples, options.footprintProbeExecutable);
  result.multiTabs = [];
  for (let index = 1; index < options.tabs; index++) {
    const url = `${fixtureUrl}?tab=${index}`;
    instance.operation = { stage: 'memory-tab-creation', expectedUrl: url, index };
    const { targetId: id } = await cdp.send('Target.createTarget', { url });
    const tabSession = await cdp.attach(id);
    Object.assign(instance.operation, { targetId: id, session: tabSession });
    await cdp.send('Target.activateTarget', { targetId: id });
    await pageReady(cdp, tabSession, url);
    result.multiTabs.push(id);
  }
  await cdp.send('Target.activateTarget', { targetId });
  instance.operation = { stage: 'multi-tab-memory', targetId, session };
  result.multiTabPageInventory = await pageInventory(cdp);
  result.actualPageTabCount = result.multiTabPageInventory.contentPageCount;
  assert.equal(result.actualPageTabCount, options.tabs, 'Unexpected tabs would bias memory comparison');
  result.memoryMultiTab = await memorySample(instance, options.settleSeconds, options.memorySamples, options.footprintProbeExecutable);
  // Both products quit with the same single fixture tab, so relaunches do not
  // compare a restored multi-tab session against a single-tab session.
  for (const id of result.multiTabs) await closeTargetAndWait(cdp, id);
  instance.operation = { stage: 'pre-relaunch', targetId, session, expectedUrl: fixtureUrl };
  await cdp.send('Target.activateTarget', { targetId });
  await cdp.send('Page.navigate', { url: fixtureUrl }, session);
  await pageReady(cdp, session, fixtureUrl);
  result.preRelaunchPageInventory = await pageInventory(cdp);
  assert.equal(result.preRelaunchPageInventory.contentPageCount, 1);
}
export function aggregateTrials(trials, names = ['breezer', 'chrome']) {
  const result = {};
  for (const name of names) {
    const samples = trials.filter(trial => trial.browser === name);
    const first = samples.filter(trial => trial.profileState !== 'reused');
    const warm = samples.filter(trial => trial.profileState === 'reused');
    result[name] = {
      [first[0]?.profileState === 'initialized' ? 'startupInitializedProfileMs' : 'startupFreshProfileMs']: summarize(first.map(item => item.startupUsableMs)),
      startupReusedProfileMs: summarize(warm.map(item => item.startupUsableMs)),
      blankTabMs: summarize(first.flatMap(item => item.newTabs.filter(tab => tab.requestedUrl === 'about:blank').map(tab => tab.usableMs))),
      productNewTabMs: summarize(first.flatMap(item => item.newTabs.filter(tab => tab.requestedUrl === 'chrome://newtab/').map(tab => tab.usableMs))),
      localNavigationUsableMs: summarize(first.flatMap(item => item.navigations.map(nav => nav.usableMs))),
      localNavigationLoadEventEndMs: summarize(first.flatMap(item => item.navigations.map(nav => nav.navigationTiming.loadEventEnd))),
      oneTabRssMiB: summarize(first.map(item => item.memoryOneTab.rssMiB.median)),
      multiTabRssMiB: summarize(first.map(item => item.memoryMultiTab.rssMiB.median)),
    };
    const loads = first.flatMap(item => item.newTabFullLoads || []);
    if (loads.length) {
      // Timed-out opens count at the timeout, so the tail is never flattered.
      const usable = loads.filter(load => load.usableMs !== undefined);
      result[name].productNewTabFullLoad = {
        fullyLoadedMs: summarizeTail(loads.map(load => load.fullyLoadedMs)),
        usableMs: usable.length ? summarizeTail(usable.map(load => load.usableMs)) : null,
        firstOpenPerLaunchFullyLoadedMs: summarizeTail(first.filter(item => item.newTabFullLoads?.length).map(item => item.newTabFullLoads[0].fullyLoadedMs)),
        timedOut: loads.filter(load => load.timedOut).length,
        // Settled pages with no later frame fall back to the settle time; count them.
        unpainted: loads.filter(load => load.painted === false).length,
        strayTabs: loads.reduce((count, load) => count + (load.strays?.length || 0), 0),
        timeoutMs: fullLoadTimeoutMs,
        quietMs: fullLoadQuietMs,
      };
    }
    for (const [metric, stage] of [['oneTabPhysicalFootprintMiB', 'memoryOneTab'], ['multiTabPhysicalFootprintMiB', 'memoryMultiTab']]) {
      if (first.some(item => item[stage]?.physicalFootprint)) result[name][metric] = summarizeFootprints(first.map(item => ({
        status: item[stage]?.physicalFootprint?.status, miB: item[stage]?.physicalFootprint?.median,
      })));
    }
  }
  return result;
}
// Keep all workloads and balanced launch order in the shorter local run.
export function benchmarkDefaults(argv) {
  const full = argv.includes('--full');
  return {
    trials: argv.includes('--quick') ? 1 : full || argv.includes('--baseline-breezer') ? 6 : 2,
    repetitions: full ? 3 : 2, tabs: 10, settleSeconds: full ? 5 : 2,
    memorySamples: full ? 5 : 3, newTabSamples: 0,
  };
}

export async function compileWindowProbe(directory) {
  const probeSource = join(directory, 'native-window-probe.swift');
  const probeExecutable = join(directory, 'native-window-probe');
  await writeFile(probeSource, windowProbeSource);
  execFileSync('/usr/bin/xcrun', ['swiftc', probeSource, '-o', probeExecutable], { stdio: 'pipe', timeout: 120000 });
  return probeExecutable;
}

export async function main(argv = process.argv.slice(2), preparedProbe) {
  const help = `Usage: node script/benchmark_browsers.mjs --prepare|--run --breezer /absolute/Breezer.app --chrome '/Applications/Google Chrome.app' --output NEW_DIRECTORY [--full] [--trials 2 --repetitions 2 --tabs 10 --settle-seconds 2 --memory-samples 3] [--initialized-profiles] [--baseline-breezer /absolute/Previous/Breezer.app] [--physical-footprint] [--new-tab-samples 60]\n--full uses the original 6 trials, 3 repetitions, 5 seconds to settle and 5 memory samples. Explicit values override defaults. Three-way runs always default to 6 trials.\n--initialized-profiles uses an untimed onboarding pass for each app and verifies each launched PID is active and frontmost at startup readiness. This is credential-isolated protocol v9, not fresh-profile startup.\n--baseline-breezer adds a previous Breezer under protocol v9 three-way. Requires initialized profiles and a multiple of six rounds; every app occupies each order position equally.\n--physical-footprint adds identity-checked macOS footprint and CPU probes under protocol v10. Requires initialized profiles and rerunning every comparison participant.\n--new-tab-samples opens the product new tab that many times per initialized launch, before the other checks, and records when everything on it has loaded (document, fonts, visible images, aria-busy sections, embedded frames and network quiet for 500 ms). The summary adds p50/p95/p99/max. See docs/browser-benchmark.md.\n--shard 1|2|3 runs a paired part of a hosted three-way comparison. Add --quick to smoke-test just one app per Mac (1 candidate, 2 baseline, 3 Chrome).\n--prepare verifies bundles, records environment, and compiles the native probes. It never launches a browser.\n--run performs measurements. Run only after builds and competing work have stopped. See docs/browser-benchmark.md.`;
  if (argv.includes('--help') || !argv.length) { console.log(help); return; }
  const options = benchmarkDefaults(argv);
  const valueKeys = { '--shard': 'shard', '--breezer': 'breezer', '--baseline-breezer': 'baselineBreezer', '--chrome': 'chrome', '--output': 'output', '--trials': 'trials', '--repetitions': 'repetitions', '--tabs': 'tabs', '--settle-seconds': 'settleSeconds', '--memory-samples': 'memorySamples', '--new-tab-samples': 'newTabSamples' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--full') continue;
    if (arg === '--quick') { options.quick = true; continue; }
    if (arg === '--initialized-profiles') options.initializedProfiles = true;
    else if (arg === '--physical-footprint') options.physicalFootprint = true;
    else if (arg === '--run' || arg === '--prepare') { assert.ok(!options.mode, 'Choose exactly one mode'); options.mode = arg.slice(2); }
    else {
      assert.ok(valueKeys[arg] && argv[index + 1], `Unknown or incomplete argument ${arg}`);
      const key = valueKeys[arg];
      options[key] = key === 'shard' || typeof options[key] === 'number' ? Number(argv[++index]) : argv[++index];
    }
  }
  assert.equal(process.platform, 'darwin', 'This benchmark requires macOS native windows');
  assert.ok(options.mode && options.output && (options.quick || (options.breezer && options.chrome)), help);
  for (const key of ['trials', 'repetitions', 'tabs', 'settleSeconds', 'memorySamples']) assert.ok(Number.isSafeInteger(options[key]) && options[key] >= 1, `Invalid ${key}`);
  assert.ok(Number.isSafeInteger(options.newTabSamples) && options.newTabSamples >= 0, 'Invalid newTabSamples');
  assert.ok(options.tabs >= 2);
  assert.ok(!options.quick || (options.shard && !argv.includes('--full')), '--quick requires --shard and excludes --full');
  // Hosted v2 starts the next operation after verified teardown. Local
  // runs keep their original pacing. Never shorten a scored quiet window.
  if (options.shard && !options.quick) options.continuous = true;
  const plan = options.shard === undefined ? comparisonPlan(options) : hostedPlan(options);
  options.output = resolve(options.output);
  const browsers = {};
  for (const name of plan.roundOrders[0]) {
    assert.ok(options[name], 'Missing bundle for ' + name);
    browsers[name] = await metadata(resolve(options[name]));
    if (options.baselineBreezer || options.quick) {
      assert.equal(browsers[name].bundleId, name === 'chrome' ? 'com.google.Chrome' : 'io.github.etphli.breezer');
    }
  }
  assert.equal(new Set(Object.values(browsers).map(browser => browser.executableSha256)).size,
    Object.keys(browsers).length, 'Distinct browser executables required');
  await mkdir(options.output, { recursive: false });
  const probeExecutable = preparedProbe ?? await compileWindowProbe(options.output);
  const report = { protocol: options.newTabSamples ? `${plan.protocol}-newtab-full-load` : plan.protocol, status: options.mode === 'prepare' ? 'prepared' : 'running', options, browsers, roundOrders: plan.roundOrders, flags: commonFlags, environmentBefore: environment(), setups: [], trials: [] };
  if (options.physicalFootprint) {
    const source = await readFile(join(root, 'script/macos_process_usage.c'));
    const sourcePath = join(options.output, 'macos-process-usage.c');
    options.footprintProbeExecutable = join(options.output, 'macos-process-usage');
    await writeFile(sourcePath, source);
    execFileSync('/usr/bin/xcrun', ['clang', '-O2', '-Wall', '-Wextra', '-Werror', sourcePath, '-o', options.footprintProbeExecutable], { stdio: 'pipe', timeout: 20000 });
    report.physicalFootprintProbe = { schema: 2, cpuCounterUnit: 'mach-absolute-ticks', clockUnit: 'nanoseconds', sourcePath, executable: options.footprintProbeExecutable,
      sourceSha256: createHash('sha256').update(source).digest('hex'),
      executableSha256: createHash('sha256').update(await readFile(options.footprintProbeExecutable)).digest('hex') };
  }
  const save = () => writeFile(join(options.output, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
  await save();
  if (options.mode === 'prepare') { console.log(`Prepared without launching browsers: ${options.output}`); return; }
  const html = fixtureHtml();
  report.fixtureSha256 = createHash('sha256').update(html).digest('hex');
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(html) });
    response.end(html);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const fixtureUrl = `http://127.0.0.1:${server.address().port}/fixture`;
  report.fixtureUrl = fixtureUrl;
  let active;
  let profile;
  const closeActive = async () => {
    try { await active.cleanup(); }
    finally { active = undefined; }
  };
  const cleanUpRemaining = async () => {
    if (active) await cleanupAfterFailure(report, closeActive);
    if (profile) await cleanupAfterFailure(report, () => rm(profile, { recursive: true, force: true }));
  };
  const interrupt = async (signal, code) => {
    report.status = 'interrupted';
    report.error = signal;
    await cleanUpRemaining();
    await save();
    process.exit(code);
  };
  const onSigint = () => { void interrupt('SIGINT', 130); };
  const onSigterm = () => { void interrupt('SIGTERM', 143); };
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  try {
    // Do not count window-probe compilation or binary hashing in a browser timing.
    await sleep(options.shard ? 1000 : 10000);
    for (let trial = 0; trial < plan.roundOrders.length; trial++) {
      const order = plan.roundOrders[trial];
      for (const name of order) {
        profile = await mkdtemp(join(tmpdir(), `breezer-benchmark-${name}-`));
        if (options.initializedProfiles) {
          active = await launch(browsers[name], profile, fixtureUrl, options.output, `trial-${trial + 1}-${name}-setup`, probeExecutable, { initializedProfiles: true, setup: true, shard: options.shard });
          report.setups.push(active.result);
          await closeActive();
          if (!options.shard) await sleep(2000);
        }
        for (const state of options.initializedProfiles ? ['initialized', 'reused'] : ['fresh', 'reused']) {
          await rm(join(profile, 'DevToolsActivePort'), { force: true });
          const label = `trial-${trial + 1}-${name}-${state}`;
          console.log(`Measuring ${label}`);
          active = await launch(browsers[name], profile, fixtureUrl, options.output, label, probeExecutable, options);
          active.result.browser = name;
          active.result.trial = trial + 1;
          active.result.profileState = state;
          active.result.environmentAtLaunch = environment();
          report.trials.push(active.result);
          if (state !== 'reused') await exercise(active, fixtureUrl, options);
          await save();
          await closeActive();
          if (!options.shard) await sleep(2000);
        }
        await rm(profile, { recursive: true, force: true });
        profile = undefined;
      }
    }
    report.summary = aggregateTrials(report.trials, Object.keys(browsers));
    report.status = 'completed';
    report.environmentAfter = environment();
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
    if (active) await active.captureFailure(error);
    if (error.launchResult) report.failedLaunch = error.launchResult;
    process.exitCode = 1;
    console.error(error.stack);
  } finally {
    await cleanUpRemaining();
    await new Promise(done => server.close(done));
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    await save();
  }
  console.log(JSON.stringify({ status: report.status, summary: report.summary, output: options.output }, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
