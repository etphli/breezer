import assert from 'node:assert/strict';
import test from 'node:test';
import { getPluginActions, pluginKey, validateManifest } from '../../features/ai/extension/sidebar-plugins.js';

const link = { label: 'Weather', url: 'https://example.org/weather' };
const manifest = { id: 'daily', name: 'Daily', version: '1', actions: [link] };

test('reject unsupported capabilities, malformed names, extra fields and ambiguous actions', () => {
  for (const input of [null, [], {}, { ...manifest, permissions: [] }, { ...manifest, script: 'run' },
    { ...manifest, id: '../other' }, { ...manifest, name: 'A\u202eB' }, { ...manifest, version: 1 },
    ...[[], [null], [link, link], [{ ...link, label: '' }], [{ ...link, code: 'alert()' }],
      Array.from({ length: 6 }, (_, i) => ({ ...link, label: String(i) }))].map(actions => ({ ...manifest, actions }))]) {
    assert.throws(() => validateManifest(input));
  }
});

test('only bounded credential-free HTTPS destinations survive normalization', () => {
  const parse = url => validateManifest({ ...manifest, actions: [{ ...link, url }] }).actions[0].url;
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'chrome://settings', 'file:///tmp/test',
    'http://example.org', '//example.org', 'https://', 'https:///example.org', 'https://user@example.org',
    'https://example.org\\@evil.test/', 'https://example.org\n', 'https://example.org/' + 'x'.repeat(2048)]) {
    assert.throws(() => parse(url), url);
  }
  assert.equal(parse('https://EXAMPLE.org:443/a/../b?q=1#x'), 'https://example.org/b?q=1#x');
});

test('stale consent, removed plugins and damaged records cannot launch from an open menu', async () => {
  const record = { current: manifest, approval: JSON.stringify(manifest) };
  let records = [null, { current: {} }, record];
  const opened = [], messages = [];
  const api = { storage: { local: { async get() { return { [pluginKey]: records }; } } } };
  const menu = () => getPluginActions({ api, createTab: tab => opened.push(tab), showToast: message => messages.push(message) });
  const [entry] = await menu();
  assert.deepEqual(opened, []);
  await entry.run();
  assert.deepEqual(opened, [{ url: link.url }]);
  for (const changed of [{ ...manifest, name: 'Other' }, { ...manifest, version: '2' },
    { ...manifest, actions: [{ ...link, url: link.url + '?other' }] }, { ...manifest, permissions: [] }]) {
    records = [{ ...record, current: changed }];
    assert.deepEqual(await menu(), []);
    await entry.run();
  }
  records = [];
  await entry.run();
  assert.equal(messages.length, 5);
  assert.equal(opened.length, 1);
});
