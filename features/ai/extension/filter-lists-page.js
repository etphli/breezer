import { domains, grants, readFilters, readList, readSubscription, setFilters, subscription } from './filter-lists.js';

const find = selector => document.querySelector(selector);
const sites = find('#sites');
const blocked = find('#blocked');
const status = find('#status');
const apply = find('#apply');
const file = find('#file');
let state;

function count(number, noun) {
  return `${number.toLocaleString()} ${noun}${number === 1 ? '' : 's'}`;
}

function preview() {
  const patterns = find('#patterns');
  find('#review').hidden = true;
  patterns.textContent = '';
  find('#summary').textContent = 'Review access';
  apply.disabled = true;
  try {
    const targets = domains(blocked.value);
    find('#count').textContent = count(targets.length, 'unique domain');
    const sources = domains(sites.value, true);
    const { origins } = grants({ sites: sources, blocked: targets });
    find('#summary').textContent = `Review access for ${count(origins.length / 2, 'domain group')}`;
    patterns.textContent = origins.join('\n');
    apply.disabled = !targets.length || !sources.length;
  } catch (error) {
    find('#count').textContent = error.message;
  }
}

function restore() {
  const config = state.current || state.pending;
  sites.value = config?.sites.join('\n') || '';
  blocked.value = config?.blocked.join('\n') || '';
  preview();
}

async function refresh(reset) {
  state = await readFilters(chrome);
  find('#state').textContent = state.unavailable ? 'Permission missing' : !state.active ? 'Off'
    : `${count(state.current.blocked.length, 'blocked domain')} · ${state.access ? 'On' : 'Limited access'}`;
  find('#disable').disabled = !state.active;
  find('#restore').disabled = !state.current && !state.pending;
  apply.textContent = state.active ? 'Apply changes' : 'Enable filters';
  if (reset) restore();
  else preview();
}

async function run(action) {
  find('fieldset').disabled = true;
  status.textContent = '';
  try {
    await action();
  } catch (error) {
    status.textContent = error.message;
    try { await refresh(false); } catch { find('#state').textContent = 'Couldn’t read filters'; }
  } finally {
    find('fieldset').disabled = !state;
  }
}

for (const field of [sites, blocked]) field.oninput = () => {
  status.textContent = '';
  preview();
};
find('#import').onclick = () => file.click();
file.onchange = () => run(async () => {
  const [list] = file.files;
  file.value = '';
  if (!list) return;
  const imported = await readList(list);
  const combined = [blocked.value, imported].filter(Boolean).join('\n');
  domains(combined);
  blocked.value = combined;
  preview();
  status.textContent = 'Added to the editor. Review the list before applying.';
});
find('#restore').onclick = () => { restore(); status.textContent = 'Saved list restored in the editor.'; };
apply.onclick = () => run(async () => {
  await setFilters(chrome, { sites: sites.value, blocked: blocked.value });
  await refresh(true);
  status.textContent = 'Filters saved on this device.';
});
find('#disable').onclick = () => run(async () => {
  await setFilters(chrome, null);
  await refresh(false);
  status.textContent = 'Filters disabled. Your saved list is available to restore.';
});
let source;
function showSource(handle) {
  source = handle;
  find('#source').textContent = handle?.name || '';
  find('#refresh').hidden = find('#disconnect').hidden = !handle;
  find('#subscribe').textContent = handle ? 'Change file…' : 'Choose file…';
  find('#review').hidden = true;
}

async function reviewFile(choose) {
  find('#review').hidden = true;
  let handle = source;
  if (choose) {
    try {
      [handle] = await window.showOpenFilePicker({ multiple: false });
    } catch (error) {
      if (error.name === 'AbortError') return;
      throw error;
    }
  }
  const previous = new Set(domains(blocked.value));
  const next = new Set(domains(await readSubscription(handle)));
  if (choose) await subscription(handle);
  showSource(handle);
  const added = [...next].filter(host => !previous.has(host));
  const removed = [...previous].filter(host => !next.has(host));
  if (!added.length && !removed.length) {
    status.textContent = 'The linked file matches your draft.';
    return;
  }
  find('#changes').textContent = `Compared with your draft, ${added.length} added and ${removed.length} removed.`;
  find('#diff').textContent = [
    ...added.map(host => '+ ' + host), ...removed.map(host => '− ' + host),
  ].join('\n');
  find('#replace').onclick = () => {
    blocked.value = [...next].join('\n');
    preview();
    status.textContent = 'Draft replaced. Review access before applying.';
  };
  find('#review').hidden = false;
}

find('#subscribe').onclick = () => run(() => reviewFile(true));
find('#refresh').onclick = () => run(() => reviewFile(false));
find('#dismiss').onclick = () => { find('#review').hidden = true; };
find('#disconnect').onclick = () => run(async () => {
  await subscription(null);
  showSource(null);
  status.textContent = 'File disconnected. Your draft and saved filters are unchanged.';
});
run(async () => {
  await refresh(true);
  if (window.showOpenFilePicker && window.indexedDB) {
    showSource(await subscription());
    find('#subscription').hidden = false;
  }
});
