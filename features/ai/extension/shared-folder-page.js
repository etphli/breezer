import { WorkspaceStore } from './workspace-store.js';
import { appendReviewed, unchanged, planAppend, mergeFolder, pinnedFolders, planMerge, readFolder, reviewFolder } from './shared-folder.js';

const workspace = new WorkspaceStore({ storage: chrome.storage });
const $ = selector => document.querySelector(selector);
const outgoing = $('#outgoing');
const incoming = $('#incoming');
const folder = $('#folder');
const file = $('#file');
const space = $('#space');
const target = $('#target');
const save = $('#outgoing button');
const add = $('#add');
const saveStatus = $('#outgoing [role=status]');
const importStatus = $('#incoming [role=status]');
const connection = $('#connection');
const status = $('#connection [role=status]');
const append = $('#append');
let store, snapshot, source, linked, proposal, timer;
connection.hidden = !window.showOpenFilePicker;

function resetReview() {
  source = proposal = null;
  $('#publish').hidden = true;
  file.value = '';
  $('#destination').hidden = true;
  $('#import-list').replaceChildren();
  $('#publish-list').replaceChildren();
  importStatus.textContent = '';
}

function stale(message = 'The file changed. Check for changes to review it again.') {
  clearTimeout(timer);
  resetReview();
  status.textContent = message;
}

// Read metadata only. Full contents are checked again before either action.
function scheduleCheck() {
  clearTimeout(timer);
  if (!linked || !source || document.hidden) return;
  const current = linked;
  timer = setTimeout(async () => {
    if (document.hidden || current !== linked || !source) return;
    if (!incoming.disabled) {
      try {
        const latest = await current.handle.getFile();
        if (current !== linked || incoming.disabled) return;
        if (latest.lastModified !== current.modified || latest.size !== current.size) return stale();
      } catch {
        if (current === linked && !incoming.disabled) stale('File unavailable. Check access and try again.');
        return;
      }
    }
    scheduleCheck();
  }, 5000);
}
document.addEventListener('visibilitychange', scheduleCheck);
window.addEventListener('pagehide', () => {
  clearTimeout(timer);
  if (linked) disconnect();
});

function disconnect() {
  clearTimeout(timer);
  linked = null;
  resetReview();
  status.textContent = '';
  $('#review-title').textContent = 'Import a copy';
  $('#filename').textContent = '';
  $('#connected').hidden = true;
  $('#connect').hidden = file.hidden = outgoing.hidden = false;
}

$('#disconnect').addEventListener('click', disconnect);

async function refresh(handle, message = 'Review changes below.') {
  clearTimeout(timer);
  connection.disabled = incoming.disabled = true;
  resetReview();
  try {
    const latest = await handle.getFile();
    source = await readFolder(latest);
    if (!linked) target.replaceChildren();
    linked = { handle, modified: latest.lastModified, size: latest.size };
    $('#review-title').textContent = 'Review changes';
    $('#filename').textContent = handle.name;
    $('#connected').hidden = $('#destination').hidden = false;
    $('#connect').hidden = file.hidden = outgoing.hidden = true;
    status.textContent = message;
    await load();
  } catch (error) {
    stale(error.name === 'Error' ? error.message : 'File unavailable. Check access and try again.');
  } finally {
    connection.disabled = incoming.disabled = false;
    scheduleCheck();
  }
}

$('#connect').addEventListener('click', async () => {
  connection.disabled = incoming.disabled = outgoing.disabled = true;
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'Breezer pinned folder', accept: { 'application/json': ['.json'] } }],
      excludeAcceptAllOption: true,
    });
    if (!/\.json$/i.test(handle.name)) throw new Error();
    await refresh(handle);
  } catch (error) {
    status.textContent = error.name === 'AbortError' ? 'Connection cancelled.' : 'Choose a readable JSON file.';
  } finally {
    connection.disabled = incoming.disabled = false;
    outgoing.disabled = !window.showSaveFilePicker;
  }
});
$('#refresh').addEventListener('click', () => refresh(linked.handle));

append.addEventListener('click', async () => {
  if (!linked || !proposal || append.disabled || incoming.disabled) return;
  connection.disabled = incoming.disabled = true;
  try {
    if ((await workspace.readStore()).rev !== store.rev) {
      await load();
      status.textContent = 'Your spaces changed. Review the pins again.';
      return;
    }
    if (!await appendReviewed(linked.handle, source, proposal.file)) return stale();
    await refresh(linked.handle, 'Added pins to the shared file.');
  } catch (error) {
    status.textContent = error.name === 'AbortError' ? 'Save cancelled.' : 'Couldn’t update the file. Check access and review again.';
  } finally {
    connection.disabled = incoming.disabled = false;
  }
});

function render(container, name, pins) {
  const heading = document.createElement('h2');
  heading.textContent = name + ' (' + pins.length + ')';
  const list = document.createElement('ol');
  for (const pin of pins) {
    const item = document.createElement('li');
    item.textContent = pin.title;
    const url = document.createElement('small');
    url.textContent = pin.url;
    item.append(url);
    list.append(item);
  }
  container.replaceChildren(heading, list);
}

function previewExport() {
  snapshot = null;
  save.disabled = true;
  saveStatus.textContent = '';
  $('#export-list').replaceChildren();
  if (!folder.value) return;
  try {
    const selected = store.spaces.flatMap(pinnedFolders).find(item => item.id === folder.value);
    snapshot = reviewFolder(selected);
    render($('#export-list'), snapshot.name, snapshot.pins);
    save.disabled = !snapshot.pins.length;
    saveStatus.textContent = (save.disabled ? 'No shareable pins. ' : '') + 'Skipped ' + snapshot.skipped + '.';
  } catch (error) {
    saveStatus.textContent = error.message;
  }
}

folder.addEventListener('change', previewExport);
save.addEventListener('click', async () => {
  if (!snapshot?.pins.length || outgoing.disabled) return;
  const copy = snapshot.file;
  connection.disabled = outgoing.disabled = true;
  saveStatus.textContent = '';
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: 'Breezer folder.json',
      types: [{ description: 'Breezer pinned folder', accept: { 'application/json': ['.json'] } }],
    });
    const stream = await handle.createWritable();
    await stream.write(copy);
    await stream.close();
    saveStatus.textContent = 'Copy saved. You can share the file from Finder or your file manager.';
  } catch (error) {
    saveStatus.textContent = error.name === 'AbortError' ? 'Save cancelled.' : 'Couldn’t save the file. Try another location.';
  } finally {
    connection.disabled = outgoing.disabled = false;
  }
});

function destination() {
  return store.spaces.find(item => item.id === space.value);
}

function previewMerge() {
  add.disabled = append.disabled = true;
  proposal = null;
  $('#publish').hidden = true;
  $('#import-list').replaceChildren();
  try {
    const pins = planMerge(destination(), source, target.value);
    render($('#import-list'), linked ? 'From “' + source.name + '” to your sidebar' : source.name, pins);
    add.disabled = !pins.length;
    const skipped = source.skipped + source.pins.length - pins.length;
    importStatus.textContent = (pins.length ? 'Review the new pins. ' : 'No new pins. ') + 'Skipped ' + skipped + '.';
  } catch (error) {
    importStatus.textContent = error.message;
    return;
  }
  if (!linked || !target.value) return;
  $('#publish').hidden = false;
  $('#publish-list').replaceChildren();
  try {
    const local = pinnedFolders(destination()).find(item => item.id === target.value);
    proposal = planAppend(source, local);
    render($('#publish-list'), 'From your sidebar to “' + source.name + '”', proposal.additions);
    append.disabled = !proposal.additions.length;
    const count = proposal.conflicts.length;
    $('#publish-note').textContent = 'Local pins skipped: ' + proposal.skipped + '. ' +
      (count ? 'Different titles for ' + count + (count === 1 ? ' shared link.' : ' shared links.') +
        ' Each side keeps its own title.' : 'Existing pins and titles stay in place.');
  } catch (error) {
    $('#publish-note').textContent = error.message;
  }
}

// Same-name folders are distinct. Use sidebar order to make the choice visible.
function folderOptions(folders, prefix = '') {
  const names = new Set();
  const repeated = new Set();
  for (const item of folders) {
    if (names.has(item.name)) repeated.add(item.name);
    names.add(item.name);
  }
  return folders.map((item, index) => {
    const position = repeated.has(item.name) ? ' (folder ' + (index + 1) + ')' : '';
    return new Option(prefix + item.name + position, item.id);
  });
}

function destinations(keep = false) {
  const previous = target.value;
  const folders = pinnedFolders(destination());
  const matches = folders.filter(item => item.name === source.name);
  target.replaceChildren(...folderOptions(folders));
  if (keep && folders.some(item => item.id === previous)) target.value = previous;
  else if (matches.length === 1) target.value = matches[0].id;
  else {
    target.prepend(new Option(matches.length ? 'Choose a folder…' : 'Create “' + source.name + '”', ''));
    target.value = '';
  }
  previewMerge();
}

space.addEventListener('change', () => destinations());
target.addEventListener('change', previewMerge);
file.addEventListener('change', async () => {
  source = null;
  $('#destination').hidden = true;
  $('#import-list').replaceChildren();
  importStatus.textContent = '';
  if (!file.files.length) return;
  connection.disabled = incoming.disabled = true;
  try {
    source = await readFolder(file.files[0]);
    $('#destination').hidden = false;
    destinations();
  } catch (error) {
    importStatus.textContent = error.message;
    file.value = '';
  } finally {
    connection.disabled = incoming.disabled = false;
  }
});

add.addEventListener('click', async () => {
  if (!source || incoming.disabled || add.disabled) return;
  connection.disabled = incoming.disabled = true;
  try {
    if (linked && !await unchanged(linked.handle, source)) return stale();
    const count = await workspace.update(latest => {
      if (latest.rev !== store.rev) return null;
      return mergeFolder(latest, space.value, source, target.value);
    });
    if (count !== null && !linked) {
      source = null;
      file.value = '';
      $('#destination').hidden = true;
      $('#import-list').replaceChildren();
      importStatus.textContent = 'Added ' + count + (count === 1 ? ' pin.' : ' pins.');
    }
    await load();
    if (linked && count !== null) status.textContent = 'Added ' + count + (count === 1 ? ' pin.' : ' pins.');
    if (count === null && !incoming.disabled) {
      importStatus.textContent = 'Your spaces changed. Check the destination again. ' + importStatus.textContent;
    }
  } catch {
    importStatus.textContent = 'Couldn’t add pins. Check file access and available storage.';
  } finally {
    connection.disabled = incoming.disabled = false;
  }
});

async function load() {
  incoming.disabled = outgoing.disabled = true;
  try {
    store = await workspace.readStore();
    const previous = space.value;
    space.replaceChildren(...store.spaces.map(item => new Option(item.name, item.id)));
    if (store.spaces.some(item => item.id === previous)) space.value = previous;
    if (source) destinations(!!linked);
    connection.disabled = incoming.disabled = false;
    const options = store.spaces.flatMap(item => folderOptions(pinnedFolders(item), item.name + ' › '));
    folder.replaceChildren(new Option('Choose a folder…', ''), ...options);
    previewExport();
    if (!window.showSaveFilePicker) saveStatus.textContent = 'Saving requires a browser with a file save picker.';
    else if (!options.length) saveStatus.textContent = 'Create a pinned folder in your sidebar to share it.';
    else outgoing.disabled = false;
  } catch {
    resetReview();
    importStatus.textContent = 'Couldn’t read your spaces. Reload to try again.';
  }
}

load();
