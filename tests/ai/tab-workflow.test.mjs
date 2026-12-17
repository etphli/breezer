import test from 'node:test';
import assert from 'node:assert/strict';
import { readingAddress, workflowCsv } from '../../features/ai/extension/tab-workflow.js';

test('only canonical public reading routes can enter the list or CSV', () => {
  const article = 'https://en.wikipedia.org/wiki/Breeze';
  const guide = 'https://developer.mozilla.org/en-US/docs/Web/API';
  assert.equal(workflowCsv([article, guide]), 'Step,Address\r\n1,' + article + '\r\n2,' + guide + '\r\n');
  for (const value of [
    null, 'file:///tmp/file', 'chrome://settings', 'http://localhost/', 'https://bank.example/transfer',
    'https://user:pass@en.wikipedia.org/wiki/Breeze', 'https://en.wikipedia.org.evil.example/wiki/Breeze',
    'https://web.dev/checkout', 'https://web.dev/articles/payments', 'https://web.dev/articles/api-key',
    'https://docs.python.org/3/library/session.html', 'https://en.wikipedia.org/wiki/Special:Logout',
    article + '?code=x', article + '#secret', article + '?', article + '/delete', article + '%2Ftoken',
    article + ',=1', article + '\r\n=1', article + 'abcde12345abcde12345abcde12345',
  ]) {
    assert.equal(readingAddress(value), null, String(value));
    assert.throws(() => workflowCsv([value]));
  }
});
