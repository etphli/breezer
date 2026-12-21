import assert from 'node:assert/strict';
import test from 'node:test';
import { installBackground } from '../../features/ai/extension/background.js';
import { HostController } from '../../features/ai/host/controller.mjs';
import { allowedTools, promptText, validateChat, validateTool } from '../../features/ai/host/protocol.mjs';
import { fakeChrome, panel, tick } from './browser-api-fixture.mjs';

const chat = { type: 'chat', id: 'chat', provider: 'codex', model: 'auto', message: 'Test request' };
const proposal = { name: 'Night sky', theme: '#263045', colorMode: 'dark', html: '<div>Night sky</div>' };

test('browser tasks grant only the selected tool and reject page and research access', () => {
  for (const [browserTask, name, args] of [['stats', 'browser_stats', {}], ['theme', 'browser_propose_theme', proposal]]) {
    const request = validateChat({ ...chat, browserTask });
    const tools = allowedTools({ ...request, organato: true });
    assert.deepEqual(tools.map(tool => tool.name), [name]);
    assert.equal(validateTool(name, args, tools), args);
    assert.throws(() => validateTool('browser_snapshot', {}, tools), /not permitted/);
    for (const fields of [{ control: true }, { includeContext: true }, { context: {} }, { researchSources: [] }]) {
      assert.throws(() => validateChat({ ...request, ...fields }), /page access and research/);
    }
    assert.doesNotMatch(promptText({ ...request, organato: true }), /Organato access is enabled/);
  }
  assert.throws(() => validateTool('browser_propose_theme', { ...proposal, theme: 'red' }, allowedTools({ browserTask: 'theme' })), /hex color/);
  assert.throws(() => validateTool('browser_propose_theme', { ...proposal, image: 'https://example.test/photo.png' }, allowedTools({ browserTask: 'theme' })), /Invalid browser tool arguments/);
});

test('native browser tools run without loading the unrelated Organato account', async () => {
  const received = [];
  const provider = {
    id: 'codex',
    async discover() { return { id: 'codex', available: true, authenticated: true }; },
    async chat(request) { received.push(request); },
  };
  const host = new HostController([provider], () => {}, { prepareChat() { assert.fail('Organato is not a browser-task dependency'); } });
  for (const browserTask of ['stats', 'theme']) await host.receive({ ...chat, browserTask });
  assert.deepEqual(received.map(request => [request.browserTask, request.organato]), [['stats', false], ['theme', false]]);
});

test('the worker forwards theme proposals only after a successful opted-in turn', async () => {
  const fake = fakeChrome();
  installBackground(fake.api);
  const port = panel();
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();

  const requestTheme = (id, args = proposal) => {
    fake.native.onMessage.emit({ type: 'tool', id, requestId: id, name: 'browser_propose_theme', args });
    return tick();
  };
  const start = async (id, fields) => {
    port.onMessage.emit({ ...chat, id, ...fields });
    await tick();
  };
  await start('ordinary');
  await requestTheme('ordinary');
  assert.match(fake.native.sent.at(-1).error, /Theme design is off/);

  await start('theme', { browserTask: 'theme' });
  assert.equal(fake.native.sent.at(-1).browserTask, 'theme');
  assert.equal(fake.native.sent.at(-1).context, undefined);
  await requestTheme('theme', { ...proposal, name: ' ' });
  assert.match(fake.native.sent.at(-1).error, /Provide a name/);
  await requestTheme('theme');
  assert.deepEqual(fake.native.sent.at(-1).result, { staged: true, name: proposal.name, applied: false });
  assert.equal(port.sent.some(message => message.themeProposal), false);
  fake.native.onMessage.emit({ type: 'complete', id: 'theme' });
  assert.deepEqual(port.sent.at(-1).themeProposal, proposal);

  await start('cancelled', { browserTask: 'theme' });
  await requestTheme('cancelled');
  fake.native.onMessage.emit({ type: 'complete', id: 'cancelled', cancelled: true });
  assert.equal(port.sent.at(-1).themeProposal, undefined);

  await start('missing', { browserTask: 'theme' });
  fake.native.onMessage.emit({ type: 'complete', id: 'missing' });
  assert.equal(port.sent.at(-1).source, 'theme');
  assert.match(port.sent.at(-1).error, /did not create a theme preview/);
  assert.equal(fake.calls.some(([call]) => call === 'capture' || call === 'attach'), false);
});

test('theme wallpaper refers to an image the user attached, without returning pixels from the native host', async () => {
  const fake = fakeChrome();
  installBackground(fake.api);
  const port = panel();
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const history = [{ role: 'user', content: 'Use this photo.', attachments: [{ name: 'sky.png', image: 'data:image/png;base64,AA==' }] }];
  const request = { ...chat, browserTask: 'theme', history };
  assert.match(promptText(request), /"number":1,"name":"sky.png"/);
  port.onMessage.emit(request);
  await tick();
  const tool = imageAttachment => fake.native.onMessage.emit({
    type: 'tool', id: chat.id, requestId: String(imageAttachment), name: 'browser_propose_theme',
    args: { ...proposal, imageAttachment },
  });
  tool(2);
  await tick();
  assert.match(fake.native.sent.at(-1).error, /latest image attachments/);
  tool(1);
  await tick();
  fake.native.onMessage.emit({ type: 'complete', id: chat.id });
  assert.deepEqual(port.sent.at(-1).themeProposal, { ...proposal, imageAttachment: 1 });
});

test('the worker sends measured browser stats to the panel and gives the provider the same snapshot', async () => {
  const fake = fakeChrome();
  fake.setTab({ incognito: false });
  installBackground(fake.api);
  const port = panel();
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const callsBefore = fake.calls.length;
  port.onMessage.emit({ ...chat, browserTask: 'stats' });
  await tick();
  assert.equal(fake.calls.length, callsBefore + 1, 'sending a stats request samples once');
  const request = { type: 'tool', id: chat.id, name: 'browser_stats', args: {} };
  fake.native.onMessage.emit({ ...request, requestId: 'first' });
  await tick();
  const first = fake.native.sent.at(-1);
  const callsAfter = fake.calls.length;
  assert.equal(first.error, undefined);
  assert.ok(first.result);
  const { stats } = port.sent.find(message => message.type === 'browser-stats');
  assert.equal(stats.totalTabCount, first.result.totalTabCount);
  assert.equal(stats.windowTabCount, first.result.windowTabCount);
  assert.deepEqual(stats.browserMemory, first.result.browserMemory);
  assert.deepEqual(stats.systemMemory, first.result.systemMemory);
  assert.doesNotMatch(JSON.stringify(first.result), /example\.test/);
  fake.native.onMessage.emit({ ...request, requestId: 'second' });
  await tick();
  assert.deepEqual(fake.native.sent.at(-1).result, first.result);
  assert.equal(fake.calls.length, callsAfter);
  assert.equal(fake.calls.some(([call]) => call === 'capture' || call === 'attach'), false);
});

test('browser stats follow a full chat moved to another window', async () => {
  const fake = fakeChrome();
  const port = panel();
  const url = fake.api.runtime.getURL('panel.html?view=chat');
  fake.setTab({ url, incognito: false });
  port.sender = { ...port.sender, url, tab: fake.tab, frameId: 0 };
  fake.api.tabs.get = async id => {
    assert.equal(id, fake.tab.id);
    return fake.tab;
  };
  fake.api.tabs.query = async () => [fake.tab, { id: 13, windowId: 9 }, { id: 14, windowId: 3 }];
  installBackground(fake.api);
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  fake.setTab({ windowId: 9 });
  port.onMessage.emit({ ...chat, browserTask: 'stats' });
  await tick();
  const snapshot = port.sent.find(message => message.type === 'browser-stats')?.stats;
  assert.equal(snapshot?.windowTabCount, 2);
  assert.equal(snapshot?.totalTabCount, 3);
});

test('a captured PDF viewport reaches the provider as a read-only image without the local file path', async () => {
  const fake = fakeChrome();
  fake.setTab({ url: 'file:///disposable/private-sheet.pdf', incognito: false });
  installBackground(fake.api);
  const port = panel();
  fake.api.runtime.onConnect.emit(port);
  port.onMessage.emit({ type: 'init', windowId: 3 });
  await tick();
  const screenshot = 'data:image/jpeg;base64,AA==';
  const request = { ...chat, tabId: 7, includeContext: true, pdfView: screenshot, pageUrl: 'file:///disposable/private-sheet.pdf' };
  port.onMessage.emit(request);
  await tick();
  const native = fake.native.sent.at(-1);
  assert.deepEqual(native.context, { kind: 'pdf-view', screenshot });
  assert.doesNotMatch(JSON.stringify(native), /file:|private-sheet/);
  assert.deepEqual(allowedTools(validateChat(native)), []);
  assert.doesNotMatch(JSON.stringify(fake.calls), /"capture"|"attach"|"script"/);
  assert.match(promptText(native), /visible part of the current PDF/);
  assert.throws(() => validateChat({ ...native, control: true }), /Invalid read-only PDF context/);
  assert.throws(() => validateChat({ ...native, context: { ...native.context, title: 'file.pdf' } }), /Invalid read-only PDF context/);
  fake.native.onMessage.emit({ type: 'complete', id: native.id });

  port.onMessage.emit({ ...request, id: 'different-tab', tabId: 8 });
  await tick();
  assert.match(port.sent.at(-1).error, /active PDF tab changed/);

  // A PDF capture for a document other than the one the page chip showed is refused.
  port.onMessage.emit({ ...request, id: 'different-document', pageUrl: 'https://elsewhere.example/other.pdf' });
  await tick();
  assert.match(port.sent.at(-1).error, /page changed/);
});

test('ordinary chat computes arithmetic and reads a time zone inside the host', async () => {
  const events = [];
  const provider = {
    id: 'codex', async discover() { return { id: 'codex', available: true, authenticated: true }; },
    async chat(_, { callTool }) {
      assert.deepEqual(await callTool('calculate', { operation: 'multiply', left: 12, right: 4 }), { result: 48 });
      await assert.rejects(callTool('calculate', { operation: 'divide', left: 1, right: 0 }), /finite/);
      const clock = await callTool('current_time', { timeZone: 'Australia/Sydney' });
      assert.equal(clock.timeZone, 'Australia/Sydney');
      assert.ok(Math.abs(Date.now() - Date.parse(clock.utc)) < 1000);
      await assert.rejects(callTool('current_time', { timeZone: 'No/Such_Zone' }));
    },
  };
  await new HostController([provider], event => events.push(event)).receive(chat);
  assert.deepEqual(events, [{ type: 'complete', id: chat.id }]);
});

test('chat browser tools stay limited to temporary background tabs', () => {
  const request = validateChat({ ...chat, browserTask: 'agent' });
  const tools = allowedTools({ ...request, organato: true });
  assert.ok(tools.every(tool => tool.name.startsWith('agent_')));
  for (const method of ['agent_claim_tab', 'agent_handoff', 'agent_batch', 'browser_snapshot', 'agent_close_session']) {
    assert.throws(() => validateTool(method, {}, tools), /not permitted/);
  }
  const url = 'https://example.org';
  assert.deepEqual(validateTool('agent_new_tab', { url }, tools), { url });
  for (const args of [{}, { url, foreground: true }, { url: 'file:///tmp' }]) {
    assert.throws(() => validateTool('agent_new_tab', args, tools));
  }
  assert.throws(() => validateTool('agent_screenshot', { path: '/tmp/test.png' }, tools));
  assert.throws(() => validateChat({ ...request, control: true }), /page access/);
  assert.match(promptText(request), /Start with agent_new_tab/);
});

test('temporary browser mode respects Automation and private windows', async () => {
  for (const incognito of [true, false]) {
    const fake = fakeChrome();
    fake.setTab({ incognito });
    if (!incognito) {
      const { CONTROL_ENABLED_KEY } = await import('../../features/ai/extension/browser-tools.js');
      await fake.api.storage.local.set({ [CONTROL_ENABLED_KEY]: false });
    }
    installBackground(fake.api);
    const reader = panel();
    fake.api.runtime.onConnect.emit(reader);
    reader.onMessage.emit({ type: 'init', windowId: 3 });
    reader.onMessage.emit({ ...chat, browserTask: 'agent' });
    await tick();
    assert.ok(reader.sent.some(message => message.type === 'error' && message.id === chat.id));
    assert.equal(fake.native.sent.some(message => message.type === 'chat'), false);
  }
});
