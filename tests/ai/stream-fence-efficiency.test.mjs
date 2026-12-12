import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, tree, rendererPath, beforePath } from '../../script/verify_stream_render_efficiency.mjs';

const source = fs.readFileSync(rendererPath, 'utf8');
const oracleSource = fs.readFileSync(beforePath, 'utf8');

const sizeAwareHeading = `      const level = line.match(/^#+/)[0].length;
      const heading = document.createElement('h' + Math.min(level + 1, 6));`;
const originalHeading = "      const heading = document.createElement('h3');";
const reference = oracleSource.replaceAll('#{1,4}', '#{1,6}').replace(originalHeading, sizeAwareHeading);

// Observe the DOM operations actually made by the renderer, including removals
// through the forwarding target. No elapsed-time or browser measurements.
function countedFixture(code = source) {
  const f = fixture(code), root = f.root();
  const counts = { topLevelRemovals: 0, replacements: 0, textAppends: 0 };
  const prototype = Object.getPrototypeOf(root);
  const remove = prototype.remove, replaceChildren = prototype.replaceChildren, appendData = prototype.appendData;
  prototype.remove = function () {
    if (this.parentNode === root) counts.topLevelRemovals++;
    return remove.call(this);
  };
  prototype.replaceChildren = function (...nodes) {
    counts.replacements++;
    return replaceChildren.apply(this, nodes);
  };
  prototype.appendData = function (text) {
    counts.textAppends++;
    return appendData.call(this, text);
  };
  for (const property of ['innerHTML', 'outerHTML']) {
    Object.defineProperty(prototype, property, { set() { assert.fail(`Unsafe ${property} write`); } });
  }
  f.document.write = () => assert.fail('Unsafe document.write');
  return { ...f, root, operations: () => ({ ...f.counts, ...counts }) };
}

function differential(chunks) {
  const f = countedFixture(), oracle = fixture(reference), expected = oracle.root();
  const stream = f.createMessageStream(f.root);
  let text = '';
  for (const delta of chunks) {
    text += delta;
    stream.append(delta);
    oracle.renderMessage(expected, text);
    assert.deepEqual(tree(f.root), tree(expected), `prefix ${text.length}: ${JSON.stringify(text)}`);
  }
  const streamed = tree(f.root);
  stream.dispose(); stream.dispose(); stream.append('ignored after disposal');
  assert.deepEqual(tree(f.root), streamed);
  f.renderMessage(f.root, text);
  assert.deepEqual(tree(f.root), tree(expected), 'authoritative final full render');
}

function split(text, sizes) {
  const chunks = [];
  for (let offset = 0, i = 0; offset < text.length; i++) {
    const end = Math.min(text.length, offset + sizes[i % sizes.length]);
    chunks.push(text.slice(offset, end)); offset = end;
  }
  return chunks;
}

test('every UTF-16 prefix matches full rendering for fence, newline and literal-content edges', () => {
  const cases = [
    '```', '```js', '```js\n', '```js\n\n', '```js\n```', '```js\n\n```\n',
    '```js\nconst n = 1;\n\n\n```textafter\noutside',
    'before **bold**\n\n  ```js\n  indented\n\t\n\t ```suffix\n\n# after',
    '```language `opener`\nbody\n`\n``\n  ```\n',
    '\\```js\nplain\n\n```js\n\\```escaped\n\\`literal\n```\n',
    '```\r\nline\r\n\r\n  ```\r\ntextafter\r\n',
    '```js\rnot-an-LF\nbody\r\n  \r\t``\n\r```suffix\n',
    '```html\n<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n&copy; **literal** [bad](javascript:alert(1))\n```\n\n[safe](https://a.test) [bad](javascript:alert(1))',
    '```\n😀é中\ud800\udfff\0\n```\n\n```rust\nnext 😀\n```\n\nend',
    '```\nbody\n```\n```\n\n```\n\n```\nlast\n',
    'before\n```\nbody\n```suffix\ntextafter\n\n```other\nnext\n```\n# end',
  ];
  for (const text of cases) for (const sizes of [[1], [2, 7, 1, 13], [31, 3]]) {
    differential(split(text, sizes));
  }
  // Use the parser's actual ECMAScript whitespace set, including non-LF line
  // separators. These characters are significant code text until a fence closes.
  const whitespace = Array.from({ length: 0x10000 }, (_, unit) => String.fromCharCode(unit)).filter(value => /\s/u.test(value));
  for (const space of whitespace) {
    differential(split(`${space}\`\`\`js\nbody\n${space}\`\`\`after\n\nend`, [1]));
  }
});

test('all two-chunk splits and deterministic mixed chunks match the full renderer', () => {
  const samples = ['```js\nA\n\n``', '```js\nA\n  ```after\nend', '```\r\n😀\r\n```\r\n', '```\nA\n\\```\n```\n\n```\nB'];
  for (const text of samples) for (let end = 0; end <= text.length; end++) {
    differential([text.slice(0, end), '', text.slice(end), '']);
  }
  let seed = 94721;
  const tokens = ['abc', '\n', '\n\n', '```', '`', '``', '\\```', '\r', '\t', '😀', '\ud800', '<b>', '  ', '**', '[x](https://a.test)'];
  for (let run = 0; run < 50; run++) {
    let text = '```js\nseed';
    for (let i = 0; i < 35; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; text += tokens[seed % tokens.length]; }
    differential(split(text, [1]));
    differential(split(text, [3, 1, 11]));
  }
});

test('an established open fence reuses its pre, code and Text for literal appends', () => {
  const f = countedFixture(), oracle = fixture(reference), expected = oracle.root();
  const stream = f.createMessageStream(f.root);
  let text = '';
  const append = delta => {
    text += delta; stream.append(delta); oracle.renderMessage(expected, text);
    assert.deepEqual(tree(f.root), tree(expected));
  };
  append('```js\nfirst');
  const pre = f.root.lastChild, code = pre.lastChild, node = code.lastChild;
  const before = f.operations();
  for (const delta of [' line', '\n', '\n\r', '\n  ', '<img onerror=evil()>', '\ud83d', '\ude00', '']) {
    append(delta);
    assert.equal(f.root.lastChild, pre);
    assert.equal(pre.lastChild, code);
    assert.equal(code.lastChild, node);
  }
  const after = f.operations();
  for (const key of ['nodes', 'renders', 'parsedCharacters', 'topLevelRemovals', 'replacements']) assert.equal(after[key], before[key], key);
  assert.ok(after.textAppends > before.textAppends);
  stream.dispose();
});

test('backticks rebuild ambiguous lines and preserve newline removal on a split close', () => {
  const f = countedFixture(), oracle = fixture(reference), expected = oracle.root();
  const stream = f.createMessageStream(f.root);
  let text = '';
  const append = delta => {
    text += delta; stream.append(delta); oracle.renderMessage(expected, text);
    assert.deepEqual(tree(f.root), tree(expected), JSON.stringify(text));
  };
  append('```js\nbody\n');
  const first = f.root.lastChild;
  append('  `'); assert.notEqual(f.root.lastChild, first);
  const partial = f.root.lastChild;
  append('`'); assert.notEqual(f.root.lastChild, partial);
  append('`');
  assert.equal(f.root.lastChild.textContent, 'body', 'closing line and preceding newline disappear');
  append('textafter\noutside');
  assert.equal(f.root.lastChild.localName, 'p');
  assert.equal(f.root.lastChild.textContent, 'outside');
  stream.dispose();
});

test('a literal backtick line falls back until its newline, then the next line can append', () => {
  const f = countedFixture(), stream = f.createMessageStream(f.root);
  stream.append('```js\nliteral `');
  const ambiguous = f.root.lastChild;
  stream.append('tail');
  assert.notEqual(f.root.lastChild, ambiguous);
  stream.append('\nnext');
  const resumed = f.root.lastChild, node = resumed.lastChild.lastChild;
  stream.append(' text');
  assert.equal(f.root.lastChild, resumed);
  assert.equal(resumed.lastChild.lastChild, node);
  const oracle = fixture(reference), expected = oracle.root();
  oracle.renderMessage(expected, '```js\nliteral `tail\nnext text');
  assert.deepEqual(tree(f.root), tree(expected));
  stream.dispose();
});

test('opener metadata and empty code blocks cannot seed an incorrect text append', () => {
  differential(['```ja', 'vascript', '\n', '', 'a', '\n', '```suffix', '\n\n', '```', '\n', '```', '\n']);
  const f = countedFixture(), stream = f.createMessageStream(f.root);
  stream.append('```js\n');
  assert.equal(f.root.lastChild.lastChild.lastChild, null, 'empty code has no Text node');
  stream.append('first');
  const pre = f.root.lastChild, node = pre.lastChild.lastChild;
  stream.append(' body');
  assert.equal(f.root.lastChild, pre);
  assert.equal(pre.lastChild.lastChild, node);
  assert.equal(node.textContent, 'first body');
  stream.dispose();
});

test('committing multiple blocks and disposal retire code node references', () => {
  const f = countedFixture(), oracle = fixture(reference), expected = oracle.root();
  const stream = f.createMessageStream(f.root);
  let text = '';
  const append = delta => {
    text += delta; stream.append(delta); oracle.renderMessage(expected, text);
    assert.deepEqual(tree(f.root), tree(expected));
  };
  append('before\n\n```js\nfirst');
  const committed = f.root.childNodes[0], retired = f.root.lastChild.lastChild.lastChild;
  append(' tail\n```\n\nMiddle\n\n```other\nnext');
  const retiredText = retired.textContent, nextPre = f.root.lastChild;
  append(' tail');
  assert.equal(f.root.childNodes[0], committed);
  assert.equal(f.root.lastChild, nextPre);
  assert.equal(retired.textContent, retiredText);
  const before = tree(f.root), counts = f.operations();
  stream.dispose(); stream.dispose(); stream.append('late');
  assert.deepEqual(tree(f.root), before);
  assert.deepEqual(f.operations(), counts, 'disposed renderer makes no DOM writes');
  f.renderMessage(f.root, text);
  const final = tree(f.root);
  stream.append('later');
  assert.deepEqual(tree(f.root), final, 'full final render is authoritative');
  // Disposal must clear the extra Text reference as well as the existing tail.
  assert.match(source.slice(source.indexOf('dispose()')), /codeText = null;/);
});

function workload(code, chunks) {
  const f = countedFixture(code), stream = f.createMessageStream(f.root);
  let text = '';
  for (const delta of chunks) { text += delta; stream.append(delta); }
  const streaming = f.operations();
  stream.dispose(); f.renderMessage(f.root, text);
  const oracle = fixture(reference), expected = oracle.root();
  oracle.renderMessage(expected, text);
  assert.deepEqual(tree(f.root), tree(expected));
  return { chunks: chunks.length, finalCharacters: text.length, streaming, includingFinalRender: f.operations() };
}

test('open code streams allocate once; ambiguous tails remain full-render negative controls', t => {
  const chunks = ['```js\nseed', ...Array.from({ length: 80 }, (_, i) => `\nconst n${i} = "é😀";`)];
  const result = workload(source, chunks);
  t.diagnostic(JSON.stringify({ openFence: result }));
  assert.equal(result.streaming.nodes, 3);
  assert.equal(result.streaming.renders, 1);
  assert.equal(result.streaming.parsedCharacters, chunks[0].length);
  assert.equal(result.streaming.topLevelRemovals, 0);
  assert.equal(result.streaming.textAppends, 80);
  assert.equal(result.includingFinalRender.nodes, 6);
  assert.equal(result.includingFinalRender.renders, 2);
  assert.equal(result.includingFinalRender.topLevelRemovals, 1);
  assert.equal(result.includingFinalRender.parsedCharacters, chunks[0].length + result.finalCharacters);
  const fallback = ['```js\nseed`', ...Array.from({ length: 25 }, () => '`literal`')];
  const control = workload(source, fallback);
  t.diagnostic(JSON.stringify({ backtickControl: control }));
  assert.equal(control.streaming.renders, fallback.length);
  assert.equal(control.streaming.nodes, 3 * fallback.length);
  assert.equal(control.streaming.topLevelRemovals, fallback.length - 1);
  assert.equal(control.streaming.textAppends, 0);
  const plain = workload(source, ['ordinary', ' text']);
  assert.equal(plain.streaming.nodes, 2, 'existing plain-text append path still works');
});
