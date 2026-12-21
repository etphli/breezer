import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';

process.env.PLAYWRIGHT_BROWSERS_PATH ||= resolve('tests/agent-bench/.cache/browsers');
const cache = resolve('tests/agent-bench/.cache/node_modules/playwright-core/index.mjs');
const { chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || (existsSync(cache) ? cache : 'playwright')).catch(() => ({}));
const executablePath = process.env.BREEZER_TEST_BROWSER || chromium?.executablePath();
const skip = !executablePath || !existsSync(executablePath) ? 'Chromium fixture unavailable' : false;

test('real background debugger input, masking and Escape in a temporary profile', { skip, timeout: 45000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-agent-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<button onclick="this.textContent=event.isTrusted">Go</button><input placeholder="Name"><input type=password value="secret"><select aria-label="Color"><option>Red</option><option>Blue</option></select><input type=checkbox aria-label="Accept">');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  for (const name of ['agent-control.js', 'agent-reader.js', 'browser-tools.js', 'page-context.js']) {
    await copyFile(resolve('features/ai/extension', name), join(folder, name));
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Agent fixture', version: '1', permissions: ['debugger', 'tabs', 'tabGroups', 'storage'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  await writeFile(join(folder, 'worker.js'), `
    import { installAgentControl } from './agent-control.js';
    const program = { id: 'fixture', name: 'Agent fixture', kind: 'unsigned' };
    const messages = [];
    let listener;
    const port = {
      onMessage: { addListener(fn) { listener = fn; } }, onDisconnect: { addListener() {} },
      postMessage(message) { messages.push(message); }, disconnect() {}
    };
    chrome.runtime.connectNative = () => port;
    const engine = installAgentControl(chrome, 'test');
    chrome.debugger.onEvent.addListener(engine.debuggerEvent);
    chrome.debugger.onDetach.addListener(engine.detached);
    chrome.storage.local.set({ breezerAgentControlEnabled: true, breezerAgentGrants: [
      { id: 'a', mode: 'timed', program, scopes: ['owned-tabs'], expires: Date.now()+60000 }
    ] });
    let connection = 1;
    globalThis.disconnect = () => listener({ type: 'agent.disconnect', connection: connection++ });
    globalThis.call = async ([method, params]) => {
      const wait = () => new Promise(resolve => setTimeout(resolve, 10));
      while (!listener) await wait();
      const type = method ? 'agent.call' : 'agent.connect';
      const response = method ? 'agent.result' : 'agent.connected';
      listener({ type, connection, id: 1, method, params, peer: { program } });
      while (!messages.some(m => m.type === response)) await wait();
      return messages.splice(messages.findIndex(m => m.type === response), 1)[0];
    };
  `);
  const ctx = await chromium.launchPersistentContext('', { executablePath, headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder] });
  t.after(() => ctx.close());
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const call = async (method, params) => {
    const reply = await worker.evaluate(args => globalThis.call(args), [method, params]);
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    return reply.result;
  };
  await call();
  await call('new-tab', { url: 'http://127.0.0.1:' + server.address().port });
  const first = await call('read-page', { full: true });
  assert.doesNotMatch(first.text, /secret/);
  await worker.evaluate(() => globalThis.disconnect());
  await call();
  assert.equal((await call('read-page')).text, 'no change');
  assert.match((await call('click', { ref: 'ref_1' })).text, /"true"/);
  const ref = first.text.match(/"Name" \[(ref_\d+)\]/)[1];
  assert.match((await call('type', { ref, text: 'Hello' })).text, /Hello/);
  const color = first.text.match(/"Color" \[(ref_\d+)\]/)[1];
  const check = first.text.match(/"Accept" \[(ref_\d+)\]/)[1];
  assert.match((await call('form-input', { ref: color, value: 'Blue' })).text, /Blue/);
  assert.match((await call('form-input', { ref: check, value: true })).text, /checked/);
  assert.match((await call('screenshot')).data.base64, /^iVBOR/);
  const loaded = await call('navigate', { url: 'http://127.0.0.1:' + server.address().port + '/next' });
  assert.notEqual(loaded.generation, first.generation);
  const stale = await worker.evaluate(() => globalThis.call(['click', { ref: 'ref_1' }]));
  assert.equal(stale.error.data.code, 'stale_ref');
  const page = ctx.pages().find(page => page.url().startsWith('http:'));
  await page.keyboard.press('Escape');
  await page.locator('[data-breezer-ai=control]').waitFor({ state: 'detached' });
  const stopped = await worker.evaluate(() => globalThis.call(['status']));
  assert.equal(stopped.error.data.code, 'stopped');
});
