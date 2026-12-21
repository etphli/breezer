import test from 'node:test';
import assert from 'node:assert/strict';
import { methodsDocument, validate } from '../../features/ai/host/agent-commands.mjs';
import { parsePeer } from '../../features/ai/host/agent-peer.mjs';

test('registry documents every command with closed schemas and positional mappings', () => {
  const methods = JSON.parse(JSON.stringify(methodsDocument()));
  assert.equal(new Set(methods.map(m => m.name)).size, 27);
  for (const { name, description, usage, positional, params } of methods) {
    assert.ok(description && usage.startsWith(name));
    assert.equal(params.type, 'object');
    assert.equal(params.additionalProperties, false);
    for (const key of [...params.required, ...positional]) assert.ok(params.properties[key]);
    assert.ok(validate(name, { extra: 1 }));
  }
});

test('normalizes aliases including within batches, validates unions, bounds and alternatives', () => {
  const params = { steps: ['@e1', 'e2', 'ref_3'].map(ref => ({ method: 'click', params: { ref } })) };
  assert.equal(validate('batch', params), undefined);
  assert.deepEqual(params.steps.map(step => step.params.ref), ['ref_1','ref_2','ref_3']);
  for (const value of [true, 0, '', ['a', 'b']]) assert.equal(validate('form-input', { ref: 'e4', value }), undefined);
  assert.equal(validate('click', { x: 0, y: 1 }), undefined);
  assert.equal(validate('click', { name: 'Send' }), undefined);
  assert.ok(validate('click', { name: 'Send', ref: 'ref_4' }));
  assert.ok(validate('drag', { ref: 'ref_1' }));
  const drag = { ref: '@e1', to: 'e4' };
  assert.equal(validate('drag', drag), undefined);
  assert.deepEqual(drag, { ref: 'ref_1', to: 'ref_4' });
  for (const [name, args] of [
    ['click', { ref: 'e3', x: 1 }], ['click', { x: 0 }], ['hover', {}], ['navigate', { url: 'file:///tmp' }],
    ['wait-for', { idle: true, timeout: 30001 }], ['wait-for', { text: 'hi', ref: 'e1' }],
    ['batch', { steps: Array(51).fill(params.steps[0]) }], ['batch', { steps: [{ method: 'batch', params }] }],
    ['read-page', { filter: 'bad' }], ['constructor', {}], ['click', { ref: 'foo' }],
  ]) assert.ok(validate(name, args), name);
});

test('cross-checks helper PIDs and treats interpreter ancestry as advisory', () => {
  const peer = parsePeer('peer=11 audit.pid=11\n11 /bin/node node ABC\n10 /bin/zsh zsh -\n9 /Some App/codex codex TEAM');
  assert.equal(peer.program.name, 'codex');
  assert.equal(peer.program.kind, 'intermediary');
  assert.equal(peer.ancestry[2].teamId, 'TEAM');
  assert.throws(() => parsePeer('peer=11 audit.pid=1\n11 /bin/node node ABC'));
});
