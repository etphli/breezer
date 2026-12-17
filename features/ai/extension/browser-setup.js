import { mountBrowserControls } from './browser-settings.js';
import { APPEARANCE_REV_KEY, normalizeAppearance, validateAppearancePatch } from './workspace-store.js';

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
