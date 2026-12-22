import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Organato, validateItem } from '../../features/ai/host/organato.mjs';
import { allowedTools, validateTool } from '../../features/ai/host/protocol.mjs';
const key = 'org_' + 'x'.repeat(43);
async function fixture(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'organato-contract-')); let secret = null;
  const calls = [], secrets = { get: async () => secret, set: async k => { secret = k; }, remove: async () => { secret = null; } };
  const service = new Organato({ configDirectory: directory, secrets, fetcher: async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify(options.method === 'GET' ? { items: [{ id: 'id1', version: 2, displayName: 'Exam', classification: 'checkpoint', kind: 'work', workingStatus: 'not_started' }], nextCursor: null } : { item: { id: 'created' } })); } });
  try { await fn(service, calls, directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
test('Organato is off until connected, sends nothing before then and never writes the key to config', () => fixture(async (service, calls, directory) => {
  assert.deepEqual(await service.view(), { enabled: false, dashboardEnabled: true, allowAI: false, connected: false }); assert.equal(calls.length, 0);
  await assert.rejects(service.list(), /switched off/); assert.equal(calls.length, 0);
  await service.configure({ key }); assert.deepEqual(await service.view(), { enabled: true, dashboardEnabled: true, allowAI: true, connected: true });
  assert.ok(! (await readFile(join(directory, 'organato.json'), 'utf8')).includes(key));
  assert.equal(calls[0].options.redirect, 'error');
}));
test('connecting again shows Organato but keeps a saved AI choice', () => fixture(async service => {
  await service.configure({ key }); await service.configure({ enabled: false, allowAI: false });
  const view = await service.configure({ key });
  assert.equal(view.enabled, true); assert.equal(view.allowAI, false);
}));
test('fixed API contract supports reading, creation and versioned updates with explicit permissions', () => fixture(async (service, calls) => {
  await service.configure({ key });
  assert.equal((await service.tool('organato_list_items', {})).items[0].title, 'Exam');
  await service.tool('organato_create_item', { kind: 'todo', displayName: 'Study' });
  assert.equal(calls.at(-1).url, 'https://organato.etphli.workers.dev/api/v1/items');
  assert.equal(calls.at(-1).options.method, 'POST');
  await service.tool('organato_update_item', { id: 'id1', version: 2, workingStatus: 'completed' });
  assert.equal(calls.at(-1).options.method, 'PATCH');
  await service.configure({ allowAI: false });
  await assert.rejects(service.tool('organato_create_item', { kind: 'todo', displayName: 'No' }), /off/);
  await service.configure({ disconnect: true }); assert.equal((await service.view()).connected, false);
}));
test('invalid paths, fields and dates cannot become API mutations', () => {
  for (const input of [{ kind: 'todo', displayName: 'X', url: 'http://evil' }, { kind: 'todo', displayName: 'X', dueDateLocal: '2026-02-30' }, { id: '../secret', version: 1 }, { id: 'abc', version: 0 }]) assert.throws(() => validateItem(input, 'id' in input));
  assert.ok(!allowedTools({}).some(tool => tool.name.startsWith('organato_')));
  const tools = allowedTools({ organato: true });
  assert.equal(tools.filter(tool => tool.name.startsWith('organato_')).length, 3);
  assert.throws(() => validateTool('organato_update_item', { id: 'a', version: 1, password: key }, tools));
});

test('Connect reports validation/save stages and avoids an unnecessary second credential read', () => fixture(async service => {
  const stages=[]; let reads=0;
  const get=service.secrets.get; service.secrets.get=async()=>{ reads++;return get(); };
  const result=await service.configure({key},stage=>stages.push(stage));
  assert.equal(result.connected,true);assert.equal(reads,0);
  assert.match(stages[0],/Checking/);assert.match(stages[1],process.platform==='win32'?/Windows account/:/Keychain/);
}));
test('invalid or expired credentials fail before any credential write', () => fixture(async service => {
  let writes=0;service.secrets.set=async()=>writes++;
  service.fetcher=async()=>new Response('{}',{status:401});
  await assert.rejects(service.configure({key}),/invalid or expired/);
  assert.equal(writes,0);
}));

test('dashboard items link directly to their task in Organato', () => fixture(async service => {
  await service.configure({ key });
  assert.equal((await service.list()).items[0].url, 'https://organato.vercel.app/items/id1');
}));

test('AI list reads contact Organato each time for current item versions', () => fixture(async (service, calls) => {
  await service.configure({ key });
  const baseline = calls.length;
  await service.tool('organato_list_items', {});
  await service.tool('organato_list_items', {});
  assert.equal(calls.length - baseline, 2);
}));
