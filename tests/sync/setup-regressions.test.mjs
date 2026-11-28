// Drives the shipped chrome://breezer-sync page script against a scripted native bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('features/sync/setup/setup.html', 'utf8');
const script = readFileSync(process.env.BREEZER_SYNC_SETUP_SCRIPT || 'features/sync/setup/setup.js', 'utf8');
const tick = async (rounds = 3) => { for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const provider = (id, name) => ({ id, name });

function page(bridge) {
  const nodes = new Map([...html.matchAll(/<([a-z]+) id="([^"]+)"([^>]*)>/g)].map(([, tag, id, properties]) => [id, {
    tag, id, hidden: /\bhidden\b/.test(properties), disabled: /\bdisabled\b/.test(properties), checked: /\bchecked\b/.test(properties),
    value: /value="([^"]+)"/.exec(properties)?.[1] ?? '', textContent: '', dataset: {}, children: [],
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
    focus() { focused = this; },
  }]));
  let focused = null, timer;
  const windowListeners = {}, documentListeners = {};
  const calls = [];
  const document = {
    visibilityState: 'visible',
    getElementById: id => nodes.get(id),
    querySelectorAll: types => [...nodes.values()].filter(node => types.split(',').includes(node.tag)),
    addEventListener: (name, fn) => { (documentListeners[name] ||= []).push(fn); },
  };
  const context = vm.createContext({
    document, TextEncoder, JSON,
    chrome: { send(_message, [id, action, values]) {
      calls.push({ action, values, disabledDuring: nodes.get('select-provider').disabled });
      bridge(action, values, result => queueMicrotask(() => context.breezerSyncReply(id, result)));
    } },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
    setInterval(callback) { timer = callback; return 1; },
    clearInterval() {},
    addEventListener: (name, fn) => { (windowListeners[name] ||= []).push(fn); },
    confirm: () => true,
  });
  vm.runInContext(script, context);
  return {
    nodes, calls, $: id => nodes.get(id),
    timer: () => timer(),
    fire: name => { for (const fn of windowListeners[name] || []) fn({}); },
    fireDocument: name => { for (const fn of documentListeners[name] || []) fn({}); },
    click(id) { const node = nodes.get(id); if (!node.disabled) node.onclick(); return !node.disabled; },
  };
}
const status = (configured, providers = [provider('fake-provider', 'Test provider')]) => ({ status: { configured, active: configured, providers } });

test('Cancel is disabled once the connection is being saved, and comes back if saving fails', async () => {
  let finishConfirm;
  const p = page((action, values, reply) => {
    if (action === 'status') reply(status(false));
    if (action === 'provider') reply({ vaults: [] });
    if (action === 'create') reply({ recoveryKey: Buffer.alloc(32, 7).toString('base64') });
    if (action === 'confirm') finishConfirm = reply;
    if (action === 'cancel') reply(status(false));
  });
  await tick();
  p.click('select-provider'); await tick();
  p.click('create'); await tick();
  assert.equal(p.$('recovery').hidden, false);
  assert.equal(p.$('cancel').disabled, false, 'cancel works while the key is shown');
  p.$('saved-key').checked = true; p.$('saved-key').onchange();
  p.click('confirm-key');
  assert.equal(p.$('cancel').disabled, true, 'cancel is disabled while installing');
  assert.equal(p.click('cancel'), false);
  p.$('cancel').onclick(); // even a scripted click sends nothing
  await tick();
  assert.ok(!p.calls.some(call => call.action === 'cancel'));
  finishConfirm({ error: 'Native sync is unavailable.' });
  await tick();
  assert.equal(p.$('cancel').disabled, false);
  assert.equal(p.$('error').textContent, 'Native sync is unavailable.');
});

test('the provider picker picks up a newly installed provider without reloading, keeping the choice', async () => {
  let providers = [];
  const p = page((action, _values, reply) => { if (action === 'status') reply(status(false, providers)); });
  await tick();
  assert.equal(p.$('no-providers').hidden, false);
  assert.equal(p.$('select-provider').hidden, true);
  providers = [provider('first', 'First provider')];
  p.timer(); await tick();
  assert.equal(p.$('no-providers').hidden, true);
  assert.equal(p.$('select-provider').hidden, false);
  assert.deepEqual(p.$('provider').children.map(option => option.value), ['first']);
  assert.ok(p.calls.filter(call => call.action === 'status').slice(1).every(call => !call.disabledDuring), 'a background refresh never disables controls');

  providers = [provider('first', 'First provider'), provider('second', 'Second provider')];
  p.$('provider').value = 'first';
  p.fire('focus'); await tick();
  assert.deepEqual(p.$('provider').children.map(option => option.value), ['first', 'second']);
  assert.equal(p.$('provider').value, 'first', 'the chosen provider stays chosen');
  providers = [provider('third', 'Third provider')];
  p.fireDocument('visibilitychange'); await tick();
  assert.deepEqual(p.$('provider').children.map(option => option.value), ['third']);
});

test('a vault name over the broker limit of 128 UTF-8 bytes is refused with a name message', async () => {
  const p = page((action, values, reply) => {
    if (action === 'status') reply(status(false));
    if (action === 'provider') reply({ vaults: [] });
    if (action === 'create') reply({ recoveryKey: Buffer.alloc(32, 7).toString('base64') });
  });
  await tick();
  p.click('select-provider'); await tick();
  const long = '漢'.repeat(43); // 43 characters, 129 bytes
  assert.ok(long.length <= Number(html.match(/id="vault-name" maxlength="(\d+)"/)[1]));
  p.$('vault-name').value = long;
  p.click('create'); await tick();
  assert.ok(!p.calls.some(call => call.action === 'create'), 'nothing reaches the provider');
  assert.equal(p.$('error').hidden, false);
  assert.match(p.$('error').textContent, /Vault names can be up to 128 bytes, and this one is 129/);
  p.$('vault-name').value = '漢'.repeat(42) + 'ab'; // exactly 128 bytes
  p.click('create'); await tick();
  assert.equal(p.calls.filter(call => call.action === 'create').length, 1);
});
