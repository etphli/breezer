import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import vm from 'node:vm';

import { browserSuite } from './browser-test-utils.mjs';

for (const phase of ['launch', 'browser close']) {
  test(`shared browser suite releases its server after ${phase} failure`, async () => {
    const failure = new Error(phase);
    let finish, reset, closed = 0;
    const suite = browserSuite({}, {
      after: fn => { finish = fn; }, afterEach: fn => { reset = fn; },
      launch: async () => {
        if (phase === 'launch') throw failure;
        return { contexts: () => [{ close: () => closed++ }], close: async () => { throw failure; } };
      },
    });
    const base = await suite.base();
    assert.equal((await fetch(base + '/favicon.ico')).status, 204);
    if (phase === 'launch') {
      await assert.rejects(suite.browser(), failure);
      await finish();
    } else {
      await suite.browser();
      await reset();
      assert.equal(closed, 1);
      await assert.rejects(finish(), failure);
    }
    await assert.rejects(fetch(base), /fetch failed/);
  });
}

for (const file of ['panel-browser.mjs', 'research-browser.mjs']) for (const phase of ['launch', 'browser close']) {
  test(`${file} closes its server after ${phase} failure`, async () => {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const entry = source.indexOf('\nlet browser;') < 0 ? source.indexOf('\nconst browser =') : source.indexOf('\nlet browser;');
    assert.ok(entry > 0);
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const failure = new Error(`Synthetic ${phase} failure`);
    const browser = { newPage: async () => { throw new Error('Stop before browser work'); }, close: async () => { throw failure; } };
    const context = vm.createContext({
      server, process: { env: {}, platform: 'synthetic' },
      chromium: { launch: async () => { if (phase === 'launch') throw failure; return browser; } },
    });
    try {
      await assert.rejects(vm.runInContext(`(async () => { ${source.slice(entry)} })()`, context), error => error === failure);
      assert.equal(server.listening, false);
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  });
}

for (const file of ['browser-page.mjs', 'docs-editor-browser.mjs']) for (const phase of ['launch', 'browser close']) {
  test(`${file} cleans startup after ${phase} failure`, async () => {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const entry = source.indexOf('\nlet browser');
    assert.ok(entry > 0);
    const server = createServer(), secondServer = createServer();
    const failure = new Error(`Synthetic ${phase} failure`);
    const browser = { newPage: async () => { throw new Error('Stop before browser work'); }, close: async () => { throw failure; } };
    const context = vm.createContext({
      server, secondServer, firstOrigin: undefined, secondOrigin: undefined,
      process: { env: {}, platform: 'synthetic' },
      chromium: { launch: async () => { if (phase === 'launch') throw failure; return browser; } },
    });
    const fragment = source.slice(entry).replaceAll('import.meta.url', JSON.stringify(new URL(file, import.meta.url).href));
    try {
      await assert.rejects(vm.runInContext(`(async () => { ${fragment} })()`, context), error => error === failure);
      assert.equal(server.listening, false);
      assert.equal(secondServer.listening, false);
    } finally {
      await Promise.all([server, secondServer].filter(item => item.listening).map(item => new Promise(resolve => item.close(resolve))));
    }
  });
}
