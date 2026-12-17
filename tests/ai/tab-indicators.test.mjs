import assert from 'node:assert/strict';
import test from 'node:test';
import { createTabIndicators, hoverTitle, localOrigin, unreadCount } from '../../features/ai/extension/tab-indicators.js';

test('development stripes use canonical HTTP origins and reject lookalikes', () => {
  for (const origin of ['http://localhost:8080', 'https://api.localhost', 'http://127.0.1.2', 'https://[::1]:8000', 'http://0.0.0.0']) {
    assert.equal(localOrigin(origin + '/path?query'), origin);
  }
  assert.equal(localOrigin('http://LOCALHOST:80/path'), 'http://localhost');
  for (const page of [undefined, 'file://localhost/path', 'http://my-localhost', 'https://localhost@evil.test',
    'https://localhost.example', 'https://example.test/localhost', 'http://127.0.0.1.example', 'http://localhost:99999']) {
    assert.equal(localOrigin(page), '');
  }
});

test('unread badges accept inbox counters without treating arbitrary numbers as counts', () => {
  for (const title of ['(12) Inbox', ' [12] Chat', 'Inbox — 12 unread', '12 UNREAD messages']) {
    assert.equal(unreadCount(title), 12);
  }
  for (const title of ['PR #12', '(0) Inbox', '[12) Inbox', 'Inbox (12)', undefined]) {
    assert.equal(unreadCount(title), 0);
  }
});

test('hover titles use only the HTTP hostname and never repeat a URL fallback', () => {
  const page = 'https://user:secret@work.example:8443/private?token=abc#fragment';
  assert.equal(hoverTitle('Project', page), 'Project\nwork.example');
  assert.equal(hoverTitle(page, page), 'work.example');
  assert.equal(hoverTitle('work.example', page), 'work.example');
  for (const url of ['file:///private/file', 'chrome://settings', 'data:text/plain,secret', 'https://[', undefined]) {
    assert.equal(hoverTitle('Project', url), 'Project');
  }
});

test('a render uses the latest domain and leaves other tooltips alone', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => '{"domains":true}' },
  });
  const indicators = createTabIndicators({ classList: { toggle() {} } });
  const node = { dataset: {}, children: [{}, { textContent: 'Project' }] };
  node.title = 'Project';
  indicators.row(node, 'https://old.example/private');
  assert.equal(node.title, 'Project\nold.example');
  node.title = 'Project';
  indicators.row(node, 'https://new.example/private');
  assert.equal(node.title, 'Project\nnew.example');
  node.title = 'Custom tooltip';
  indicators.row(node, 'https://new.example/private');
  assert.equal(node.title, 'Custom tooltip');
});
