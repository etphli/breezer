import { mountBrowserControls } from './browser-settings.js';
import { addFavorite, WorkspaceStore, MAX_FAVORITES, APPEARANCE_REV_KEY, normalizeAppearance, validateAppearancePatch } from './workspace-store.js';

const presets = {
  Arc: { layout: 'sidebar', sidebarMode: 'expanded', centeredAddressBar: true, minimalUrl: true },
  Dia: { layout: 'top', centeredAddressBar: true, minimalUrl: false },
  Zen: { layout: 'sidebar', sidebarMode: 'compact', centeredAddressBar: true, minimalUrl: false },
  Chrome: { layout: 'top', centeredAddressBar: false, minimalUrl: false },
  Safari: { layout: 'top', centeredAddressBar: true, minimalUrl: true },
  Firefox: { layout: 'top', centeredAddressBar: false, minimalUrl: false },
  Brave: { layout: 'top', centeredAddressBar: false, minimalUrl: true },
  Edge: { layout: 'top', centeredAddressBar: false, minimalUrl: false },
};

const $ = id => document.getElementById(id);
const form = document.querySelector('form');
const fields = form.querySelector('fieldset');
const apply = form.querySelector('button');
const api = globalThis.chrome;
let current;

function callBridge(name, ...args) {
  return new Promise((resolve, reject) => {
    const result = api.breezerPrivate[name](...args, value => {
      const error = api.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(value);
    });
    result?.then(resolve, reject);
  });
}

async function readLayout() {
  const raw = await callBridge('getAppearance');
  if (!raw?.layout) throw new Error('Layout unavailable');
  return normalizeAppearance(raw);
}

function showLayout(layout) {
  $('tabs').value = layout.layout === 'top' ? 'top' : layout.sidebarMode;
  $('position').value = layout.centeredAddressBar ? 'center' : 'left';
  $('display').value = layout.minimalUrl ? 'short' : 'full';
  render();
}

function changes() {
  const tabs = $('tabs').value;
  const draft = {
    layout: tabs === 'top' ? 'top' : 'sidebar',
    centeredAddressBar: $('position').value === 'center',
    minimalUrl: $('display').value === 'short',
  };
  if (tabs !== 'top') draft.sidebarMode = tabs;
  return Object.fromEntries(Object.entries(draft).filter(([key, value]) => current[key] !== value));
}

function render() {
  $('preview').dataset.tabs = $('tabs').value;
  $('address').style.textAlign = $('position').value;
  $('address').textContent = $('display').value === 'short' ? 'example.org' : 'https://example.org/coast';
  apply.disabled = !Object.keys(changes()).length;
  $('status').textContent = apply.disabled ? 'Matches your current layout.' : 'Preview only. Apply to save your changes.';
}

for (const name of Object.keys(presets)) $('source').add(new Option(name, name));
form.addEventListener('change', event => {
  if (event.target === $('source')) showLayout(presets[event.target.value] ?? current);
  else render();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (fields.disabled || apply.disabled) return;
  fields.disabled = true;
  $('status').textContent = 'Applying layout…';
  try {
    const patch = validateAppearancePatch(changes());
    const latest = await readLayout();
    const reviewed = ['layout', 'centeredAddressBar', 'minimalUrl'];
    if ($('tabs').value !== 'top') reviewed.push('sidebarMode');
    if (reviewed.some(key => latest[key] !== current[key])) {
      current = latest;
      $('source').value = '';
      showLayout(current);
      $('status').textContent = 'Your layout changed elsewhere. Review the latest settings and try again.';
      return;
    }
    await callBridge('setAppearance', patch);
    await api.storage.local.set({ [APPEARANCE_REV_KEY]: Date.now() }).catch(() => {});
    current = await readLayout();
    $('source').value = '';
    showLayout(current);
    $('status').textContent = Object.entries(patch).every(([key, value]) => current[key] === value)
      ? 'Layout applied.' : 'Breezer kept some settings. The preview shows your saved layout.';
  } catch {
    $('status').textContent = 'Couldn’t confirm the layout. Reload to check your settings or try again.';
  } finally {
    fields.disabled = false;
  }
});

async function start() {
  mountBrowserControls({
    container: $('controls'), api, callBridge, setup: true,
    onChange: () => { $('browsing').hidden = !$('controls').querySelector('.browser-pref:not([hidden])'); },
  });
  try {
    current = await readLayout();
    showLayout(current);
    fields.disabled = !api.breezerPrivate.setAppearance;
    if (fields.disabled) $('status').textContent = 'This build can only show your layout.';
  } catch {
    $('status').textContent = 'Couldn’t read your layout. Reopen Browser setup in Breezer to try again.';
  }
}

void start();

// The positions in version 1 are permanent. Codes cannot supply links, change
// search or startup, read existing favorites, or apply anything on paste.
const apps = [
  ['Gmail', 'https://mail.google.com/'], ['Calendar', 'https://calendar.google.com/'],
  ['Drive', 'https://drive.google.com/'], ['Outlook', 'https://outlook.live.com/'],
  ['GitHub', 'https://github.com/'], ['Slack', 'https://app.slack.com/'],
  ['Notion', 'https://www.notion.so/'], ['Figma', 'https://www.figma.com/'],
  ['Spotify', 'https://open.spotify.com/'], ['YouTube', 'https://www.youtube.com/'],
];
const appChoices = apps.map(([name, url]) => {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  label.title = url;
  label.append(input, name);
  $('app-choices').append(label);
  return input;
});
const selectedApps = () => apps.filter((_, index) => appChoices[index].checked);
function refreshApps() {
  const count = selectedApps().length;
  $('add-apps').disabled = !count;
  $('app-status').textContent = count ? count + ' selected. Existing links will be skipped.' : 'Skip this step to leave Favorites unchanged.';
}
$('app-choices').addEventListener('change', refreshApps);
$('add-apps').addEventListener('click', async () => {
  const selected = selectedApps();
  $('add-apps').disabled = true;
  try {
    const workspace = new WorkspaceStore({ storage: api.storage });
    const count = await workspace.update(store => {
      const additions = selected.filter(([, url]) => !store.favorites.some(entry => entry.url === url));
      if (store.favorites.length + additions.length > MAX_FAVORITES) return -1;
      for (const [title, url] of additions) addFavorite(store, { title, url });
      return additions.length;
    });
    $('app-status').textContent = count < 0 ? 'Not enough room. Select fewer apps or remove a favorite first.'
      : count ? 'Added ' + count + (count === 1 ? ' favorite.' : ' favorites.') : 'These apps are already in Favorites.';
  } catch { $('app-status').textContent = 'Couldn’t save favorites. Check your sidebar and try again.'; }
  finally { $('add-apps').disabled = !selectedApps().length; }
});

const layouts = ['top', 'expanded', 'compact', 'autoHide'];
const code = $('setup-code');
const status = $('code-status');
$('copy-code').addEventListener('click', async () => {
  if (!current) { status.textContent = 'Your layout is unavailable.'; return; }
  const choices = [layouts.indexOf($('tabs').value), Number($('position').value === 'center'),
    Number($('display').value === 'short')];
  code.value = 'B1-' + choices.join('') + '-' + appChoices.map(input => Number(input.checked)).join('');
  try {
    await navigator.clipboard.writeText(code.value);
    status.textContent = 'Setup code copied.';
  } catch {
    code.select();
    status.textContent = 'Copy the selected code with your keyboard.';
  }
});
$('review-code').addEventListener('click', () => {
  const match = /^B1-([0-3])([01])([01])-([01]{10})$/.exec(code.value.trim());
  if (!match) { status.textContent = 'Check the setup code. No choices changed.'; return; }
  if (!current || fields.disabled) { status.textContent = 'Wait for your layout to load.'; return; }
  $('source').value = '';
  $('tabs').value = layouts[Number(match[1])];
  $('position').value = match[2] === '1' ? 'center' : 'left';
  $('display').value = match[3] === '1' ? 'short' : 'full';
  appChoices.forEach((input, index) => { input.checked = match[4][index] === '1'; });
  refreshApps();
  render();
  status.textContent = 'Preview loaded. Review the layout and selected apps above before saving each step.';
  $('tabs').focus();
});
$('reset-code').addEventListener('click', () => {
  if (!current || fields.disabled) return;
  $('source').value = '';
  showLayout(current);
  code.value = '';
  appChoices.forEach(input => { input.checked = false; });
  refreshApps();
  status.textContent = 'Preview reset. Your saved settings are unchanged.';
});
