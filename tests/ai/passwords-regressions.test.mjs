// The Windows build omits chrome://settings/passkeys, so Settings must not offer it there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const extension = new URL('../../features/ai/extension/', import.meta.url);

// Just enough DOM for mountPasswords.
function fakeDocument() {
  const doc = {
    createElement(tag) {
      const element = {
        tagName: tag.toUpperCase(), ownerDocument: doc, textContent: '', className: '', dataset: {}, attributes: {}, children: [], hidden: false,
        setAttribute(name, value) { this.attributes[name] = String(value); },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; },
        addEventListener() {}, remove() {}, focus() {},
        querySelector() { return null; },
      };
      return element;
    },
  };
  return doc;
}
const all = node => [node, ...(node.children || []).flatMap(all)];

async function mountOn(platform) {
  const folder = await mkdtemp(join(tmpdir(), 'breezer-passwords-'));
  try {
    const platformSource = (await readFile(new URL('platform.js', extension), 'utf8')).replace("PLATFORM = 'mac'", `PLATFORM = '${platform}'`);
    assert.match(platformSource, new RegExp(`PLATFORM = '${platform}'`));
    await writeFile(join(folder, 'platform.js'), platformSource);
    await writeFile(join(folder, 'passwords.js'), await readFile(new URL('passwords.js', extension), 'utf8'));
    const { mountPasswords } = await import(pathToFileURL(join(folder, 'passwords.js')).href);
    const container = fakeDocument().createElement('div');
    mountPasswords({ container, api: { tabs: { create: async () => ({}) } } });
    return all(container);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test('Windows Settings hide the Passkeys row; Mac keeps it', async () => {
  const windows = await mountOn('windows');
  assert.equal(windows.some(node => node.dataset?.passwordAction === 'passkeys'), false);
  assert.equal(windows.some(node => node.textContent === 'Passkeys'), false);
  assert.ok(windows.some(node => node.dataset?.passwordAction === 'manager'));
  const mac = await mountOn('mac');
  assert.ok(mac.some(node => node.dataset?.passwordAction === 'passkeys'));
});
