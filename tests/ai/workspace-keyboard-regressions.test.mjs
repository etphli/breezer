// Keyboard reachability in the sidebar, driven through the production workspace.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { harness } from './workspace-activation-harness.mjs';
import { seed } from './workspace-browser-fixture.mjs';

const source = await readFile(process.env.SIDEBAR_SOURCE || new URL('../../features/ai/extension/workspace.js', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

// The harness DOM models drawing; menus also need these few element methods.
async function sidebar(fixture = seed()) {
  const h = await harness(source, undefined, { fixture });
  const proto = Object.getPrototypeOf(h.nodes.get('menu'));
  proto.removeAttribute ??= function (name) { delete this.attrs[name]; };
  proto.hasAttribute ??= function (name) { return name in this.attrs; };
  proto.getBoundingClientRect ??= function () { return { top: 0, left: 0, right: 240, bottom: 20, width: 240, height: 20 }; };
  const menu = h.nodes.get('menu');
  const row = (key) => [...h.nodes.get('pinned').querySelectorAll('[role="treeitem"]'), ...h.nodes.get('today').querySelectorAll('[role="treeitem"]')].find((node) => node.dataset.key === key);
  const items = () => menu.children.filter((node) => node.attrs.role === 'menuitem');
  return { h, menu, row, items, labels: () => items().map((node) => node.textContent) };
}

test('the keyboard context menu offers Mute and Unmute for a tab playing sound or muted', async () => {
  const fixture = seed();
  fixture.tabs.find((tab) => tab.id === 3).audible = true;
  const s = await sidebar(fixture);
  const row = s.row('t:3');
  assert.equal(row.querySelector('.row-sound').getAttribute('aria-label'), 'Mute tab');
  s.h.context.openItemMenu(s.h.context.itemFromNode(row), row.getBoundingClientRect());
  assert.ok(s.labels().includes('Mute tab'), JSON.stringify(s.labels()));
  s.items().find((node) => node.textContent === 'Mute tab').dispatch('click');
  await settle();
  assert.equal(s.h.browserTabs.find((tab) => tab.id === 3).muted, true, 'reuses the sound button toggle');

  // A muted tab offers Unmute; a silent tab offers neither.
  s.h.state.tabs.get(3).mutedInfo = { muted: true };
  s.h.context.openItemMenu(s.h.context.itemFromNode(row), row.getBoundingClientRect());
  assert.ok(s.labels().includes('Unmute tab'));
  s.items().find((node) => node.textContent === 'Unmute tab').dispatch('click');
  await settle();
  assert.equal(s.h.browserTabs.find((tab) => tab.id === 3).muted, false);
  const silent = s.h.nodes.get('today').querySelectorAll('[role="treeitem"]').find((node) => node.dataset.key?.startsWith('t:') && node.dataset.key !== 't:3');
  s.h.context.openItemMenu(s.h.context.itemFromNode(silent), silent.getBoundingClientRect());
  assert.ok(!s.labels().some((label) => /mute/i.test(label)), JSON.stringify(s.labels()));
});

test('tabbing out of the space editor closes it so sidebar keys work again, keeping the new focus', async () => {
  const s = await sidebar();
  const space = s.h.state.store.spaces.find((item) => item.id === s.h.state.activeSpaceId);
  const anchor = s.h.nodes.get('spaces');
  s.h.context.openSpaceEditor(anchor, space);
  assert.equal(s.menu.hidden, false);
  assert.ok(s.h.state.renaming);
  const input = s.menu.querySelector('.space-editor-name');
  const button = s.menu.querySelector('.menu-apply');

  // Moving within the editor, or leaving the window, keeps it open.
  s.menu.dispatch('focusout', { target: input, relatedTarget: button });
  s.menu.dispatch('focusout', { target: button, relatedTarget: null });
  assert.equal(s.menu.hidden, false);

  const row = s.h.nodes.get('today').querySelectorAll('[role="treeitem"]')[0];
  const anchorFocus = anchor.focusCalls || 0;
  s.menu.dispatch('focusout', { target: button, relatedTarget: row });
  assert.equal(s.menu.hidden, true, 'the editor closes');
  assert.equal(s.h.state.renaming, null, 'arrow-key navigation is no longer blocked');
  assert.equal(anchor.focusCalls || 0, anchorFocus, 'focus is not pulled back to the space button');
  assert.equal(space.name, s.h.state.store.spaces.find((item) => item.id === space.id).name, 'nothing is saved');
});
