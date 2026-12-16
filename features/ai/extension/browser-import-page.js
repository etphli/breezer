import { WorkspaceStore } from './workspace-store.js';
import { parseExport, planImport, saveImport } from './browser-import.js';

const workspace = new WorkspaceStore({ storage: chrome.storage });
const fields = document.querySelector('fieldset');
const file = document.querySelector('#file');
const space = document.querySelector('#space');
const folders = document.querySelector('#folders');
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
let store, source, plan;

const quantity = (count, noun) => count + ' ' + noun + (count === 1 ? '' : 's');

function reset() {
  plan = null;
  button.disabled = true;
  folders.replaceChildren();
  folders.parentElement.hidden = true;
  status.textContent = '';
}

function preview() {
  reset();
  if (!source) return;
  const target = store.spaces.find(item => item.id === space.value);
  plan = planImport(target, source);
  for (const folder of plan.folders) {
    const details = document.createElement('details');
    details.open = !folders.childElementCount;
    const heading = document.createElement('summary');
    heading.textContent = folder.name + ' (' + folder.entries.length + ')';
    const list = document.createElement('ol');
    for (const entry of folder.entries) {
      const row = document.createElement('li');
      row.textContent = entry.title;
      const url = document.createElement('small');
      url.textContent = entry.url;
      row.append(url);
      list.append(row);
    }
    details.append(heading, list);
    folders.append(details);
  }
  folders.parentElement.hidden = !plan.count;
  button.disabled = !plan.count;
  status.textContent = (plan.count ? `${quantity(plan.count, 'new link')} for ${target.name}.` : 'No new links.') +
    ` Skipped ${quantity(plan.duplicates, 'duplicate')} and ${quantity(plan.skipped, 'unsupported link')}.`;
}

async function load() {
  fields.disabled = true;
  try {
    store = await workspace.readStore();
    const previous = space.value;
    space.replaceChildren(...store.spaces.map(item => new Option(item.name, item.id)));
    if (store.spaces.some(item => item.id === previous)) space.value = previous;
    preview();
    fields.disabled = false;
  } catch {
    status.textContent = 'Couldn’t read your spaces. Reload to try again.';
  }
}

space.addEventListener('change', preview);
file.addEventListener('change', async () => {
  source = null;
  reset();
  if (!file.files.length) return;
  fields.disabled = true;
  try {
    source = await parseExport(file.files[0]);
    preview();
  } catch (error) {
    status.textContent = error.message;
    file.value = '';
  } finally {
    fields.disabled = false;
  }
});

button.addEventListener('click', async () => {
  if (fields.disabled || !plan?.count) return;
  fields.disabled = true;
  try {
    const saved = await workspace.update(latest => {
      if (latest.rev !== store.rev) return false;
      saveImport(latest, space.value, plan);
      return true;
    });
    if (!saved) {
      await load();
      if (!fields.disabled) status.textContent = 'Your spaces changed. Review the destination and preview again. ' + status.textContent;
      return;
    }
    const count = plan.count;
    source = null;
    file.value = '';
    await load();
    if (!fields.disabled) status.textContent = `Imported ${quantity(count, 'link')} into ${space.selectedOptions[0].textContent}.`;
  } catch {
    fields.disabled = false;
    status.textContent = 'Couldn’t save these folders. Check your available storage and try again.';
  }
});

load();
