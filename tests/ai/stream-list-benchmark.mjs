// Run from the repository root with a pre-change Git revision as the argument.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { launch, skip } from './browser-test-utils.mjs';

if (skip) throw Error(skip);
const path = 'features/ai/extension/render-message.js';
const base = process.argv[2];
if (!base) throw Error('Pass the baseline Git revision');
const before = execFileSync('git', ['show', base + ':' + path], { encoding: 'utf8' });
const browser = await launch();
try {
  const page = await browser.newPage();
  const results = await page.evaluate(async sources => {
    const versions = await Promise.all(sources.map(source =>
      import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))));
    const bullets = Array.from({ length: 60 }, (_, i) => `- **Step ${i}** review the change and confirm the result.\n`);
    const mixed = Array.from({ length: 4 }, (_, i) => [
      `## Review ${i + 1}\nCheck the following changes.\n`,
      ...Array.from({ length: 12 }, (_, j) =>
        `${j + 1}. Check **permissions** for \x60file-${j}\x60 and [review the diff](https://example.test/${j}).\n`),
      '> Save a copy first.\n- Check the backup.\n- Confirm the result.\n\n',
    ].join('')).join('');
    const results = {};
    for (const [name, chunks] of Object.entries({
      bullets: bullets.join('').match(/[\s\S]{1,8}/g),
      mixed: mixed.match(/\s+|\w{1,6}|[^\s\w]/g),
      wholeLines: bullets,
    })) {
      const text = chunks.join('');
      const expected = document.createElement('div');
      function run(renderer, check) {
        const root = document.createElement('div');
        document.body.append(root);
        const stream = renderer.createMessageStream(root);
        let end = 0;
        for (const chunk of chunks) {
          stream.append(chunk);
          if (check) {
            end += chunk.length;
            versions[0].renderMessage(expected, text.slice(0, end));
            if (!root.isEqualNode(expected)) throw Error(`${name} mismatch at ${end}`);
          }
        }
        stream.dispose();
        renderer.renderMessage(root, text);
        if (check && !root.isEqualNode(expected)) throw Error('final render mismatch');
        root.remove();
      }
      for (const version of versions) run(version, true);
      const pairs = [];
      for (let i = 0; i < 24; i++) {
        const pair = [];
        for (const index of i % 2 ? [1, 0] : [0, 1]) {
          const start = performance.now();
          for (let repeat = 0; repeat < 5; repeat++) run(versions[index], false);
          pair[index] = (performance.now() - start) / 5;
        }
        if (i >= 4) pairs.push(pair);
      }
      function median(values) {
        values.sort((a, b) => a - b);
        return (values[9] + values[10]) / 2;
      }
      results[name] = { chunks: chunks.length, beforeMs: median(pairs.map(p => p[0])),
        afterMs: median(pairs.map(p => p[1])), pairedSpeedup: median(pairs.map(([a, b]) => a / b)), pairs };
    }
    return results;
  }, [before, readFileSync(path, 'utf8')]);
  const metric = 'Milliseconds per reply including DOM setup, streaming, disposal, final full render and removal';
  console.log(JSON.stringify({ browser: browser.version(), base, metric, results }, null, 2));
} finally {
  await browser.close();
}
