import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome, event, tick } from './browser-api-fixture.mjs';
import { AGENT_ENABLED, GRANTS, installAgentControl, pendingConsent } from '../../features/ai/extension/agent-control.js';
import { CONTROL_ENABLED_KEY, STOP_BINDING } from '../../features/ai/extension/browser-tools.js';

async function fixture(t, enabled = true) {
  const { api, native, calls } = fakeChrome();
  const local = { [AGENT_ENABLED]: enabled };
  api.storage.onChanged = event();
  api.storage.local.get = async () => structuredClone(local);
  api.storage.local.set = async values => {
    Object.assign(local, values);
    api.storage.onChanged.emit(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), 'local');
  };
  api.runtime.getManifest = () => ({ version: '1' });
  native.disconnect = () => calls.push(['disconnect']);
  const prompts = [];
  api.windows = { create: async params => prompts.push(params) };
  const tabs = new Map();
  api.tabs.onCreated = event();
  api.webNavigation = { onCreatedNavigationTarget: event() };
  api.tabs.create = async params => {
    const tab = { id: tabs.size + 1, windowId: 3, status: 'complete', ...params };
    tabs.set(tab.id, tab);
    return tab;
  };
  api.tabs.get = async id => tabs.get(id);
  api.tabs.group = async args => {
    calls.push(['group', args]);
    for (const id of args.tabIds) tabs.get(id).groupId = 11;
    return 11;
  };
  api.tabs.ungroup = async ids => calls.push(['ungroup', ids]);
  api.tabs.remove = async id => { tabs.delete(id); api.tabs.onRemoved.emit(id); };
  api.tabGroups = { onRemoved: event(), update: async (...args) => calls.push(['title', ...args]) };
  const engine = installAgentControl(api, 'host');
  await tick();
  t.after(() => api.storage.local.set({ [AGENT_ENABLED]: false }));
  const send = async (type, options = {}) => {
    const before = native.sent.length;
    native.onMessage.emit({ type: 'agent.' + type, connection: 'a', ...options });
    // Calls that load a page reply after a short delay; others may not reply at all.
    for (const end = Date.now() + 300; native.sent.length === before && Date.now() < end;) await tick();
    return native.sent.at(-1);
  };
  const connect = (kind = 'unsigned', connection = 'a') => send('connect', { connection, peer: { program: { name: 'Test', id: 'test', kind } } });
  const reply = async decision => {
    const { url, focused, type } = prompts.at(-1);
    assert.ok(focused && type === 'popup');
    const request = new URL(url).searchParams.get('request');
    assert.equal(pendingConsent(request).program.name, 'Test');
    api.runtime.onMessage.emit({ type: 'agent.consent.reply', request, decision }, { id: api.runtime.id, url }, () => {});
    await tick();
    assert.equal(pendingConsent(request), undefined);
    return native.sent.at(-1);
  };
  const call = (method, params) => send('call', { method, params, id: 1 });
  return { api, calls, engine, native, local, tabs, prompts, connect, reply, send, call };
}

for (const mode of ['once', 'timed', 'always', 'deny']) test('grant ' + mode, async t => {
  const f = await fixture(t);
  const kind = mode === 'always' ? 'signed' : 'unsigned';
  await f.connect(kind);
  const answer = await f.reply(mode);
  if (mode === 'deny') return assert.equal(answer.error.data.code, 'not_granted');
  assert.equal(answer.grant.mode, mode);
  if (mode === 'timed') assert.equal(answer.grant.expires - answer.grant.created, 1800000);
  await f.send('disconnect');
  await f.connect(kind, 'b');
  assert.equal(f.native.sent.at(-1).grant.id, answer.grant.id);
  await f.send('call', { connection: 'b', method: 'close-session', id: 2 });
  await f.connect(kind, 'c');
  assert.equal(f.prompts.length, mode === 'once' ? 2 : 1);
  if (mode === 'once') assert.equal(f.local[GRANTS].length, 0);
  else assert.equal(f.native.sent.at(-1).grant.id, answer.grant.id);
});

test('revoking during an approval never restores the old grant', async t => {
  const f = await fixture(t);
  await f.connect('signed');
  const old = (await f.reply('always')).grant;
  await f.send('connect', { connection: 'b', peer: { program: { name: 'Test', kind: 'signed', id: 'other' } } });
  const write = f.api.storage.local.set;
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  f.api.storage.local.set = async values => {
    if (values[GRANTS]?.length === 2) await delayed;
    await write(values);
  };
  const approval = f.reply('always');
  await tick();
  let response;
  const sender = { id: f.api.runtime.id, url: f.api.runtime.getURL('workspace.html#/settings/privacy'), frameId: 0 };
  f.api.runtime.onMessage.emit({ type: 'agent.revoke', all: true }, sender, value => { response = value; });
  release();
  await approval;
  await tick();
  assert.ok(!f.local[GRANTS].some(g => g.id === old.id));
  assert.deepEqual(f.local[GRANTS], []);
  assert.equal(response?.ok, true);
  await f.connect('signed', 'c');
  assert.equal(f.prompts.length, 3);
});

test('unsigned always denied and consent expires after 60 seconds', async t => {
  const f = await fixture(t);
  await f.connect();
  assert.equal((await f.reply('always')).error.data.code, 'not_granted');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.connect('unsigned', 'b');
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(f.native.sent.at(-1).error.data.code, 'not_granted');
});

test('both switches gate hello and disconnect', async t => {
  const f = await fixture(t, false);
  assert.equal(f.native.sent.length, 0);
  await f.api.storage.local.set({ [AGENT_ENABLED]: true, [CONTROL_ENABLED_KEY]: false });
  await tick();
  assert.equal(f.native.sent.length, 0);
  await f.api.storage.local.set({ [CONTROL_ENABLED_KEY]: true });
  await tick();
  assert.equal(f.native.sent[0].type, 'agent.hello');
  await f.api.storage.local.set({ [CONTROL_ENABLED_KEY]: false });
  assert.deepEqual(f.calls.at(-1), ['disconnect']);
});

test('background tabs, adoption, switch, removal, batch failure and revoke', async t => {
  const f = await fixture(t);
  await f.connect();
  const { grant } = await f.reply('timed');
  const first = await f.call('new-tab', { url: 'https://example.test' });
  assert.equal(first.result.tab_id, 't1');
  assert.equal(f.tabs.get(1).active, false);
  assert.ok(f.calls.some(c => c[0] === 'cdp' && c[2] === 'Emulation.setFocusEmulationEnabled'));
  const child = await f.api.tabs.create({ openerTabId: 1, url: 'https://example.test/child' });
  f.api.tabs.onCreated.emit(child);
  await tick();
  assert.equal((await f.call('tabs')).result.data.tabs.length, 1, 'opener alone cannot grant access');
  f.api.webNavigation.onCreatedNavigationTarget.emit({ sourceTabId: 9, tabId: 2, url: child.url });
  await tick();
  assert.equal((await f.call('tabs')).result.data.tabs.length, 1);
  f.api.webNavigation.onCreatedNavigationTarget.emit({ sourceTabId: 1, tabId: 2, url: child.url });
  await tick();
  const result = (await f.call('switch-tab', { tab: 't2' })).result;
  assert.equal(result.browser_state.state_changes[0].tab_id, 't2');
  assert.ok(f.calls.some(c => c[0] === 'group' && c[1].groupId === 11));
  assert.equal((await f.call('switch-tab', { tab: 't7' })).error.data.code, 'tab_gone');
  f.api.tabs.onRemoved.emit(2);
  assert.equal((await f.call('tabs')).result.browser_state.state_changes[0].type, 'tab_closed');
  const batch = await f.call('batch', { steps: [{ method: 'tabs' }, { method: 'navigate', params: { url: 'file:///etc' } }, { method: 'close-tab', params: { tab: 't1' } }] });
  assert.equal(batch.error.data.code, 'policy_refused');
  assert.equal(batch.error.data.skipped, 1);
  assert.equal(batch.error.data.results.length, 1);
  const message = { type: 'agent.revoke', id: grant.id };
  const sender = { id: f.api.runtime.id, url: f.api.runtime.getURL('workspace.html') };
  f.api.runtime.onMessage.emit(message, { ...sender, url: 'https://example.test/' }, assert.fail);
  await tick();
  assert.equal(f.local[GRANTS].length, 1);
  await new Promise(resolve => f.api.runtime.onMessage.emit(message, sender, resolve));
  assert.deepEqual(f.local[GRANTS], []);
  assert.equal(f.native.sent.at(-1).event.type, 'revoked');
  assert.equal((await f.call('status')).error.data.code, 'stopped');
  assert.ok(f.calls.some(c => c[0] === 'detach'));
});

for (const cause of ['group', 'binding', 'switch']) test('Stop cancels pending work on ' + cause, async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  await f.call('new-tab', { url: 'https://example.test' });
  await f.call('wait-for', { url: 'missing' });
  if (cause === 'group') f.api.tabGroups.onRemoved.emit({ id: 11 });
  if (cause === 'switch') await f.api.storage.local.set({ [AGENT_ENABLED]: false });
  if (cause === 'binding') {
    const sessionId = f.calls.find(c => c[0] === 'script' && c[2] === 'overlay-start')[3].sessionId;
    f.engine.debuggerEvent({ tabId: 1 }, 'Runtime.bindingCalled', { executionContextId: 101, name: STOP_BINDING, payload: JSON.stringify({ sessionId }) });
  }
  await tick();
  assert.ok(f.calls.some(c => c[0] === 'detach'));
  if (cause !== 'switch') assert.equal((await f.call('tabs')).error.data.code, 'stopped');
});

test('session name and program isolate grants and tab ownership', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  await f.call('new-tab', { url: 'https://example.test' });
  await f.send('disconnect');
  assert.ok(!f.calls.some(c => c[0] === 'detach'));
  await f.send('connect', { connection: 'b', peer: { program: { name: 'Test', id: 'other', kind: 'unsigned' } } });
  assert.equal(f.prompts.length, 2);
  await f.reply('once');
  assert.equal((await f.send('call', { connection: 'b', method: 'tabs' })).result.text, '');
  await f.send('connect', { connection: 'c', session: 'other', peer: { program: { name: 'Test', id: 'test', kind: 'unsigned' } } });
  assert.equal(f.prompts.length, 3);
  await f.reply('deny');
  await f.connect();
  assert.equal((await f.call('status')).result.data.current, 't1');
  assert.equal(f.calls.filter(c => c[0] === 'attach').length, 1);
});

test('idle expires after 15 minutes since last call even without a client', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.connect();
  await f.reply('once');
  t.mock.timers.tick(899999);
  await f.call('status');
  await f.send('disconnect');
  t.mock.timers.tick(899999);
  assert.equal(f.local[GRANTS].length, 1);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(f.local[GRANTS].length, 0);
  await f.connect();
  assert.equal(f.prompts.length, 2);
});

test('calls serialize across clients and disconnect abandons only that client’s pending calls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  await f.connect('unsigned', 'b');
  await f.call('new-tab', { url: 'https://example.test' });
  await f.call('wait-for', { url: 'never' });
  await f.call('close-tab', { tab: 't1' });
  await f.send('call', { connection: 'b', method: 'status', id: 7 });
  assert.notEqual(f.native.sent.at(-1).id, 7);
  await f.send('disconnect');
  t.mock.timers.tick(50);
  await tick();
  assert.equal(f.native.sent.at(-1).id, 7);
  assert.equal(f.native.sent.at(-1).result.data.current, 't1');
});

for (const decision of ['resume', 'deny']) test('handoff pauses all clients until ' + decision, async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  await f.call('new-tab', { url: 'https://example.test' });
  await f.connect('unsigned', 'b');
  await f.call('handoff', { reason: 'login' });
  assert.equal(f.prompts.length, 2);
  const url = f.prompts[1].url;
  const request = new URL(url).searchParams.get('request');
  assert.equal(pendingConsent(request).handoff.reason, 'login');
  f.api.runtime.onMessage.emit({ type: 'agent.consent.reply', request, decision: 'resume' },
    { id: f.api.runtime.id, url: 'https://example.test' }, () => {});
  const pending = await f.send('call', { connection: 'b', id: 2, method: 'screenshot', params: {} });
  assert.equal(pending.error.data.code, 'needs_human');
  assert.ok(!f.calls.some(c => c[2] === 'Page.captureScreenshot'));
  await f.reply(decision);
  await tick();
  const response = await f.call('status');
  if (decision === 'deny') assert.equal(response.error.data.code, 'stopped');
  else assert.equal(response.result.data.current, 't1');
});

test('a token for one launcher cannot resume an intermediary session under another launcher', async t => {
  const f = await fixture(t);
  const meta = (pid, connection, token) => ({ connection, token, peer: {
    executable: '/bin/node', program: { name: 'Test', id: '', kind: 'intermediary' },
    ancestry: [{ pid: 500, path: '/bin/node' }, { pid, path: '/bin/launcher' }]
  } });
  await f.send('connect', meta(80, 'a'));
  const { session, grant } = await f.reply('once');
  const again = await f.send('connect', meta(80, 'b', session.token));
  assert.equal(again.grant.id, grant.id);
  await f.send('connect', meta(81, 'c', session.token));
  assert.equal(f.prompts.length, 2);
  await f.reply('deny');
});

test('claim requires a separate trusted choice and never hands out an unselected tab', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  const tab = await f.api.tabs.create({ url: 'https://example.test/report', incognito: false, groupId: -1 });
  f.api.tabs.query = async () => [tab, { ...tab, id: 2, incognito: true }, { ...tab, id: 3, groupId: 10 }];
  await f.call('claim-tab', {});
  assert.equal(f.prompts.length, 2);
  const choice = pendingConsent(new URL(f.prompts[1].url).searchParams.get('request')).choices;
  assert.equal(choice.length, 1);
  assert.equal((await f.reply({ tab: 3 })).error.data.code, 'not_granted');
  assert.equal((await f.call('tabs')).result.text, '');
  await f.call('claim-tab', {});
  tab.url = 'https://example.test/changed';
  assert.equal((await f.reply({ tab: 1 })).error.data.code, 'document_changed');
  await f.call('claim-tab', {});
  await f.reply({ tab: 1 });
  for (let i = 0; i < 10; i++) await tick();
  assert.equal((await f.call('tabs')).result.data.tabs.length, 1);
  assert.equal((await f.call('close-tab', { tab: 't1' })).error.data.code, 'policy_refused');
  await f.call('close-session');
  assert.equal(f.tabs.get(1), tab);
});

test('session cleanup closes only tabs still owned by the agent', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  for (let i = 0; i < 4; i++) await f.call('new-tab', {});
  f.tabs.get(2).pinned = true;
  f.tabs.get(3).groupId = -1;
  f.tabs.get(4).windowId = 8;
  await f.api.tabs.create({ groupId: 11 });
  await f.call('close-session');
  assert.deepEqual([...f.tabs.keys()], [2, 3, 4, 5]);
});

test('stopping chat during tab creation cannot orphan a new tab', async t => {
  const f = await fixture(t, false);
  const chat = f.engine.startChat(3, () => {});
  const create = f.api.tabs.create;
  f.api.tabs.create = async options => { await chat.stop(); return create(options); };
  const result = await chat.execute('agent_new_tab', { url: 'https://example.test/' });
  assert.equal(result.code, 'stopped');
  assert.equal(f.tabs.size, 0);
});

test('MCP cleanup never prompts for a missing session or closes a replacement', async t => {
  const f = await fixture(t);
  await f.connect();
  await f.reply('once');
  const response = await f.send('connect', {
    connection: 'cleanup', resumeOnly: true, token: 'a'.repeat(64),
    peer: { program: { name: 'Test', id: 'test', kind: 'unsigned' } },
  });
  assert.equal(response.error.data.code, 'stopped');
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.call('tabs')).result.ok, true);
});
