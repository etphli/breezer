import test from 'node:test';
import assert from 'node:assert/strict';
import { commonFlags, comparisonPlan, hostedPlan } from '../script/benchmark_browsers.mjs';
import { combine, verifyReuse } from '../script/summarize_browser_shards.mjs';

function options(shard, quick) {
  return { initializedProfiles: true, baselineBreezer: 'previous', trials: quick ? 1 : 6, shard, quick,
    tabs: 10, repetitions: quick ? 2 : 3, memorySamples: quick ? 3 : 5, settleSeconds: quick ? 2 : 5,
    newTabSamples: quick ? 3 : 40 };
}

test('full shards preserve every order, quick shards exercise each app once', () => {
  const orders = quick => [1, 2, 3].flatMap(n => hostedPlan(options(n, quick)).roundOrders);
  assert.deepEqual(orders(false).sort(), comparisonPlan(options(1, false)).roundOrders.sort());
  const continuous = [1, 2, 3].map(n => hostedPlan({ ...options(n, false), continuous: true }));
  assert.deepEqual(continuous.flatMap(plan => plan.roundOrders), orders(false));
  assert.notEqual(continuous[0].protocol, hostedPlan(options(1, false)).protocol);
  assert.deepEqual(orders(true), [['breezer'], ['baselineBreezer'], ['chrome']]);
  assert.throws(() => hostedPlan({ ...options(1, true), trials: 6 }));
  assert.throws(() => hostedPlan({ ...options(1, true), physicalFootprint: true }));
  for (const n of [-1, 0, 1.5, 4]) assert.throws(() => hostedPlan(options(n, true)));
  assert.throws(() => hostedPlan({ ...options(1, false), trials: 12 }));
});

function fixture(quick) {
  return [1, 2, 3].map(shard => {
    const o = options(shard, quick);
    const { protocol, roundOrders } = hostedPlan(o);
    const browsers = Object.fromEntries(roundOrders[0].map(name => [name, { bundleId: name, version: '1', executableSha256: name }]));
    const report = { options: o, protocol: protocol + '-newtab-full-load', status: 'completed', browsers, roundOrders,
      flags: commonFlags, fixtureSha256: 'fixture', environmentBefore: { architecture: 'arm64', os: 'macOS', node: '24', gitCommit: 'test' },
      trials: [], setups: [] };
    for (const [i, order] of roundOrders.entries()) for (const browser of order) {
      const label = `trial-${i + 1}-${browser}-`;
      const launch = { browser, trial: i + 1, startupUsableMs: 8, pid: 1, startupNativeForeground: {
        pid: 1, active: true, hidden: false, terminated: false, frontmostPid: 1,
        windows: [{ layer: 0, onScreen: true, bounds: { Width: 640, Height: 480 } }],
      } };
      const memory = { samples: Array(o.memorySamples).fill({}), rssMiB: { median: 5 } };
      report.setups.push({ ...launch, launchLabel: label + 'setup' });
      report.trials.push({ ...launch, launchLabel: label + 'initialized', profileState: 'initialized',
        actualPageTabCount: 10, memoryOneTab: memory, memoryMultiTab: memory,
        newTabFullLoads: Array(o.newTabSamples).fill({ usableMs: 2, fullyLoadedMs: 3 }),
        newTabs: ['about:blank', 'chrome://newtab/'].flatMap(requestedUrl => Array(o.repetitions).fill({ requestedUrl, usableMs: 1 })),
        navigations: Array(o.repetitions).fill({ usableMs: 1, navigationTiming: { loadEventEnd: 2 } }) },
      { ...launch, launchLabel: label + 'reused', profileState: 'reused' });
    }
    return report;
  });
}

test('combined reports count every open, keep separate hosts and reject incomplete or mixed evidence', () => {
  for (const mode of ['full', 'quick']) {
    const reports = fixture(mode === 'quick');
    const result = combine(reports, mode);
    assert.equal(result.shards.length, 3);
    for (const app of Object.values(result.summary)) {
      assert.equal(app.productNewTabFullLoad.fullyLoadedMs.count, mode === 'quick' ? 3 : 240);
    }
    for (const corrupt of [
      r => r.pop(), r => r[1] = r[0], r => r[1].trials.pop(), r => r[2].setups.pop(),
      r => r[1].status = 'failed', r => r[1].trials[0].newTabFullLoads.pop(),
      r => r[0].trials[0].startupNativeForeground.active = false,
      r => r[2].setups[0].startupNativeForeground.frontmostPid = 99,
      r => r[0].trials[0].newTabs[0].requestedUrl = 'chrome://newtab/',
      r => r[1].browsers.baselineBreezer.executableSha256 = 'breezer', r => r[2].options.memorySamples++,
      r => r[1].environmentBefore.gitCommit = 'other', r => r[1].fixtureSha256 = 'other',
      r => r[0].roundOrders[0][0] = 'chrome', r => r[1].trials[0].memoryMultiTab.samples.pop(),
    ]) {
      const copy = structuredClone(reports);
      corrupt(copy);
      assert.throws(() => combine(copy, mode));
    }
  }
});

test('a timed-out tab on a single Mac stays in the combined tail and its own report', () => {
  const reports = fixture(false);
  const first = reports[1].trials.find(t => t.browser === 'chrome' && t.profileState === 'initialized');
  first.newTabFullLoads[0] = { timedOut: true, fullyLoadedMs: 20000 };
  const result = combine(reports, 'full');
  const tabs = result.summary.chrome.productNewTabFullLoad;
  assert.equal(tabs.fullyLoadedMs.count, 240);
  assert.equal(tabs.fullyLoadedMs.max, 20000);
  assert.equal(tabs.timedOut, 1);
  assert.deepEqual(result.shards.map(s => s.summary.chrome.productNewTabFullLoad.timedOut), [0, 1, 0]);
});

test('repeat runs require the same release images, versions and source commit on all Macs', () => {
  const env = { CANDIDATE: 'v1.4.0', BASELINE: 'v1.3.7', NATIVE_SHA: 'a'.repeat(40) };
  const images = [1, 2, 3].map(() => ({ candidate: '1'.repeat(64), baseline: '2'.repeat(64) }));
  const releases = {};
  for (const [tag, digest] of [[env.CANDIDATE, images[0].candidate], [env.BASELINE, images[0].baseline]]) {
    releases[tag] = { tag_name: tag, assets: [{ name: 'Breezer-' + tag + '-arm64.dmg', digest: 'sha256:' + digest }] };
  }
  const reports = fixture(false);
  for (const report of reports) {
    report.environmentBefore.gitCommit = env.NATIVE_SHA;
    report.browsers.breezer.version = '1.4.0';
    report.browsers.baselineBreezer.version = '1.3.7';
  }
  verifyReuse(reports, images, releases, env);
  for (const corrupt of [
    r => r.images.pop(),
    r => r.images[2].baseline = '0'.repeat(64),
    r => r.releases[env.CANDIDATE].assets[0].digest = null,
    r => r.releases[env.BASELINE].assets[0].name = 'wrong.dmg',
    r => r.reports[0].browsers.breezer.version = '1.3.7',
    r => r.reports[1].environmentBefore.gitCommit = 'b'.repeat(40),
  ]) {
    const copy = structuredClone({ reports, images, releases });
    corrupt(copy);
    assert.throws(() => verifyReuse(copy.reports, copy.images, copy.releases, env));
  }
});

test('reports with different pacing cannot be pooled', () => {
  const reports = fixture(false);
  reports[1].options.continuous = true;
  reports[1].protocol = hostedPlan(reports[1].options).protocol + '-newtab-full-load';
  assert.throws(() => combine(reports, 'full'));
});
