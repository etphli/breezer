// From the repo root: node tests/ai/translation-benchmark.mjs <baseline commit>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const path = 'features/ai/extension/translation-content.js';
const baseline = process.argv[2];
assert.match(baseline, /^[a-f0-9]{7,40}$/i);
const sources = {
  before: execFileSync('git', ['show', baseline + ':' + path], { encoding: 'utf8' }),
  after: readFileSync(path, 'utf8'),
};
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chromium' });

async function measure(source, delay) {
  const page = await browser.newPage();
  try {
    const paragraphs = Array.from({ length: 320 }, (_, i) =>
      `<p>Etapa ${i}. La biblioteca abre por la mañana. Puedes leer junto a la ventana y escuchar los pájaros.</p>`);
    await page.setContent('<main lang="es">' + paragraphs.join('') + '</main>');
    await page.evaluate(() => {
      chrome.runtime = { onConnect: { addListener: callback => { window.connect = callback; } } };
    });
    await page.addScriptTag({ content: source });
    return await page.evaluate(delay => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Translation timed out')), 30000);
      const original = [...document.querySelectorAll('p')].map(p => p.textContent);
      const listeners = new Set();
      const send = message => [...listeners].forEach(listener => listener(message));
      let batches = 0, pending = false, providerMs = 0;
      window.connect({
        name: 'breezer-translation-page',
        onMessage: { addListener: f => listeners.add(f), removeListener: f => listeners.delete(f) },
        onDisconnect: { addListener() {} },
        postMessage(message) {
          if (message.state === 'error') reject(new Error(message.message));
          if (message.type === 'batch') {
            if (pending) return reject(new Error('Overlapping batches'));
            pending = true;
            batches++;
            const sent = performance.now();
            setTimeout(() => {
              providerMs += performance.now() - sent;
              pending = false;
              send({ id: message.id, texts: message.texts.map(text => 'EN ' + text) });
            }, delay);
          }
          if (message.state === 'done') {
            const elapsedMs = performance.now() - start;
            clearTimeout(timeout);
            if (batches !== 10 || message.total !== original.length ||
                ![...document.querySelectorAll('p')].every((p, i) => p.textContent === 'EN ' + original[i])) {
              return reject(new Error('Unexpected batches or translated content'));
            }
            resolve({ elapsedMs, providerMs });
          }
        },
      });
      const start = performance.now();
      send({ type: 'start' });
    }), delay);
  } finally {
    await page.close();
  }
}

try {
  console.log(browser.version());
  for (const delay of [5, 300]) {
    for (let pair = 1; pair <= 5; pair++) {
      for (const version of pair % 2 ? ['before', 'after'] : ['after', 'before']) {
        const { elapsedMs, providerMs } = await measure(sources[version], delay);
        console.log({ delay, pair, version, elapsedMs: Math.round(elapsedMs), providerMs: Math.round(providerMs) });
      }
    }
  }
} finally {
  await browser.close();
}
