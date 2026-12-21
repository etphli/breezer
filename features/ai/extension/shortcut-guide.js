const aliases = {
  command: 'Cmd', cmd: 'Cmd', meta: 'Cmd', '⌘': 'Cmd',
  control: 'Ctrl', macctrl: 'Ctrl', ctrl: 'Ctrl', '⌃': 'Ctrl',
  alt: 'Alt', option: 'Alt', opt: 'Alt', '⌥': 'Alt',
  shift: 'Shift', '⇧': 'Shift', comma: ',', period: '.',
  arrowup: 'Up', arrowdown: 'Down', '↑': 'Up', '↓': 'Down',
  arrowleft: 'Left', arrowright: 'Right', '←': 'Left', '→': 'Right',
};

export function keys(value) {
  return value.replace(/[⌘⌃⌥⇧]/g, ' $& ').split(/[+\s]+/).filter(Boolean).map(key =>
    Object.hasOwn(aliases, key.toLowerCase()) ? aliases[key.toLowerCase()] : key.toUpperCase());
}

export function keyLabel(key, mac) {
  const arrows = { Up: '↑', Down: '↓', Left: '←', Right: '→' };
  const modifiers = { Cmd: '⌘ Command', Ctrl: '⌃ Control', Alt: '⌥ Option', Shift: '⇧ Shift' };
  return arrows[key] || (mac && modifiers[key]) || (key.length > 1 ? key[0] + key.slice(1).toLowerCase() : key);
}

export function shortcuts(commands, mac, order = '12345678', assistant = true) {
  const main = mac ? 'Cmd' : 'Ctrl';
  const rows = [];
  function add(group, label, binding, action = label) {
    rows.push({ group, label, action, keys: keys(binding), conflicts: [] });
  }
  for (const command of commands) {
    if (!assistant && ['toggle-breezer-ai', '_execute_action'].includes(command.name)) continue;
    add('extension', command.description || (command.name === '_execute_action' ? 'Ask Breezer' : command.name),
      command.shortcut || '', command.name);
  }
  add('browser', 'New tab', main + '+T');
  add('browser', 'Close tab', main + '+W');
  add('browser', 'Focus the address bar', main + '+L');
  if (assistant) add('browser', 'Toggle Breezer AI', mac ? 'Cmd+K' : 'Ctrl+Shift+K', 'toggle-breezer-ai');
  if (mac) add('browser', 'Open Settings', 'Cmd+,');
  for (let n = 1; n <= 8; n++) add('browser', 'Open saved slot ' + order[n - 1], main + '+' + n);
  add('browser', 'Select the last tab', main + '+9');
  add('browser', 'Open a Peek preview in a tab', 'Alt+Shift+Enter');
  add('sidebar', 'Switch profile', 'Alt+Shift+P');
  add('sidebar', 'Open Network panel on localhost', 'Alt+Shift+N');
  add('sidebar', 'Next tab · hold for switcher', 'Alt+Shift+J');
  add('sidebar', 'Previous tab · hold for switcher', 'Alt+Shift+K');
  for (let n = 1; n <= 9; n++) add('sidebar', 'Switch to profile ' + n, 'Alt+Shift+' + n);
  add('sidebar', 'Previous profile', 'Alt+Shift+[');
  add('sidebar', 'Next profile', 'Alt+Shift+]');
  add('sidebar', 'Undo sidebar change', main + '+Z');
  add('sidebar', 'Redo sidebar change', main + '+Shift+Z');
  add('sidebar', 'Move item up', 'Alt+Up');
  add('sidebar', 'Move item down', 'Alt+Down');
  add('sidebar', 'Expand folder', 'Right');
  add('sidebar', 'Collapse folder', 'Left');
  add('sidebar', 'Open selection', 'Enter');
  add('sidebar', 'Close selection', 'Backspace');
  add('sidebar', 'Rename selection', 'F2');
  add('sidebar', 'Open context menu', 'Shift+F10');
  if (mac) {
    for (let n = 1; n <= 9; n++) add('sidebar', 'Switch to space ' + n, 'Ctrl+' + n, 'space-' + n);
  }

  // Compare before filtering so a hidden action can still explain a collision.
  const bindings = new Map();
  for (const row of rows) {
    if (!row.keys.length) continue;
    const chord = [...row.keys].sort().join('+');
    const previous = bindings.get(chord) || [];
    for (const other of previous) {
      if (other.action === row.action) continue;
      row.conflicts.push(other.label);
      other.conflicts.push(row.label);
    }
    previous.push(row);
    bindings.set(chord, previous);
  }
  return rows;
}

export function matches(row, query, mode) {
  if (mode === 'unassigned' && row.keys.length) return false;
  if (mode === 'conflicts' && !row.conflicts.length) return false;
  const term = query.trim().toLowerCase();
  if (!term || row.label.toLowerCase().includes(term)) return true;
  const chord = keys(term);
  if (chord.length > 1 && chord.length !== row.keys.length) return false;
  return chord.length > 0 && chord.every(key => row.keys.includes(key));
}
