import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { releaseSnapshot } from '../api/update.js';

test('serve only the stable Mac asset and commit IDs from the corresponding tag', async () => {
  const asset = { name: 'Breezer-v1.4.0-arm64.dmg', digest: 'sha256:' + 'a'.repeat(64), size: 12,
    browser_download_url: 'https://github.com/etphli/breezer/releases/download/v1.4.0/Breezer-v1.4.0-arm64.dmg' };
  const release = { tag_name: 'v1.4.0', assets: [{ ...asset, state: 'uploaded', uploader: 'private' }] };
  const calls = [];
  const read = async url => {
    calls.push(url);
    return Response.json(url.endsWith('latest') ? release : [{ sha: 'b'.repeat(40), author: 'private' }]);
  };
  assert.deepEqual(await releaseSnapshot(read), { tag_name: release.tag_name, assets: [asset], commits: ['b'.repeat(40)] });
  assert.deepEqual(calls, ['https://api.github.com/repos/etphli/breezer/releases/latest',
    'https://api.github.com/repos/etphli/breezer/commits?sha=v1.4.0&per_page=100']);
  release.prerelease = true;
  await assert.rejects(releaseSnapshot(read), /stable/);
  await assert.rejects(releaseSnapshot(async () => new Response(null, { status: 429 })), /unavailable/);
});

test('clients cannot supply a comparison target or bypass the cache with a query', async () => {
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, end() {} };
  await handler({ method: 'GET', url: '/api/update?sha=main' }, response);
  assert.equal(response.code, 400);
});
