import test from 'node:test';
import assert from 'node:assert/strict';
import { domains, grants, maxLength } from '../../features/ai/extension/filter-lists.js';

test('normalize supported domain, hosts and simple network filters with comments', () => {
  assert.deepEqual(domains('! note\r\n# note\n0.0.0.0 ads.example # comment\n127.0.0.1 ADS.EXAMPLE\n||cdn.example^\na-b.example'), ['a-b.example', 'ads.example', 'cdn.example']);
  assert.deepEqual(domains('  # empty'), []);
});

test('malformed and unsupported lists fail as a whole with a line number', () => {
  for (const line of ['*', '*.example.org', 'localhost', '127.0.0.1', 'site..org', '-site.org', 'site-.org',
    'https://site.org', 'site.org/foo', 'site.org:443', 'site.org^', '||site.org^$script', '@@||site.org^',
    'site.org##.ad', 'user@site.org', 'site.org\0', '0.0.0.0 a.org b.org', 'a'.repeat(64) + '.org', 'é.org']) {
    assert.throws(() => domains('good.example\n' + line), /line 2/, line);
  }
  assert.throws(() => domains('||site.org^', true), /Sites, line 1/);
  assert.throws(() => domains('x'.repeat(maxLength + 1)), /256 KiB/);
  assert.throws(() => domains(Array.from({ length: 1001 }, (_, i) => i + '.example').join('\n')), /1,000/);
});

test('request only listed domain trees over HTTP and HTTPS', () => {
  assert.deepEqual(grants({ sites: ['news.example'], blocked: ['news.example', 'ads.example'] }), {
    permissions: ['declarativeNetRequestWithHostAccess'],
    origins: ['http://*.news.example/*', 'https://*.news.example/*', 'http://*.ads.example/*', 'https://*.ads.example/*'],
  });
});

test('file refresh asks for read access only and bounds unresponsive reads', async () => {
  const { readSubscription } = await import('../../features/ai/extension/filter-lists.js');
  const handle = {
    requestPermission: async options => {
      assert.deepEqual(options, { mode: 'read' });
      return 'denied';
    },
    getFile: () => assert.fail('read without permission'),
  };
  await assert.rejects(readSubscription(handle), /declined/);
  let grant;
  let reads = 0;
  handle.requestPermission = () => new Promise(resolve => { grant = resolve; });
  handle.getFile = () => { reads++; };
  await assert.rejects(readSubscription(handle, 10), /timed out/);
  grant('granted');
  await Promise.resolve();
  assert.equal(reads, 0);
  handle.requestPermission = async () => 'granted';
  handle.getFile = () => new Promise(() => {});
  await assert.rejects(readSubscription(handle, 10), /timed out/);
});
