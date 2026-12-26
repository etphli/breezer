// Read one or more complete benchmark_desktop.mjs JSONL runs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from './benchmark_browsers.mjs';

export function desktopResults(runs) {
  const apps = new Map();
  const rows = new Map();
  for (const run of runs) {
    const { label, name, version, product, viewport, windowMs, events, pages, speedometer } = run;
    assert.ok(label && name && product && version, 'Expected an identified browser');
    const identity = { name, version, product };
    if (!apps.has(label)) {
      apps.set(label, { identity, viewports: [] });
      rows.set(label, new Map());
    }
    const app = apps.get(label);
    assert.deepEqual(app.identity, identity, 'Browser version changed for ' + label);
    if (viewport) app.viewports.push(viewport);
    const samples = rows.get(label);
    const record = (key, value) => {
      assert.ok(value === null || (Number.isFinite(value) && value > 0), 'Invalid sample for ' + key);
      if (!samples.has(key)) samples.set(key, []);
      samples.get(key).push(value);
    };
    const timing = (key, { paintMs, loadMs }) => {
      record(key + '.paintMs', paintMs);
      record(key + '.loadMs', loadMs);
    };
    record('windowMs', windowMs);
    if (run.pinnedTabs) {
      const { samples, mutations } = run.pinnedTabs;
      assert.equal(samples.length, 40);
      assert.ok(Number.isSafeInteger(mutations) && mutations >= 0);
      for (const ms of samples) record('pinSelectionMs', ms);
      continue;
    }
    assert.equal(events.length, 5);
    for (const { open, nav, switches } of events) {
      timing('open', open);
      timing('nav', nav);
      if (switches !== null) assert.equal(switches.length, 2);
      for (const sample of switches ?? [null, null]) record('switchMs', sample);
    }
    for (const kind of ['article', 'gallery', 'table', 'list']) {
      assert.equal(pages[kind].length, 3);
      for (const page of pages[kind]) timing(kind, page);
    }
    for (const page of run.repeated ?? []) timing('repeated', page);
    if (speedometer) {
      assert.equal(speedometer.values.length, 10);
      record('speedometer', speedometer.mean);
      if (speedometer.phaseMs) {
        for (const phase of ['Sync', 'Async']) record('speedometer.' + phase + 'Ms', speedometer.phaseMs[phase]);
      }
    }
  }
  assert.ok(apps.size, 'No desktop runs');
  const labels = [...apps.keys()];
  const keys = new Set([...rows.values()].flatMap(metrics => [...metrics.keys()]));
  const metrics = {};
  for (const key of keys) {
    const higher = key === 'speedometer';
    const results = Object.create(null);
    for (const label of labels) {
      const samples = rows.get(label).get(key) ?? [];
      const valid = samples.filter(value => value !== null);
      // Keep the available samples, but never rank incomplete tab switches.
      results[label] = {
        ...(valid.length ? summarize(valid) : { count: 0 }), missing: samples.length - valid.length,
      };
    }
    const count = results[labels[0]].count;
    const complete = count > 0 && labels.every(label => !results[label].missing && results[label].count === count);
    let leader = null;
    if (complete && labels.length > 1) {
      const best = (higher ? Math.max : Math.min)(...labels.map(label => results[label].median));
      const leaders = labels.filter(label => results[label].median === best);
      if (leaders.length === 1) leader = leaders[0];
    }
    metrics[key] = { higher, results, leader };
  }
  return { apps: Object.fromEntries(apps), metrics };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  assert.ok(files.length, 'Supply one or more JSONL files');
  const lines = await Promise.all(files.map(path => readFile(path, 'utf8')));
  const report = desktopResults(lines.flatMap(text => text.trim().split(/\r?\n/).map(line => JSON.parse(line))));
  console.log(JSON.stringify(report, null, 2));
}
