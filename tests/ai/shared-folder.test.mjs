import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFolder, pinnedFolders, readFolder, reviewFolder } from '../../features/ai/extension/shared-folder.js';
import { seed } from './workspace-browser-fixture.mjs';

const data = { format: 'breezer.pinned-folder', version: 1, name: 'Design review', pins: [] };
const read = patch => readFolder(new Blob([JSON.stringify({ ...data, ...patch })]));
const store = () => seed().local['workspace.v1'];

test('only the displayed title and canonical web address survive a round trip', async () => {
  const folder = store().spaces[0].pinned[0];
  folder.children[0].customTitle = 'Mine';
  folder.children[0].secret = 'private';
  folder.children.push({ title: 'Duplicate', url: 'https://DOCS.breezer.dev:443/spec' });
  const result = reviewFolder(folder);
  assert.equal(result.skipped, 1);
  assert.deepEqual(JSON.parse(await result.file.text()), { ...data, pins: [
    { title: 'Mine', url: 'https://www.figma.com/file/sidebar' },
    { title: 'Sidebar spec', url: 'https://docs.breezer.dev/spec' },
  ] });
  assert.deepEqual((await readFolder(result.file)).pins, result.pins);
  folder.section = 'today';
  assert.throws(() => reviewFolder(folder));
  assert.deepEqual(pinnedFolders({ pinned: [folder] }), []);
});

test('hostile files cannot introduce local URLs, credentials, invalid labels, identifiers or extra fields', async () => {
  const urls = ['file:///a', 'chrome://settings', 'about:blank', 'javascript:alert(1)', 'data:text/html,x',
    '//host', 'https://user:pass@host', 'http://a@host/', 'https://host/?token=secret', 'https://host/#private',
    'https://a\\b', 'https://a\n.evil', 'https://host/' + 'x'.repeat(8200), 'https://', {}, null];
  const pins = urls.map(url => ({ url, title: 'Unsafe' }));
  pins.push(null, { title: 'bad\u202Etitle', url: 'https://host/' }, { url: 'https://host/', title: {} },
    { title: 'Allowed', url: 'https://HOST', id: 'e-linear', customTitle: 'hidden', cookies: 'private' });
  const source = await read({ pins, id: 'f-design', children: pins });
  assert.equal(source.skipped, pins.length - 1);
  assert.deepEqual(source.pins, [{ title: 'Allowed', url: 'https://host/' }]);
  for (const patch of [{ format: 'other' }, { version: 2 }, { name: '' }, { name: 'x'.repeat(81) },
    { name: '\ud800' }, { pins: {} }, { pins: Array(2001).fill(null) }]) await assert.rejects(read(patch));
  await assert.rejects(readFolder(new Blob(['{'])));
  await assert.rejects(readFolder(new Blob([new Uint8Array([255])])));
  await assert.rejects(readFolder(new Blob([new Uint8Array(4194305)])), /4 MiB/);
});

test('merges only missing URLs, keeps local changes, rejects vanished destinations and repeats safely', async () => {
  const state = store();
  const [work, personal] = state.spaces;
  const local = work.pinned[0];
  local.children[0].customTitle = 'Keep this';
  local.open = false;
  local.color = 'mint';
  const before = structuredClone(local);
  const source = await read({ pins: [
    { url: local.children[0].url, title: 'Incoming title' }, { title: 'New', url: 'http://other.example/' },
  ] });
  assert.throws(() => mergeFolder(state, work.id, source, 'missing'));
  assert.throws(() => mergeFolder(state, work.id, source, ''));
  assert.equal(mergeFolder(state, work.id, source, local.id), 1);
  assert.equal(mergeFolder(state, work.id, source, local.id), 0);
  assert.deepEqual({ ...local, children: local.children.slice(0, 2) }, before);
  assert.equal(mergeFolder(state, personal.id, source, ''), 2);
  assert.equal(mergeFolder(state, personal.id, source, personal.pinned[0].id), 0);
  assert.equal(personal.pinned.length, 1);
  assert.notEqual(personal.pinned[0].id, local.id);
});
