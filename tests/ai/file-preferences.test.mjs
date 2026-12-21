import test from 'node:test';
import assert from 'node:assert/strict';
import { readPreferences, previewPreferences, planSidebarTheme } from '../../features/ai/extension/file-preferences.js';

const read = (value, name = 'preferences.json') => readPreferences({ getFile: () => new File([value], name) });

test('validates the complete file and previews only changed values', async () => {
  const patch = await read('{"theme":"#123abc","sidebarWidth":230,"minimalUrl":false}');
  assert.deepEqual(previewPreferences(patch, { ...patch, sidebarWidth: 240, layout: 'top' }), [['sidebarWidth', 240, 230]]);
  assert.throws(() => previewPreferences(patch, {}), /support/);
  for (const invalid of [
    '', '{', '[]', 'null', '{}', '{"theme":"mint","sidebarWidth":361}', '{"theme":"javascript:alert(1)"}',
    '{"theme":"mint","hooks":[]}', '{"__proto__":{}}', '{"colorMode":"dark","theme":{}}',
    '{"showBookmarks":false,"bookmarkBarMode":"always"}', '{"minimalUrl":1}',
    String.raw`{"theme":"mint","th\u0065me":"rose"}`, new Uint8Array([255]), ' '.repeat(65537),
  ]) await assert.rejects(read(invalid));
  await assert.rejects(read('{"theme":"mint"}', 'config.js'), /json/);
});

test('theme files reject repaired values, nested duplicates and executable fields', async () => {
  const colors = ['#123456', '#789abc', '#DEF012'];
  const { sidebarTheme } = await read(JSON.stringify({ sidebarTheme: { colors } }));
  assert.deepEqual(sidebarTheme, { colors, intensity: 72, blur: 12, texture: 'none' });
  for (const invalid of [
    null, [], {}, { colors: colors.slice(1) }, { colors: [...colors, '#123456'] },
    { colors: [...colors.slice(1), 'url(https://example.org)'] }, { colors, intensity: 101 },
    { colors, blur: -1 }, { colors, blur: 1.5 }, { colors, texture: 'var(--bad)' },
    { colors, css: 'display:none' }, { colors, script: 'alert(1)' }, { colors, selected: 2 },
  ]) await assert.rejects(read(JSON.stringify({ theme: 'rose', sidebarTheme: invalid })));
  await assert.rejects(read(String.raw`{"sidebarTheme":{"colors":["#123456","#123456","#123456"],"blur":1,"bl\u0075r":2}}`), /only once/);
  const first = planSidebarTheme(sidebarTheme);
  const full = structuredClone(first.after);
  full.gradients.forEach(g => { g.blur = 7; });
  assert.throws(() => planSidebarTheme(sidebarTheme, full), /customized/);
  assert.deepEqual(planSidebarTheme(full.gradients[2], full).after.gradients, full.gradients);
});
