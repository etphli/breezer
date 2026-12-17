import { APPEARANCE_REV_KEY } from './workspace-store.js';
import { appearanceKey, normalizeSidebarAppearance } from './sidebar-appearance.js';
import { checkReadAccess, planSidebarTheme, previewPreferences, readPreferences } from './file-preferences.js';

const undo = document.querySelector('#undo');
const undoKey = 'filePreferences.sidebarUndo.v1';
const choose = document.querySelector('#choose');
const watch = document.querySelector('#watch');
const stop = document.querySelector('#stop');
const apply = document.querySelector('#apply');
const name = document.querySelector('#name');
const status = document.querySelector('[role=status]');
const table = document.querySelector('.sheet');
const body = document.querySelector('tbody');
const bridge = globalThis.chrome?.breezerPrivate;
let handle;
let timer;
let revision = 0;
let selection = 0;
let preview;

function call(method, ...args) {
  return new Promise((resolve, reject) => {
    const result = bridge[method](...args, value => {
      const error = chrome.runtime?.lastError;
      if (error) reject(new Error(error.message));
      else resolve(value);
    });
    result?.then(resolve, reject);
  });
}

function report(message, error = false) {
  if (status.textContent !== message) status.textContent = message;
  status.classList.toggle('error', error);
}

function clearPreview() {
  preview = undefined;
  apply.disabled = true;
  body.replaceChildren();
  table.hidden = true;
}

function disconnect() {
  ++selection;
  ++revision;
  clearTimeout(timer);
  handle = undefined;
  name.textContent = '';
  watch.checked = false;
  watch.disabled = stop.disabled = true;
  clearPreview();
  report('Stopped reading the file. Applied settings are unchanged.');
}

function render(rows) {
  body.replaceChildren();
  for (const values of rows) {
    const row = body.insertRow();
    for (const [index, value] of values.entries()) {
      const cell = document.createElement(index ? 'td' : 'th');
      cell.textContent = String(value);
      if (index && values[0].endsWith(' colors')) {
        const swatches = document.createElement('div');
        swatches.className = 'swatches';
        for (const color of value.split(' ')) {
          const sample = document.createElement('span');
          sample.style.backgroundColor = color;
          swatches.append(sample);
        }
        cell.prepend(swatches);
      }
      row.append(cell);
    }
  }
  table.hidden = apply.disabled = !rows.length;
}

async function sidebarState() {
  const saved = await chrome.storage.local.get([appearanceKey, undoKey]);
  return { saved: saved[appearanceKey], rollback: saved[undoKey] };
}

async function review(patch, current) {
  const { sidebarTheme, ...native } = patch;
  const rows = previewPreferences(native, current);
  const updates = Object.fromEntries(rows.map(([key, , value]) => [key, value]));
  let sidebar;
  if (sidebarTheme) {
    const { saved, rollback } = await sidebarState();
    sidebar = planSidebarTheme(sidebarTheme, saved, rollback);
    rows.push(...sidebar.rows);
  }
  const snapshot = JSON.stringify([patch, rows, 'theme' in patch && current.nativeDefaultTheme,
    sidebar?.current, sidebar?.before]);
  return { rows, updates, sidebar, snapshot };
}

function busy(value) {
  choose.disabled = value || !available;
  undo.disabled = value || undo.hidden;
  watch.disabled = stop.disabled = value || !handle;
  if (value) apply.disabled = true;
}

async function refresh(save = false) {
  clearTimeout(timer);
  const token = ++revision;
  if (save) busy(true);
  let nativeSaved = false;
  try {
    const patch = await readPreferences(handle);
    if (token !== revision) return;
    let current = await call('getAppearance');
    let plan = await review(patch, current);
    if (token !== revision) return;
    if (save && preview === plan.snapshot && plan.rows.length) {
      await checkReadAccess(handle);
      if (token !== revision) return;
      if (Object.keys(plan.updates).length) {
        current = await call('setAppearance', plan.updates);
        nativeSaved = true;
        await chrome.storage.local.set({ [APPEARANCE_REV_KEY]: Date.now() }).catch(() => {});
      }
      if (token !== revision) return;
      if (plan.sidebar?.rows.length) {
        // Native settings and extension storage are separate. Recheck the
        // sidebar after any native write before committing the reviewed slot.
        const { before, after } = plan.sidebar;
        const latest = await review(patch, current);
        if (token !== revision) return;
        if (JSON.stringify(latest.sidebar) === JSON.stringify(plan.sidebar)) {
          await chrome.storage.local.set({ [appearanceKey]: after, [undoKey]: { before, after } });
          undo.hidden = false;
        }
      }
      plan = await review(patch, current);
      if (token !== revision) return;
      report(plan.rows.length ? 'Some settings differ after saving. Review the preview.' : 'Changes applied.', !!plan.rows.length);
    } else if (save || preview !== plan.snapshot) {
      report(!plan.rows.length ? 'Your settings already match.' : preview
        ? 'The file or browser settings changed. Review the updated preview before applying.'
        : 'Review the changes before applying.');
    } else return;
    preview = plan.snapshot;
    render(plan.rows);
  } catch (error) {
    if (token !== revision) return;
    if (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(error.name)) {
      disconnect();
      busy(false);
      report('File access ended. Choose the file again to resume.', true);
      return;
    }
    clearPreview();
    report((nativeSaved ? 'Browser settings saved. ' : '') +
      (error.message || 'Could not read preferences. Choose the file again.'), true);
  } finally {
    if (token === revision) {
      busy(false);
      if (watch.checked) timer = setTimeout(refresh, 2000);
    }
  }
}

undo.onclick = async () => {
  disconnect();
  busy(true);
  try {
    const { saved, rollback } = await sidebarState();
    if (!rollback || JSON.stringify(normalizeSidebarAppearance(saved)) !==
        JSON.stringify(normalizeSidebarAppearance(rollback.after))) {
      report('Sidebar settings changed since import. Your edits were kept.', true);
    } else {
      await chrome.storage.local.set({ [appearanceKey]: normalizeSidebarAppearance(rollback.before), [undoKey]: null });
      report('Previous sidebar restored. Other browser settings are unchanged.');
    }
    undo.hidden = true;
  } catch {
    report('Could not restore the sidebar. Try again.', true);
  } finally {
    busy(false);
  }
};

choose.onclick = async () => {
  const token = ++selection;
  try {
    const [selected] = await window.showOpenFilePicker({
      multiple: false, excludeAcceptAllOption: true,
      types: [{ description: 'JSON preferences', accept: { 'application/json': ['.json'] } }],
    });
    if (token !== selection) return;
    disconnect();
    handle = selected;
    name.textContent = handle.name;
    stop.disabled = false;
    report('Reading preferences…');
    await refresh();
  } catch (error) {
    if (error.name !== 'AbortError' && token === selection) report('Could not open the file. Choose it again.', true);
  }
};
watch.onchange = () => {
  if (watch.checked) void refresh();
  else {
    ++revision;
    clearTimeout(timer);
  }
};
stop.onclick = disconnect;
apply.onclick = () => refresh(true);
const available = window.showOpenFilePicker && bridge?.getAppearance && bridge?.setAppearance;
window.addEventListener('pagehide', () => {
  disconnect();
  choose.disabled = !available;
});
watch.checked = false;
choose.disabled = !available;
if (!available) {
  report('File preferences are unavailable in this browser.', true);
}
if (globalThis.chrome?.storage?.local) {
  sidebarState().then(({ rollback }) => {
    if (rollback) undo.hidden = undo.disabled = false;
  }).catch(() => report('Could not check sidebar undo history.', true));
}
