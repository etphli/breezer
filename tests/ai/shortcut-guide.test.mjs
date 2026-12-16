import test from 'node:test';
import assert from 'node:assert/strict';
import { keyLabel, matches, shortcuts } from '../../features/ai/extension/shortcut-guide.js';

test('compares live commands with other assignments, saved slots and sidebar controls', () => {
  const rows = shortcuts([
    { name: 'one', description: 'First', shortcut: '⌘2' },
    { name: 'two', description: 'Second', shortcut: 'Command+2' },
    { name: 'three', description: 'Third', shortcut: 'Down+Option' },
    { name: 'space-1', description: 'Switch to space 1', shortcut: 'MacCtrl+1' },
    { name: 'off', description: 'Disabled', shortcut: '' },
    { name: 'off2', description: 'Disabled too' },
  ], true);
  assert.deepEqual(rows[0].conflicts, ['Second', 'Open saved slot 2']);
  assert.deepEqual(rows[2].conflicts, ['Move item down']);
  assert.deepEqual(rows[3].conflicts, []);
  assert.equal(rows.filter(row => matches(row, 'cmd 2', 'conflicts')).length, 3);
  assert.equal(rows.filter(row => matches(row, '⌘2', 'all')).length, 3);
  assert.equal(rows.filter(row => matches(row, 'disabled', 'unassigned')).length, 2);
  assert.equal(rows.filter(row => matches(row, 'Disabled', 'conflicts')).length, 0);
  assert.equal(keyLabel('Alt', true), '⌥ Option');
});

test('Windows uses Control for slots, preserves Shift for spaces and uses the native assistant chord', () => {
  const rows = shortcuts([{ name: 'space-1', shortcut: 'Ctrl+Shift+1' }], false);
  assert.deepEqual(rows[0].conflicts, []);
  assert.deepEqual(rows.filter(row => matches(row, 'ctrl+1', 'all')).map(row => row.label), ['Open saved slot 1']);
  assert.equal(rows.find(row => matches(row, 'control+8', 'all')).label, 'Open saved slot 8');
  assert.equal(rows.find(row => matches(row, 'shift ctrl k', 'all')).label, 'Toggle Breezer AI');
  assert.equal(rows.some(row => row.keys.includes('Cmd')), false);
  assert.equal(keyLabel('Ctrl', false), 'Ctrl');
});
