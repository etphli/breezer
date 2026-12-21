import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';

const source = await readFile(new URL('../../features/ai/extension/history-view.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../../features/ai/extension/history-view.html', import.meta.url), 'utf8');

class Node {
  children = [];
  value = '';
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this['on' + name] = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose?.(); }
  focus() { this.focused = true; }
}

async function fixture({ privateWindow = false, granted = true } = {}) {
  const ui = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Node()]));
  const dialog = new Node();
  const document = Object.assign(new Node(), {
    getElementById: id => ui[id], querySelector: tag => tag === 'dialog' ? dialog : new Node(),
    createElement: () => new Node(),
  });
  const calls = [];
  const pages = ['a', 'b', 'c'].map(name => ({ url: 'https://example.test/' + name, lastVisitTime: Date.now() }));
  const chrome = {
    windows: { getCurrent: async () => ({ incognito: privateWindow }) },
    extension: { inIncognitoContext: false },
    permissions: {
      contains: async () => { calls.push('contains'); return granted; },
      request: async () => { calls.push('request'); return granted = true; },
    },
    history: {
      search: async ({ text }) => { calls.push('search ' + text); return [...pages, { url: 'file:///test', lastVisitTime: 1 }]; },
      deleteUrl: async ({ url }) => calls.push(url),
    },
    sessions: {
      getRecentlyClosed: async () => [
        { tab: { ...pages[0], sessionId: '1', incognito: true }, lastModified: 1 },
        { tab: { ...pages[1], sessionId: '2' }, lastModified: 1 },
        { window: {}, lastModified: 1 },
      ],
      restore: async id => calls.push('restore ' + id),
    },
  };
  vm.runInNewContext(source, { chrome, document, URL, clearTimeout, setTimeout });
  await settle();
  return { ui, calls, document, dialog, chrome };
}

test('private windows and denied access never query history', async () => {
  assert.deepEqual((await fixture({ privateWindow: true })).calls, []);
  const { ui, calls } = await fixture({ granted: false });
  assert.deepEqual(calls, ['contains']);
  await ui.allow.onclick();
  await settle();
  assert.deepEqual(calls, ['contains', 'request', 'contains', 'search ']);
});

test('range deletion checks the dialog and only deletes the reviewed URLs', async () => {
  const { ui, calls, document, dialog } = await fixture();
  const list = ui.results.children[1];
  assert.equal(list.children.length, 3);
  const target = list.children[1].children[2];
  document.onkeydown({ key: 'ArrowDown', shiftKey: true, target, preventDefault() {} });
  ui.remove.onclick();
  assert.equal(dialog.open, true);
  const urls = ['https://example.test/b', 'https://example.test/c'];
  assert.deepEqual(ui.addresses.children.map(node => node.textContent), urls);
  const confirm = ui.confirm.onclick;
  ui.cancel.onclick();
  await confirm();
  assert.equal(calls.length, 2);
  ui.remove.onclick();
  await ui.confirm.onclick();
  assert.deepEqual(calls.slice(2), [...urls, 'contains', 'search ']);
});

test('restore excludes private tabs and windows, even without history access', async () => {
  const { ui, calls } = await fixture({ granted: false });
  ui.closed.onclick();
  await settle();
  const list = ui.results.children[1];
  assert.equal(list.children.length, 1);
  await list.children[0].children[1].onclick();
  assert.deepEqual(calls, ['contains', 'restore 2']);
});

test('late history responses cannot overwrite recently closed tabs', async () => {
  const { ui, chrome } = await fixture();
  let finish;
  chrome.history.search = () => new Promise(resolve => { finish = resolve; });
  ui.range.onchange();
  await settle();
  ui.closed.onclick();
  await settle();
  finish([]);
  await settle();
  assert.equal(ui.results.children[1].children.length, 1);
});

function visible(ui) {
  return ui.results.children.flatMap(list => list.children.map(row => row.children.at(-1).title));
}

test('100,000 addresses page in order with bounded rows, including timestamp ties', async () => {
  const { ui, chrome } = await fixture();
  const total = 100_000;
  const time = Date.now() - 1000;
  const url = i => 'https://example.test/' + i;
  const pages = Array.from({ length: total }, (_, i) => ({
    url: url(i), lastVisitTime: time - Math.floor(i / 300),
  }));
  let searches = 0;
  chrome.history.search = async ({ endTime = Infinity, maxResults }) => {
    assert.ok(++searches < 1500);
    assert.ok(maxResults <= 1024);
    const start = pages.findIndex(item => item.lastVisitTime < endTime);
    return start < 0 ? [] : pages.slice(start, start + maxResults);
  };
  await ui.range.onchange();
  let offset = 0;
  do {
    const addresses = visible(ui);
    assert.equal(addresses.length, 250);
    assert.deepEqual(addresses, Array.from({ length: 250 }, (_, i) => url(offset + i)));
    offset += addresses.length;
    if (offset === total) break;
    assert.equal(ui.older.disabled, false);
    await ui.older.onclick();
  } while (offset < total);
  assert.equal(ui.older.disabled, true);
  await ui.newer.onclick();
  assert.equal(visible(ui)[0], url(total - 500));
});

test('filtered batches and repeated addresses do not hide older matches or create empty pages', async () => {
  const { ui, chrome } = await fixture();
  const time = Date.now() - 1000;
  const urls = Array.from({ length: 251 }, (_, i) => 'https://example.test/' + i);
  const entries = [
    ...Array(300).fill('file:///private'),
    ...urls.slice(0, 250),
    ...Array(300).fill(urls[0]),
    urls[250],
  ].map((url, i) => ({ url, lastVisitTime: time - i }));
  chrome.history.search = async ({ text, startTime, endTime, maxResults }) => {
    assert.equal(text, 'example');
    assert.equal(startTime, 0);
    return entries.filter(item => item.lastVisitTime < endTime).slice(0, maxResults).reverse();
  };
  ui.query.value = 'example';
  await ui.range.onchange();
  assert.deepEqual(visible(ui), urls.slice(0, 250));
  await ui.older.onclick();
  assert.deepEqual(visible(ui), urls.slice(250));
  assert.equal(ui.older.disabled, true);
});
