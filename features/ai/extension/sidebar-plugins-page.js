import { changePlugin, maxFileBytes, readPlugins, validateManifest } from './sidebar-plugins.js';

const find = selector => document.querySelector(selector);
const file = find('input');
const dialog = find('dialog');
const status = find('[role=status]');
let plugins;
let reloadTarget;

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
  find('#choose').disabled = false;
  const list = find('section');
  list.replaceChildren();
  if (!records.length) list.append(element('p', 'No plugins saved on this device.'));
  for (const plugin of records) {
    const { current, previous, approval } = plugin;
    const article = element('article', '');
    describe(article, current, approval ? 'Enabled' : 'Disabled');
    const controls = element('footer', '');
    controls.append(approval ? button('Disable', () => save(plugin, 'disable'))
      : button('Review and enable', () => review(current, plugin, 'Enable plugin')));
    controls.append(button('Reload file', () => choose(plugin)));
    if (previous) controls.append(button('Roll back', () => review(previous, plugin, 'Restore previous version')));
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
  find('#review').textContent = title;
  describe(find('dialog article'), candidate, plugin ? 'Selected version' : 'New plugin');
  find('#approve').onclick = () => {
    dialog.close();
    void save(plugin, 'approve', candidate);
  };
  dialog.showModal();
}

function choose(plugin) {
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
    if (selected.size > maxFileBytes) throw new Error('Choose a JSON file up to 16 KB.');
    const candidate = validateManifest(JSON.parse(await selected.text()));
    if (target && candidate.id !== target.current.id) throw new Error('Choose a file with ID ' + target.current.id + '.');
    if (!target && plugins.some(plugin => plugin.current.id === candidate.id)) {
      throw new Error('This ID is already saved. Use Reload file on that plugin.');
    }
    review(candidate, target, target ? 'Replace ' + target.current.name + ' version ' + target.current.version : 'Review plugin');
  } catch (error) {
    status.textContent = error instanceof SyntaxError ? 'Choose a valid JSON file.' : error.message;
  }
};

try { render(await readPlugins(chrome)); }
catch { status.textContent = 'Could not load plugins. Refresh to try again.'; }
