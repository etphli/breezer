import { compilePattern, groupTargets, isGroupTarget, resolveRoute, ROUTING_KEY, shadowedRules } from './link-routing.js';
import { WorkspaceStore, STORE_KEY, normalizeStore } from './workspace-store.js';

const $ = selector => document.querySelector(selector);
const list = $('#rules');
const fallback = $('#otherwise');
const status = $('#status');
const output = $('output');
const storage = chrome.storage;
const workspace = new WorkspaceStore({ storage });
let spaces;
let targets;
let groups = new Map();
let refreshId = 0;
let noteId = 0;

function groupLabel(target) {
  const name = target.slice(6);
  if (!groups.has(target)) return 'Unavailable group · ' + name;
  if (groups.get(target) === null) return 'Duplicate group name · ' + name;
  return 'Tab group · ' + name;
}

function destinations(select, value = 'tab') {
  for (const [id, name] of targets) select.add(new Option(name, id));
  for (const [key, id] of groups) {
    const option = new Option(groupLabel(key), key);
    option.disabled = id === null;
    select.add(option);
  }
  if (!targets.has(value) && !groups.has(value)) {
    select.add(new Option(isGroupTarget(value) ? groupLabel(value) : 'Unavailable space', value));
  }
  select.value = value;
}

function clearResult() {
  output.value = '';
  $('.match')?.classList.remove('match');
}

const currentRules = () => [...list.children].map(row => ({
  pattern: row.querySelector('input').value.trim(), source: row.querySelector('.source').value,
}));

// Flag rules that an earlier rule always beats, such as anything after a
// catch-all for the same source. They stay saved but never take effect.
function updateNotes() {
  const shadowed = shadowedRules(currentRules());
  [...list.children].forEach((row, i) => {
    const note = row.querySelector('.note');
    note.hidden = shadowed[i] < 0;
    note.textContent = note.hidden ? '' : 'Never used: rule ' + (shadowed[i] + 1) + ' always matches first.';
  });
}

function changed() {
  clearResult();
  updateNotes();
  status.textContent = 'Unsaved changes';
  $('#save').disabled = false;
}

function updateOrder() {
  [...list.children].forEach((row, i) => {
    row.setAttribute('aria-label', 'Rule ' + (i + 1));
    const [up, down] = row.querySelectorAll('button');
    up.disabled = i === 0;
    down.disabled = i === list.children.length - 1;
  });
  updateNotes();
}

function addRule(rule = {}) {
  const row = $('template').content.firstElementChild.cloneNode(true);
  const input = row.querySelector('input');
  input.value = rule.pattern || '';
  input.oninput = () => input.setCustomValidity('');
  input.setAttribute('aria-describedby', (row.querySelector('.note').id = 'note-' + ++noteId));
  row.querySelector('.source').value = rule.source || '';
  destinations(row.querySelector('.target'), rule.target);
  const [up, down, remove] = row.querySelectorAll('button');
  function move(before) {
    list.insertBefore(row, before);
    updateOrder();
    changed();
    input.focus();
  }
  up.onclick = () => move(row.previousElementSibling);
  down.onclick = () => move(row.nextElementSibling.nextElementSibling);
  remove.onclick = () => {
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    updateOrder();
    changed();
    (next?.querySelector('input') || $('#add')).focus();
  };
  list.append(row);
  return input;
}

function readEditor() {
  const rules = [...list.children].map(row => {
    const input = row.querySelector('input');
    const pattern = input.value.trim();
    input.setCustomValidity(compilePattern(pattern) ? '' : 'Enter a host, *.domain, an HTTP or HTTPS prefix or * for every link.');
    return { pattern, source: row.querySelector('.source').value, target: row.querySelector('.target').value };
  });
  return $('#editor').reportValidity() ? { rules, fallback: fallback.value } : null;
}

function setSpaces(next) {
  spaces = next;
  targets = new Map([['tab', 'New tab'], ['window', 'New window'], ['popup', 'Compact popup'],
    ...spaces.map(space => ['space:' + space.id, 'Space · ' + space.name])]);
}

function refreshDestinations() {
  for (const select of document.querySelectorAll('.target, #otherwise')) {
    const value = select.value;
    select.replaceChildren();
    destinations(select, value);
  }
  clearResult();
}

async function refreshGroups() {
  const id = ++refreshId;
  const next = await chrome.windows.getCurrent().then(win => groupTargets(chrome, win)).catch(() => new Map());
  if (id !== refreshId) return false;
  if (next.size === groups.size && [...next].every(([key, value]) => groups.get(key) === value)) return true;
  groups = next;
  refreshDestinations();
  return true;
}

async function init() {
  const config = (await storage.local.get(ROUTING_KEY))[ROUTING_KEY];
  setSpaces((await workspace.readStore()).spaces);
  storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORE_KEY]) return;
    setSpaces(normalizeStore(changes[STORE_KEY].newValue).spaces);
    refreshDestinations();
  });
  destinations(fallback, config?.fallback);
  if (Array.isArray(config?.rules)) config.rules.forEach(addRule);
  updateOrder();
  if (chrome.tabGroups?.query) {
    for (const event of ['onCreated', 'onUpdated', 'onRemoved', 'onMoved']) {
      chrome.tabGroups[event]?.addListener(refreshGroups);
    }
    window.addEventListener('focus', refreshGroups);
    await refreshGroups();
  }
  $('#save').disabled = true;
  $('#add').onclick = () => {
    addRule().focus();
    updateOrder();
    changed();
  };
  $('#editor').oninput = changed;
  $('#editor').onsubmit = async event => {
    event.preventDefault();
    const config = readEditor();
    if (!config) return;
    $('#save').disabled = true;
    try {
      await storage.local.set({ [ROUTING_KEY]: config });
      if ($('#save').disabled) status.textContent = 'Saved on this device';
    } catch {
      status.textContent = 'Couldn’t save. Try again.';
      $('#save').disabled = false;
    }
  };
  $('#tester').oninput = clearResult;
  $('#tester').onsubmit = async event => {
    event.preventDefault();
    clearResult();
    if (chrome.tabGroups?.query && !await refreshGroups()) return;
    const config = readEditor();
    if (!config) return;
    const route = resolveRoute($('.test input').value, config, spaces, $('.test select').value);
    if (!route) {
      output.value = 'Enter an HTTP or HTTPS link without sign-in details.';
      return;
    }
    const { index, target, overlaps, unavailable } = route;
    (list.children[index] || $('#fallback')).classList.add('match');
    let label = targets.get(target);
    if (isGroupTarget(target)) {
      label = groupLabel(target);
      if (groups.get(target) == null) label += ' — link won’t open';
    }
    const notes = [];
    if (unavailable >= 0) notes.push('Rule ' + (unavailable + 1) + ' matched, but its space is unavailable');
    if (overlaps.length) {
      notes.push('Also matches rule' + (overlaps.length > 1 ? 's ' : ' ') + overlaps.map(i => i + 1).join(', ')
        + ', which ' + (overlaps.length > 1 ? 'are' : 'is') + ' skipped');
    }
    output.value = (index < 0 ? 'Fallback' : 'Rule ' + (index + 1)) + ' → ' + label
      + notes.map(note => '. ' + note).join('') + (notes.length ? '.' : '');
  };
}

init().catch(() => {
  status.textContent = 'Couldn’t load rules. Reload this page to try again.';
  document.querySelectorAll('button').forEach(button => button.disabled = true);
});
