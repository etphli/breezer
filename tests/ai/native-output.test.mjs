import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeMessage, MAX_OUTPUT_BYTES, NativeDecoder } from '../../features/ai/host/protocol.mjs';

function expectedFrame(value) {
  const json = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(4);
  header.writeUInt32LE(json.length);
  return Buffer.concat([header, json]);
}
function check(value) {
  const actual = encodeMessage(value);
  assert.deepEqual(actual, expectedFrame(value));
  const decoder = new NativeDecoder();
  assert.deepEqual(decoder.push(actual), [JSON.parse(JSON.stringify(value))]);
  decoder.finish();
}
// Counts Buffer work in the real encoder; `prefill` makes any unwritten frame byte visible.
function instrumented(work, { prefill = false } = {}) {
  const counts = { allocations: 0, requestedBytes: 0, concatBytes: 0 };
  const { from, alloc, allocUnsafe, concat } = Buffer;
  const record = buffer => { counts.allocations++; counts.requestedBytes += buffer.length; return buffer; };
  try {
    Buffer.from = (...args) => record(from.apply(Buffer, args));
    Buffer.alloc = (...args) => record(alloc.apply(Buffer, args));
    Buffer.allocUnsafe = size => record(prefill ? alloc.call(Buffer, size, 0xa5) : allocUnsafe.call(Buffer, size));
    Buffer.concat = (...args) => { const buffer = concat.apply(Buffer, args); counts.concatBytes += buffer.length; return record(buffer); };
    return { counts, result: work() };
  } finally { Object.assign(Buffer, { from, alloc, allocUnsafe, concat }); }
}

test('output frames preserve JSON values, Unicode and control characters', () => {
  for (const value of [null, true, false, 0, -0, NaN, Infinity, '', [], {},
    { type: 'delta', id: 'one', text: '\0\n\r\t"\\ é😀中𐏿' },
    { type: 'complete', items: [undefined, null, false, 12.5], omitted: undefined },
    ['x', { nested: ['😀', '﻿', '  '] }]]) check(value);
  let seed = 8314;
  for (let i = 0; i < 300; i++) {
    let text = '';
    for (let j = 0; j < i % 97; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      text += String.fromCharCode(seed >>> 16);
    }
    check({ id: i, text, nested: [text.slice(0, 7), i % 2 === 0] });
  }
});

test('output limit is a UTF-8 byte limit including exact boundaries', () => {
  for (const text of ['x'.repeat(MAX_OUTPUT_BYTES - 11), 'é'.repeat((MAX_OUTPUT_BYTES - 12) / 2) + 'a']) {
    check({ text });
    assert.equal(encodeMessage({ text }).length, MAX_OUTPUT_BYTES + 4);
    assert.throws(() => encodeMessage({ text: text + 'a' }), /Native response is too large/);
  }
});

test('JSON hooks run once and serialization errors preserve their error class', () => {
  let calls = 0;
  const value = { toJSON() { calls++; return { calls, text: 'é😀' }; } };
  assert.deepEqual(JSON.parse(encodeMessage(value).subarray(4)), { calls: 1, text: 'é😀' });
  assert.equal(calls, 1);
  const circular = {}; circular.self = circular;
  for (const invalid of [undefined, () => {}, Symbol('x'), 1n, circular]) assert.throws(() => encodeMessage(invalid), TypeError);
  assert.throws(() => encodeMessage({ get value() { throw new RangeError('fixture'); } }), error => error.name === 'RangeError' && error.message === 'fixture');
});

test('a valid frame costs one body and one frame buffer, fully written; oversized output allocates no frame', () => {
  for (const size of [64, 4096, 65536, MAX_OUTPUT_BYTES]) {
    const value = { text: 'x'.repeat(size - 11) };
    const { counts, result } = instrumented(() => encodeMessage(value), { prefill: true });
    assert.deepEqual(result, expectedFrame(value));
    assert.deepEqual(counts, { allocations: 2, requestedBytes: size * 2 + 4, concatBytes: 0 });
  }
  for (const size of [0, 1, 7, 31, 4095, 8193]) {
    const value = { text: 'é😀\ud800'.repeat(size) };
    assert.deepEqual(instrumented(() => encodeMessage(value), { prefill: true }).result, expectedFrame(value));
  }
  const oversized = instrumented(() => assert.throws(() => encodeMessage({ text: 'x'.repeat(MAX_OUTPUT_BYTES) }), /too large/));
  assert.equal(oversized.counts.allocations, 1);
  assert.ok(oversized.counts.requestedBytes > MAX_OUTPUT_BYTES);
});
