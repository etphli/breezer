import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, skip } from './browser-test-utils.mjs';
import { agentReader } from '../../features/ai/extension/agent-reader.js';

let browser;
after(() => browser?.close());

async function fixture(t, html) {
  browser ??= await launch();
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(html);
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'test' });
  async function read(method = 'read-page', params = {}) {
    const response = await cdp.send('Runtime.callFunctionOn', {
      executionContextId, functionDeclaration: agentReader.toString(),
      arguments: [{ value: method }, { value: params }], returnByValue: true, awaitPromise: true,
    });
    assert.equal(response.exceptionDetails?.exception?.description, undefined);
    return response.result.value;
  }
  const inWorld = expression => cdp.send('Runtime.evaluate', {
    contextId: executionContextId, expression, returnByValue: true,
  });
  return { page, read, inWorld, collectGarbage: () => cdp.send('HeapProfiler.collectGarbage') };
}

test('background tabs without animation frames still reject moving targets', { skip }, async t => {
  const { read, inWorld } = await fixture(t, '<button>Approve</button>');
  const { ref } = await read('by-name', { name: 'Approve' });
  await inWorld('globalThis.requestAnimationFrame = () => 0');
  const point = await read('resolve', { ref });
  assert.ok(point.x > 0, point.message);
  await inWorld(`globalThis.requestAnimationFrame = () => {
    queueMicrotask(() => document.querySelector('button').style.marginLeft = '60px');
    return 0;
  }`);
  assert.equal((await read('resolve', { ref })).message, 'Element moved.');
});

test('stable refs, delta, unique replacement hint and obstruction', { skip }, async t => {
  const { page, read } = await fixture(t, '<button>Juniper</button>');
  const first = await read();
  assert.equal(first.text, 'button "Juniper" [ref_1]');
  assert.equal((await read()).text, 'no change');
  assert.equal((await read('read-page', { full: true })).text, first.text);
  await page.evaluate(() => document.querySelector('button').outerHTML = '<button>Juniper</button>');
  assert.equal((await read('resolve', { ref: '@e1' })).error, 'stale_ref');
  const second = await read();
  assert.deepEqual(second.data.hints, [['ref_1', 'ref_3']]);
  assert.equal((await read('resolve', { ref: 'ref_1' })).error, 'stale_ref');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="cover" style="position:fixed;inset:0"></div>'));
  assert.match((await read('resolve', { ref: 'e3' })).message, /div#cover/);
  await page.evaluate(() => document.body.innerHTML = '<button>Juniper</button>'.repeat(2));
  assert.equal((await read()).data, undefined);
});

test('collected refs leave the reader while live and reattachable refs keep their IDs', { skip }, async t => {
  const { page, read, inWorld, collectGarbage } = await fixture(t, '<button>Keep</button><section><button>Item</button></section>');
  const keep = (await read('by-name', { name: 'Keep' })).ref;
  const before = await read();
  const first = before.text.match(/button "Item" \[(ref_\d+)\]/)[1];
  await inWorld('globalThis.savedButton = document.querySelector("button"); savedButton.remove()');
  assert.equal((await read('resolve', { ref: keep })).error, 'stale_ref');

  for (let batch = 0; batch < 8; batch++) {
    await page.locator('section').evaluate((section, batch) => {
      section.innerHTML = '<button>Item</button>' +
        Array.from({ length: 99 }, (_, i) => '<button>Item ' + batch + '-' + i + '</button>').join('');
    }, batch);
    await read('find', { query: 'Item' });
  }

  // GC and FinalizationRegistry cleanup are separate browser tasks.
  let size;
  const deadline = performance.now() + 3000;
  do {
    await collectGarbage();
    size = (await inWorld('__breezerAgentReader.refs.size')).result.value;
  } while (size !== 101 && performance.now() < deadline);
  assert.equal(size, 101);
  assert.equal((await inWorld('__breezerAgentReader.refs.has(' + Number(first.slice(4)) + ')')).result.value, false);
  assert.equal((await read('resolve', { ref: first })).error, 'stale_ref');

  await inWorld('document.body.prepend(savedButton); delete globalThis.savedButton');
  assert.ok((await read('resolve', { ref: keep })).x > 0);
  assert.equal((await read('by-name', { name: 'Keep' })).ref, keep);
  const after = await read();
  const replacement = after.text.match(/\+ button "Item" \[(ref_\d+)\]/)[1];
  assert.notEqual(replacement, first);
  assert.deepEqual(after.data.hints, [[first, replacement]]);
});

test('open shadows, same-origin frames, sensitive fields and fencing', { skip }, async t => {
  const { page, read } = await fixture(t, '<h1>Welcome</h1><div></div><iframe srcdoc="<button>Frame</button>"></iframe><input type=password value="secret"><input id=otp value="123">');
  await page.evaluate(() => document.querySelector('div').attachShadow({ mode: 'open' }).innerHTML = '<button>Shadow</button>');
  const { text } = await read();
  assert.doesNotMatch(text, /secret|123|textbox/);
  assert.match(text, /heading "Welcome"/);
  for (const name of ['Frame', 'Shadow']) {
    const ref = text.split('\n').find(line => line.includes(name)).match(/ref_\d+/)[0];
    assert.ok((await read('resolve', { ref })).x > 0);
  }
  assert.match((await read('find', { query: 'shadow' })).text, /Shadow/);
  const plain = await read('get-page-text');
  assert.match(plain.text, /^<<page-content nonce=.*>>\nWelcome[\s\S]*<<\/page-content>>$/);
  await page.locator('input').first().focus();
  assert.equal((await read('focus')).error, 'needs_human');
});

for (const count of [2000, 20000]) test('bounded traversal and cursor on ' + count + ' buttons', { skip }, async t => {
  const { read } = await fixture(t, Array.from({ length: count }, (_, i) => '<button>Item ' + i + '</button>').join(''));
  const first = await read();
  assert.ok(first.text.length <= 8000 && first.omitted && first.next_cursor);
  const next = await read('read-page', { cursor: first.next_cursor });
  assert.doesNotMatch(next.text, /"Item 0"/);
  assert.ok(next.text.length > 0);
  const times = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    await read('read-page', { full: true });
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  t.diagnostic(count + ' warm full reads via CDP p50 ' + times[14].toFixed(2) + ' ms p95 ' + times[28].toFixed(2) + ' ms');
});

test('exact-name actions reject duplicates, hidden replacements and relabelled targets', { skip }, async t => {
  const { page, read } = await fixture(t, '<button>Pay</button><button>Pay</button>');
  assert.equal((await read('by-name', { name: 'Pay' })).error, 'invalid_params');
  await page.locator('button').last().evaluate(el => { el.hidden = true; });
  const { ref } = await read('by-name', { name: 'Pay' });
  assert.ok(ref);
  await page.locator('button').first().evaluate(el => { el.textContent = 'Send'; });
  assert.equal((await read('resolve', { ref, name: 'Pay' })).error, 'stale_ref');
  assert.equal((await read('by-name', { name: 'Pay' })).error, 'not_actionable');
});

test('table rows preserve quoted text, guard spreadsheet formulas and omit protected values', { skip }, async t => {
  const { read } = await fixture(t, '<table><tr><th>Part<th>Units<tr><td>A, "B"<td>10<tr><td>=2+2<td><input type=password value="top secret">safe</table>');
  const table = await read('table');
  assert.deepEqual(table.data.rows, [['Part','Units'],['A, "B"','10'],['=2+2','safe']]);
  const csv = await read('table', { csv: true });
  assert.match(csv.text, /"A, ""B"""/);
  assert.match(csv.text, /"'=2\+2"/);
  assert.doesNotMatch(JSON.stringify(csv), /top secret/);
});

test('download-text only accepts a visible same-origin download link', { skip }, async t => {
  const { read } = await fixture(t, '<a href="https://example.test/" download>File</a><button>Other</button>');
  const { text } = await read();
  assert.equal((await read('download-text', { ref: text.match(/ref_\d+/)[0] })).error, 'policy_refused');
  assert.equal((await read('download-text', { ref: text.match(/ref_\d+/g)[1] })).error, 'not_actionable');
});

test('payment and verification fields are protected when only their label identifies them', { skip }, async t => {
  const { read, page } = await fixture(t, '<label>Card number<input value="42424242"></label><input aria-label="Verification code" value="024681"><input autocomplete="billing CC-Csc" value="309">');
  const { text } = await read();
  assert.doesNotMatch(text, /42424242|024681|309/);
  for (const field of await page.locator('input').all()) {
    await field.focus();
    assert.equal((await read('focus', { typing: true })).error, 'needs_human');
  }
});
