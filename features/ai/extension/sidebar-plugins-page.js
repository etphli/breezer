import { changePlugin, maxFileBytes, pluginKey, readPluginState, safeModeKey, setPluginSafeMode, validateManifest } from './sidebar-plugins.js';

const find = selector => document.querySelector(selector);
const file = find('input');
const dialog = find('dialog');
const status = find('[role=status]');
let plugins;
let reloadTarget;
let paused = true;
let watch;
let revision = 0;
const safeMode = find('#safe-mode');
const stop = find('#stop');

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(label, click) {
  const node = element('button', label);
  node.onclick = click;
  return node;
}

function describe(article, manifest, state) {
  const header = element('header', '');
  header.append(element('h2', manifest.name), element('strong', state));
  const links = element('dl', '');
  links.className = 'sheet';
  for (const { label, url } of manifest.actions) {
    const row = element('dt', '');
    row.append(element('bdi', label), element('span', new URL(url).host));
    links.append(row, element('dd', url));
  }
  article.replaceChildren(header, element('p', `${manifest.id} · Version ${manifest.version}`), links);
}

function render(records) {
  plugins = records;
  find('#choose').disabled = paused;
  safeMode.disabled = false;
  safeMode.textContent = paused ? 'Exit safe mode' : 'Enter safe mode';
  safeMode.setAttribute('aria-pressed', String(paused));
  find('#safe-note').hidden = !paused;
  const list = find('section');
  list.replaceChildren();
  if (!records.length) list.append(element('p', 'No plugins saved on this device.'));
  for (const plugin of records) {
    const { current, previous, approval } = plugin;
    const article = element('article', '');
    describe(article, current, approval ? (paused ? 'Paused' : 'Enabled') : 'Disabled');
    const controls = element('footer', '');
    if (approval) controls.append(button('Disable', () => save(plugin, 'disable')));
    if (!paused) {
      if (!approval) controls.append(button('Review and enable', () => review(current, plugin, 'Enable plugin')));
      controls.append(button('Reload file', () => choose(plugin)));
      if (globalThis.showOpenFilePicker) controls.append(button('Watch file', () => watchFile(plugin)));
      if (previous) controls.append(button('Roll back', () => review(previous, plugin, 'Restore previous version')));
    }
    controls.append(button('Remove', () => {
      if (confirm(`Remove ${current.name} and its saved versions from this device?`)) void save(plugin, 'remove');
    }));
    article.append(controls);
    list.append(article);
  }
}

async function save(plugin, operation, candidate) {
  try {
    render(await changePlugin(chrome, plugin, operation, candidate));
    status.textContent = { approve: 'Plugin enabled.', disable: 'Plugin disabled.', remove: 'Plugin removed.' }[operation];
  } catch (error) {
    status.textContent = error.message;
  }
}

function review(candidate, plugin, title) {
  if (paused || dialog.open) return;
  stopWatching();
  const changes = find('#changes');
  changes.hidden = !plugin;
  if (plugin) {
    const before = plugin.current.actions.map(action => action.url);
    const after = candidate.actions.map(action => action.url);
    const added = after.filter(url => !before.includes(url)).length;
    const removed = before.filter(url => !after.includes(url)).length;
    changes.textContent = `Added ${added} · Removed ${removed}. Review the labels and addresses below.`;
  }
  find('#review').textContent = title;
  describe(find('dialog article'), candidate, plugin ? 'Selected version' : 'New plugin');
  find('#approve').onclick = () => {
    dialog.close();
    void save(plugin, 'approve', candidate);
  };
  dialog.showModal();
}

function stopWatching() {
  if (!watch) return;
  clearTimeout(watch.timer);
  watch = undefined;
  stop.hidden = true;
  status.textContent = '';
}

async function parseFile(selected, target) {
  if (selected.size > maxFileBytes) throw new Error('Choose a JSON file up to 16 KB.');
  const candidate = validateManifest(JSON.parse(await selected.text()));
  if (target && candidate.id !== target.current.id) throw new Error('Choose a file with ID ' + target.current.id + '.');
  return candidate;
}

function fileError(error) {
  status.textContent = error instanceof SyntaxError ? 'Choose a valid JSON file.' : error.message;
}

// Watch one user-selected file until the next edit. Never retain its handle
// across page visits and never apply an edit without a new review.
async function watchFile(plugin) {
  stopWatching();
  const session = watch = { plugin };
  try {
    const [handle] = await showOpenFilePicker({ types: [{ description: 'Plugin JSON', accept: { 'application/json': ['.json'] } }] });
    if (watch !== session) return;
    session.handle = handle;
    stop.hidden = false;
    status.textContent = 'Watching ' + plugin.current.name + ' while this page is visible. Changes require approval.';
    await checkFile(session);
  } catch (error) {
    if (watch !== session) return;
    stopWatching();
    if (error.name !== 'AbortError') fileError(error);
  }
}

async function checkFile(session) {
  if (watch !== session || document.hidden || session.busy || !session.handle) return;
  session.busy = true;
  try {
    const candidate = await parseFile(await session.handle.getFile(), session.plugin);
    if (watch !== session || document.hidden) return;
    if (JSON.stringify(candidate) !== JSON.stringify(session.plugin.current)) {
      review(candidate, session.plugin, 'Review file changes');
    } else {
      session.timer = setTimeout(() => checkFile(session), 3000);
    }
  } catch (error) {
    if (watch !== session) return;
    stopWatching();
    fileError(error);
  } finally { session.busy = false; }
}

stop.onclick = stopWatching;
window.addEventListener('pagehide', stopWatching);
document.addEventListener('visibilitychange', () => {
  if (!watch) return;
  clearTimeout(watch.timer);
  if (!document.hidden) void checkFile(watch);
});

function choose(plugin) {
  stopWatching();
  status.textContent = '';
  reloadTarget = plugin;
  file.value = '';
  file.click();
}

find('#choose').onclick = () => choose();
find('#cancel').onclick = () => dialog.close();
file.onchange = async () => {
  const selected = file.files[0];
  const target = reloadTarget;
  if (!selected) return;
  try {
    const candidate = await parseFile(selected, target);
    if (!target && plugins.some(plugin => plugin.current.id === candidate.id)) {
      throw new Error('This ID is already saved. Use Reload file on that plugin.');
    }
    review(candidate, target, target ? 'Replace ' + target.current.name + ' version ' + target.current.version : 'Review plugin');
  } catch (error) {
    fileError(error);
  }
};

async function refresh() {
  const request = ++revision;
  try {
    const state = await readPluginState(chrome);
    if (revision !== request) return;
    paused = state.paused;
    render(state.plugins);
  } catch {
    status.textContent = 'Could not load plugins. Refresh to try again.';
  }
}

safeMode.onclick = async () => {
  safeMode.disabled = true;
  status.textContent = '';
  try {
    await setPluginSafeMode(chrome, !paused);
  } catch (error) {
    safeMode.disabled = false;
    status.textContent = error.message;
  }
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes[pluginKey] || changes[safeModeKey])) return;
  stopWatching();
  if (dialog.open) dialog.close();
  void refresh();
});
await refresh();
