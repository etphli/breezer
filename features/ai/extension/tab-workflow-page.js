import { readingAddress, workflowCsv } from './tab-workflow.js';

const tabs = chrome.tabs;
const byId = id => document.getElementById(id);
const source = byId('source');
const list = document.querySelector('ol');
const status = document.querySelector('[role=status]');
const steps = [];
const controlKey = 'breezerBrowserControlEnabled';
let enabled = false;
const permitted = async () => (await chrome.storage.local.get(controlKey))[controlKey] !== false;
let session;
let generation = 0;

function eligible(tab) {
  return tab && Number.isInteger(tab.id) && tab.id >= 0 && tab.incognito === false &&
    !tab.discarded && !tab.pendingUrl && tab.status === 'complete' && readingAddress(tab.url);
}

async function refresh() {
  if (!enabled) return;
  const request = ++generation;
  source.replaceChildren(new Option('Choose a tab', ''));
  byId('record').disabled = true;
  status.textContent = '';
  try {
    const choices = await tabs.query({ currentWindow: true, windowType: 'normal' });
    if (request !== generation) return;
    for (const tab of choices) {
      if (!eligible(tab)) continue;
      const option = new Option(`Tab ${tab.index + 1} · ${tab.url}`, tab.id);
      option.dataset.address = tab.url;
      option.dataset.window = tab.windowId;
      source.add(option);
    }
    if (source.length === 1) status.textContent = 'Open a supported page, then refresh tabs.';
  } catch {
    if (request === generation) status.textContent = 'Could not list tabs. Try refreshing.';
  }
}

function render() {
  const recording = session?.mode === 'record';
  byId('setup').hidden = !enabled || !!session || steps.length > 0;
  byId('review').hidden = !steps.length;
  byId('actions').hidden = !!session;
  byId('stop').hidden = !session;
  byId('stop').textContent = recording ? 'Stop recording' : 'Stop replay';
  byId('replay').hidden = recording || !steps.length;
  const next = session?.next ?? 0;
  byId('open').disabled = !!session?.busy;
  byId('open').textContent = next ? `Confirm and open address ${next + 1}` : 'Confirm and open first address';
  list.replaceChildren(...steps.map((address, i) => {
    const item = document.createElement('li');
    item.textContent = address;
    if (!recording && i === next) item.className = 'match';
    return item;
  }));
}

function stop(message) {
  generation++;
  clearTimeout(session?.timeout);
  session = null;
  tabs.onUpdated.removeListener(updated);
  tabs.onRemoved.removeListener(interrupted);
  tabs.onDetached.removeListener(interrupted);
  tabs.onReplaced.removeListener(replaced);
  status.textContent = message;
  render();
}

function watch(mode, id, windowId) {
  generation++;
  session = { mode, id, windowId, next: 0, busy: false };
  tabs.onUpdated.addListener(updated);
  tabs.onRemoved.addListener(interrupted);
  tabs.onDetached.addListener(interrupted);
  tabs.onReplaced.addListener(replaced);
  return session;
}

function interrupted(id) {
  if (session && session.id === id) stop('Stopped because the tab closed, moved or changed.');
}
function replaced(_, removedId) { interrupted(removedId); }

function append(address) {
  if (!address) {
    status.textContent = 'Recording continues. Skipped an unsupported address.';
    return;
  }
  if (address !== steps.at(-1)) steps.push(address);
  if (steps.length === 50) return stop('Recording stopped at 50 addresses.');
  status.textContent = 'Recording the selected tab. Return here to stop.';
  render();
}

function updated(id, change, tab) {
  if (!session || session.id !== id) return;
  if (tab.incognito !== false || tab.discarded || tab.windowId !== session.windowId) return interrupted(id);
  if (session.mode === 'record') {
    if (change.status === 'complete' || (change.url && tab.status === 'complete')) append(eligible(tab));
    return;
  }
  if ((change.url && change.url !== session.expected) ||
      (tab.pendingUrl && tab.pendingUrl !== session.expected) ||
      (!session.busy && change.status === 'loading')) return interrupted(id);
  if (change.status === 'complete') loaded(tab);
}

function loaded(tab) {
  if (!session?.busy || tab.id !== session.id) return;
  if (eligible(tab) !== session.expected || tab.windowId !== session.windowId) return interrupted(tab.id);
  clearTimeout(session.timeout);
  session.busy = false;
  session.next++;
  if (session.next === steps.length) return stop('Replay finished.');
  status.textContent = 'Address opened. Check the highlighted address to continue.';
  render();
}

async function openNext() {
  if (!enabled || !steps.length || session?.busy || session?.mode === 'record') return;
  const run = session ?? watch('replay');
  const address = readingAddress(steps[run.next]);
  if (!address) return stop('Unsupported address. Replay stopped.');
  run.busy = true;
  run.timeout = setTimeout(() => {
    if (session === run) stop('Replay stopped. The page took too long to load.');
  }, 30000);
  status.textContent = 'Waiting for the page to load…';
  render();
  try {
    if (!await permitted() || session !== run) {
      if (session === run) stop('Browser control is off.');
      return;
    }
    if (!run.next) {
      run.expected = address;
      const created = await tabs.create({ url: address, active: true });
      if (session !== run) return;
      run.id = created.id;
      run.windowId = created.windowId;
    } else {
      const current = await tabs.get(run.id);
      if (session !== run) return;
      if (eligible(current) !== run.expected || current.windowId !== run.windowId) return interrupted(run.id);
      run.expected = address;
      await tabs.update(run.id, { url: address, active: true });
    }
    if (session !== run || !run.busy) return;
    const tab = await tabs.get(run.id);
    if (session !== run || !run.busy) return;
    if (tab.pendingUrl && tab.pendingUrl !== address) return interrupted(run.id);
    if (tab.status === 'complete' && !tab.pendingUrl) loaded(tab);
  } catch {
    if (session === run) stop('Replay stopped. Could not open the address.');
  }
}

source.onchange = () => { byId('record').disabled = !source.value; };
byId('refresh').onclick = refresh;
byId('record').onclick = async () => {
  const option = source.selectedOptions[0];
  if (!enabled || session || !option?.value || steps.length) return;
  const request = ++generation;
  byId('record').disabled = true;
  try {
    if (!await permitted()) return stop('Browser control is off.');
    const tab = await tabs.get(Number(option.value));
    if (request !== generation || option !== source.selectedOptions[0]) return;
    if (eligible(tab) === option.dataset.address && String(tab.windowId) === option.dataset.window) {
      watch('record', tab.id, tab.windowId);
      source.replaceChildren();
      return append(tab.url);
    }
  } catch { /* The selected tab may have closed. */ }
  if (request === generation) status.textContent = 'Tab changed. Refresh tabs and choose again.';
};
byId('stop').onclick = () => stop(session?.mode === 'record' ? 'Recording stopped.' : 'Replay stopped.');
byId('open').onclick = openNext;
byId('clear').onclick = () => {
  steps.length = 0;
  stop('');
  refresh();
};
byId('export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([workflowCsv(steps)], { type: 'text/csv;charset=utf-8' }));
  link.download = 'breezer-tab-workflow.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
addEventListener('pagehide', () => {
  steps.length = 0;
  source.replaceChildren();
  stop('');
});
function setControl(value) {
  enabled = value;
  if (enabled) { render(); void refresh(); return; }
  steps.length = 0;
  source.replaceChildren();
  stop('Browser control is off. To use tab workflows, turn it on in Privacy settings.');
}
chrome.storage.local.onChanged.addListener(changes => {
  if (changes[controlKey]) setControl(changes[controlKey].newValue !== false);
});
addEventListener('pageshow', async () => {
  const revision = ++generation;
  const value = await permitted().catch(() => false);
  if (revision === generation) setControl(value);
});
