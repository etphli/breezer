import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeDecoder, encodeMessage, MAX_MESSAGE_BYTES } from '../../features/ai/host/protocol.mjs';

function frame(body) {
  body = typeof body === 'string' ? Buffer.from(body) : body;
  const bytes = Buffer.alloc(body.length + 4);
  bytes.writeUInt32LE(body.length);
  bytes.set(body, 4);
  return bytes;
}
const encode = value => frame(JSON.stringify(value));
function view(bytes, shared = false) {
  const backing = shared ? new SharedArrayBuffer(bytes.length + 17) : new ArrayBuffer(bytes.length + 17);
  const result = new Uint8Array(backing, 9, bytes.length);
  result.set(bytes);
  return result;
}
function measure(chunks) {
  const decoder = new NativeDecoder(), bodies = new WeakSet();
  const alloc = Buffer.alloc, set = Buffer.prototype.set;
  const work = { allocations: 0, allocatedBytes: 0, copiedBodyBytes: 0, copiedHeaderBytes: 0 };
  // No await or callbacks to external code while synchronous instrumentation is installed.
  try {
    Buffer.alloc = function(size, ...args) {
      const body = alloc(size, ...args);
      bodies.add(body); work.allocations++; work.allocatedBytes += size;
      return body;
    };
    Buffer.prototype.set = function(source, offset) {
      work[bodies.has(this) ? 'copiedBodyBytes' : 'copiedHeaderBytes'] += source.byteLength;
      return set.call(this, source, offset);
    };
    return { work, values: chunks.flatMap(chunk => decoder.push(chunk)) };
  } finally { Buffer.alloc = alloc; Buffer.prototype.set = set; }
}

test('complete and coalesced frames decode in place; fragmented and shared frames take one owned copy', () => {
  for (const values of [[{ text: 'x'.repeat(4096) }], [null, false, 0, 'é😀\u0000', { nested: ['\ud800', '﻿'] }]]) {
    assert.deepEqual(measure([Buffer.concat(values.map(encode))]), { values,
      work: { allocations: 0, allocatedBytes: 0, copiedBodyBytes: 0, copiedHeaderBytes: values.length * 4 } });
  }
  const bytes = encode({ text: 'preserve é😀' }), body = bytes.length - 4;
  for (const chunks of [[bytes.subarray(0, 5), bytes.subarray(5)], [view(bytes, true)]]) {
    const { work, values } = measure(chunks);
    assert.deepEqual(values, [{ text: 'preserve é😀' }]);
    assert.deepEqual({ ...work, copiedHeaderBytes: 0 }, { allocations: 1, allocatedBytes: body, copiedBodyBytes: body, copiedHeaderBytes: 0 });
  }
});

test('every header/body split decodes plain, offset and shared views with empty chunks', () => {
  const expected = [{ type: 'delta', text: 'é😀\u0000' }, { type: 'complete' }, null, false];
  const bytes = Buffer.concat(expected.map(encodeMessage));
  for (const shared of [false, true]) {
    for (let split = 0; split <= bytes.length; split++) {
      const decoder = new NativeDecoder();
      const received = [...decoder.push(view(bytes.subarray(0, split), shared)), ...decoder.push(Buffer.alloc(0)), ...decoder.push(view(bytes.subarray(split), shared))];
      decoder.finish();
      assert.deepEqual(received, expected, `shared=${shared}, split=${split}`);
    }
  }
});

test('seeded fragmented and coalesced streams keep every following header', () => {
  const expected = Array.from({ length: 40 }, (_, i) => ({ id: i, text: 'é😀'.repeat(i) }));
  const bytes = Buffer.concat(expected.map(encodeMessage));
  for (let trial = 1; trial <= 50; trial++) {
    let random = trial, offset = 0;
    const decoder = new NativeDecoder(), received = [];
    while (offset < bytes.length) {
      random = Math.imul(random, 1664525) + 1013904223 | 0;
      const size = (random >>> 0) % 131 + 1;
      received.push(...decoder.push(bytes.subarray(offset, offset + size)));
      offset += size;
    }
    decoder.finish();
    assert.deepEqual(received, expected);
  }
});

test('partial bytes are owned when the caller reuses its input buffer', () => {
  const bytes = encodeMessage({ text: 'preserve me' });
  const first = Buffer.from(bytes.subarray(0, 9));
  const decoder = new NativeDecoder();
  assert.deepEqual(decoder.push(first), []);
  first.fill(0);
  assert.deepEqual(decoder.push(bytes.subarray(9)), [{ text: 'preserve me' }]);
  decoder.finish();
});

test('lengths, non-byte chunks, invalid UTF-8 and truncation are rejected', () => {
  for (const length of [0, MAX_MESSAGE_BYTES + 1]) {
    const header = Buffer.alloc(4); header.writeUInt32LE(length);
    assert.throws(() => new NativeDecoder().push(header), /length/);
  }
  for (const chunk of [null, [], '', new Uint16Array(1), new DataView(new ArrayBuffer(4))]) assert.throws(() => new NativeDecoder().push(chunk), TypeError);
  assert.throws(() => new NativeDecoder().push(Buffer.from([1, 0, 0, 0, 0xff])));
  const truncated = new NativeDecoder(); truncated.push(Buffer.from([9, 0])); assert.throws(() => truncated.finish(), /Truncated/);
  // The exact input limit is accepted, and an incomplete maximum frame is truncated.
  const header = Buffer.alloc(4); header.writeUInt32LE(MAX_MESSAGE_BYTES);
  const decoder = new NativeDecoder();
  assert.deepEqual(decoder.push(header), []);
  assert.throws(() => decoder.finish(), /Truncated/);
  const [value] = decoder.push(Buffer.from('"' + 'x'.repeat(MAX_MESSAGE_BYTES - 2) + '"'));
  assert.equal(value.length, MAX_MESSAGE_BYTES - 2);
  decoder.finish();
});

// A failed body stays failed: later frames cannot resync onto attacker-chosen bytes.
function assertPoisoned(decoder, failure, repair = () => {}) {
  repair();
  assert.deepEqual(decoder.push(new Uint8Array(0)), []);
  assert.throws(() => decoder.finish(), /Truncated/);
  assert.throws(() => decoder.push(encode(null)), error => error.name === failure.name && error.message === failure.message);
  assert.throws(() => decoder.push([]), TypeError);
}
function failure(work) {
  try { work(); } catch (error) { return error; }
  assert.fail('expected the body to be rejected');
}

test('malformed complete and fragmented bodies stay poisoned after the caller repairs its buffer', () => {
  for (const raw of [Buffer.from('xxxx'), Buffer.from([255, 255, 255, 255])]) {
    for (const shared of [false, true]) {
      for (const split of [0, 4, 5]) {
        const decoder = new NativeDecoder(), bytes = view(frame(raw), shared);
        if (split) assert.deepEqual(decoder.push(bytes.subarray(0, split)), []);
        const error = failure(() => decoder.push(bytes.subarray(split)));
        assertPoisoned(decoder, error, () => bytes.set(Buffer.from('null'), 4));
      }
    }
  }
});

test('seeded random bodies either decode exactly as UTF-8 JSON or poison the decoder', () => {
  let seed = 0x4e617469;
  const random = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const strict = new TextDecoder('utf-8', { fatal: true });
  for (let trial = 0; trial < 256; trial++) {
    const body = Buffer.alloc(1 + random() % 64);
    for (let index = 0; index < body.length; index++) body[index] = random() >>> 24;
    const bytes = frame(body), split = random() % (bytes.length + 1), decoder = new NativeDecoder();
    let expected;
    try { expected = { value: JSON.parse(strict.decode(body)) }; } catch {}
    const push = () => [...decoder.push(bytes.subarray(0, split)), ...decoder.push(bytes.subarray(split))];
    if (expected) { assert.deepEqual(push(), [expected.value], `trial=${trial}`); decoder.finish(); }
    else assertPoisoned(decoder, failure(push));
  }
});
