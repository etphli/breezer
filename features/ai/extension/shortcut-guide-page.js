import { DEFAULT_SLOTS, SLOT_KEY, slotOrder, swapSlot } from './numbered-slots.js';
import { assistantState } from './assistant-component.js';
import { PLATFORM } from './platform.js';
import { keyLabel, matches, shortcuts } from './shortcut-guide.js';

const mac = PLATFORM === 'mac';
const search = document.querySelector('input');
const filter = document.querySelector('select');
const status = document.querySelector('[role=status]');
const error = document.querySelector('#error');
let assigned = [], installed = false;
let rows = [];
let unavailable = false;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function renderRow(row) {
  const item = document.createElement('div');
  const action = element('dt', row.label);
  if (row.conflicts.length) action.append(element('small', 'Also used by ' + [...new Set(row.conflicts)].join(', ')));
  const binding = element('dd', row.keys.length ? '' : 'Unassigned');
  for (const key of row.keys) binding.append(element('kbd', keyLabel(key, mac)));
  item.append(action, binding);
  return item;
}

function render() {
  const visible = rows.filter(row => matches(row, search.value, filter.value));
  for (const section of document.querySelectorAll('section')) {
    const list = section.querySelector('dl');
    const items = visible.filter(row => row.group === section.id);
    list.replaceChildren(...items.map(renderRow));
    list.hidden = !items.length;
    section.hidden = !items.length && !(section.id === 'extension' && unavailable);
  }
  const count = visible.filter(row => row.conflicts.length).length;
  status.textContent = visible.length
    ? visible.length + (visible.length === 1 ? ' action' : ' actions') + (count ? ' · ' + count + ' with possible conflicts' : '')
    : 'No matching shortcuts. Try another key or change the filter.';
  if (unavailable) status.textContent += ' Current assignments unavailable. Return to this tab to retry.';
}

let request = 0;
async function refresh() {
  const current = ++request;
  let commands;
  try {
    commands = await chrome.commands.getAll();
  } catch {
    commands = [];
  }
  const state = await assistantState(chrome);
  if (current !== request) return;
  installed = Boolean(state);
  unavailable = !commands.length;
  assigned = commands;
  updateSlots();
}

const feedback = document.getElementById('slot-feedback');
const numbers = [...DEFAULT_SLOTS].map((number, index) => {
  const label = element('label', (mac ? '⌘' : 'Ctrl+') + number);
  const select = document.createElement('select');
  for (const slot of DEFAULT_SLOTS) select.add(new Option('Saved slot ' + slot, slot));
  select.addEventListener('change', () => {
    saveSlots(() => swapSlot(index, select.value));
  });
  label.append(select);
  document.getElementById('slots').append(label);
  return select;
});

function updateSlots() {
  const order = slotOrder();
  numbers.forEach((select, index) => { select.value = order[index]; });
  document.getElementById('reset-slots').disabled = order === DEFAULT_SLOTS;
  rows = shortcuts(assigned, mac, order, installed);
  render();
}

function saveSlots(change) {
  try {
    change();
    feedback.textContent = 'Slot order saved.';
  } catch {
    feedback.textContent = 'Couldn’t save the new order. Check storage access.';
  }
  updateSlots();
}

document.getElementById('reset-slots').addEventListener('click', () =>
  saveSlots(() => localStorage.removeItem(SLOT_KEY)));
window.addEventListener('storage', event => {
  if (event.key === SLOT_KEY || event.key === null) {
    feedback.textContent = '';
    updateSlots();
  }
});

function openSettings(id, url) {
  document.getElementById(id).addEventListener('click', async () => {
    error.hidden = true;
    try {
      await chrome.tabs.create({ url });
    } catch {
      error.textContent = 'Couldn’t open settings. Enter ' + url + ' in the address bar.';
      error.hidden = false;
    }
  });
}

openSettings('edit', 'chrome://extensions/shortcuts');
openSettings('native', 'chrome://settings/system/shortcuts');
search.placeholder = mac ? 'Find an action or shortcut, e.g. ⌘1' : 'Find an action or shortcut, e.g. Ctrl+1';
search.addEventListener('input', render);
filter.addEventListener('change', render);
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();
