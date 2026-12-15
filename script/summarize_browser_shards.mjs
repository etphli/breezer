#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateTrials, commonFlags, hostedPlan, nativeForegroundReady, smokeBrowsers } from './benchmark_browsers.mjs';

const names = smokeBrowsers;

export function combine(reports, mode) {
  assert.ok(['quick', 'full'].includes(mode));
  assert.equal(reports.length, 3);
  const quick = mode === 'quick';
  const first = reports[0];
  const trials = [];
  const participants = {};
  for (const [index, report] of reports.entries()) {
    const { options, browsers, environmentBefore: host } = report;
    assert.equal(report.status, 'completed');
    assert.equal(options.shard, index + 1);
    assert.equal(Boolean(options.quick), quick);
    const plan = hostedPlan(options);
    assert.equal(report.protocol, first.protocol);
    assert.equal(report.protocol, plan.protocol + '-newtab-full-load');
    assert.deepEqual(report.roundOrders, plan.roundOrders);
    assert.deepEqual(report.flags, commonFlags);
    assert.ok(report.fixtureSha256 && report.fixtureSha256 === first.fixtureSha256);
    for (const key of ['architecture', 'os', 'node', 'gitCommit']) {
      assert.equal(typeof host[key], 'string');
      assert.equal(host[key], first.environmentBefore[key], 'Different runner ' + key);
    }
    assert.deepEqual(Object.keys(browsers).sort(), [...plan.roundOrders[0]].sort());
    for (const name of plan.roundOrders[0]) {
      participants[name] ??= browsers[name];
      for (const key of ['bundleId', 'version', 'executableSha256']) {
        assert.ok(browsers[name][key] && browsers[name][key] === participants[name][key],
          'Different browser ' + name + ' ' + key);
      }
    }
    const samples = quick ? 3 : 40;
    assert.equal(options.newTabSamples, samples);
    assert.equal(options.tabs, 10);
    assert.equal(options.repetitions, quick ? 2 : 3);
    assert.equal(options.memorySamples, quick ? 3 : 5);
    assert.equal(options.settleSeconds, quick ? 2 : 5);
    const expected = plan.roundOrders.flatMap((order, i) => order.map(name => 'trial-' + (i + 1) + '-' + name));
    assert.deepEqual(report.setups.map(s => s.launchLabel), expected.map(label => label + '-setup'));
    for (const setup of report.setups) assert.ok(nativeForegroundReady(setup.startupNativeForeground, setup.pid));
    assert.deepEqual(report.trials.map(t => t.launchLabel), expected.flatMap(label => [label + '-initialized', label + '-reused']));
    for (const trial of report.trials) {
      assert.equal(trial.launchLabel, 'trial-' + trial.trial + '-' + trial.browser + '-' + trial.profileState);
      assert.ok(nativeForegroundReady(trial.startupNativeForeground, trial.pid));
      if (trial.profileState === 'initialized') {
        assert.equal(trial.newTabFullLoads.length, samples);
        assert.equal(trial.actualPageTabCount, options.tabs);
        assert.equal(trial.memoryOneTab.samples.length, options.memorySamples);
        assert.equal(trial.memoryMultiTab.samples.length, options.memorySamples);
        assert.deepEqual(trial.newTabs.map(tab => tab.requestedUrl),
          ['about:blank', 'chrome://newtab/'].flatMap(url => Array(options.repetitions).fill(url)));
        assert.equal(trial.navigations.length, options.repetitions);
      }
      trials.push(trial);
    }
  }
  assert.equal(new Set(names.map(n => participants[n].executableSha256)).size, names.length, 'Duplicate browsers');
  return {
    protocol: first.protocol, mode, fixtureSha256: first.fixtureSha256,
    browsers: participants, summary: aggregateTrials(trials, names),
    shards: reports.map(r => ({ shard: r.options.shard, environment: r.environmentBefore,
      roundOrders: r.roundOrders, summary: aggregateTrials(r.trials, Object.keys(r.browsers)) })),
  };
}

// Repeat runs rerun all branch benchmarks. The native numbers refer to the
// original run, including its exact Chrome build and runner environments.
export function verifyReuse(reports, images, releases, { CANDIDATE, BASELINE, NATIVE_SHA }) {
  assert.match(NATIVE_SHA, /^[a-f0-9]{40}$/);
  assert.equal(images.length, 3);
  for (const [key, app, tag] of [['candidate', 'breezer', CANDIDATE], ['baseline', 'baselineBreezer', BASELINE]]) {
    assert.match(tag, /^v\d+\.\d+\.\d+$/);
    const release = releases[tag];
    assert.equal(release.tag_name, tag);
    const digest = release.assets.find(asset => asset.name === 'Breezer-' + tag + '-arm64.dmg')?.digest;
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    for (const [index, report] of reports.entries()) {
      assert.equal(report.environmentBefore.gitCommit, NATIVE_SHA);
      assert.equal(report.browsers[app].version, tag.slice(1));
      assert.equal('sha256:' + images[index][key], digest, 'Release image changed. Run benchmark-full.');
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, mode] = process.argv.slice(2);
  const reports = await Promise.all([1, 2, 3].map(async n =>
    JSON.parse(await readFile(join(dir, 'mac-' + n, 'results.json'), 'utf8'))));
  const repeat = mode === 'repeat';
  const result = combine(reports, repeat ? 'full' : mode);
  if (repeat) {
    const { CANDIDATE, BASELINE, GITHUB_SERVER_URL, GITHUB_REPOSITORY, ORIGINAL } = process.env;
    const images = await Promise.all([1, 2, 3].map(async n =>
      JSON.parse(await readFile(join(dir, 'mac-' + n, 'images.json'), 'utf8'))));
    const releases = {};
    for (const tag of [CANDIDATE, BASELINE]) {
      assert.match(tag, /^v\d+\.\d+\.\d+$/);
      releases[tag] = JSON.parse(await readFile(join(dir, tag + '.json'), 'utf8'));
    }
    verifyReuse(reports, images, releases, process.env);
    result.reusedFrom = GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + ORIGINAL;
    console.log('**Native measurements reused from [run ' + ORIGINAL + '](' + result.reusedFrom + '). Only source benchmarks ran fresh.**\n');
  }
  await writeFile(join(dir, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(mode === 'quick' ? '## Browser smoke check (too few samples for tail latency)' : '## Full browser comparison');
  console.log((mode === 'quick' ? 'Separate Macs. Do not rank browsers from these single observations.' : 'Each Mac measured all three browsers.') + ' Times in ms, memory in MiB.\n');
  console.log('| Browser | Startup | Reused | Tab load median | Opens | Timeouts | One tab RSS | Ten tabs RSS |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const name of names) {
    const s = result.summary[name], tab = s.productNewTabFullLoad;
    const medians = [s.startupInitializedProfileMs, s.startupReusedProfileMs].map(m => m.median.toFixed(1));
    console.log('|', [name + ' ' + result.browsers[name].version, ...medians, tab.fullyLoadedMs.p50.toFixed(1),
      tab.fullyLoadedMs.count, tab.timedOut, s.oneTabRssMiB.median.toFixed(1), s.multiTabRssMiB.median.toFixed(1)].join(' | '), '|');
  }
}
