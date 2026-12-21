import { appearanceKey, normalizeSidebarAppearance, paintSidebar, presets } from './sidebar-appearance.js';

const $ = id => document.getElementById(id);
const form = document.querySelector('form');
const fields = form.querySelector('fieldset');
const stops = [$('start'), $('middle'), $('end')];
let settings;

function preview() {
  const gradient = settings.gradients[settings.selected];
  for (const stop of stops) stop.nextElementSibling.textContent = stop.value;
  for (const control of form.querySelectorAll('[type=range]')) {
    const value = control.value + (control.id === 'intensity' ? '%' : ' px');
    control.nextElementSibling.textContent = value;
    control.setAttribute('aria-valuetext', value);
  }
  paintSidebar($('sidebar'), { ...settings, enabled: true });
  $('sidebar').setAttribute('aria-label',
    `Gradient preview, ${presets[settings.selected][0]}, ${gradient.colors.join(', ')}, ${gradient.intensity}% intensity, ${gradient.blur} px blur, texture ${gradient.texture}, tile gap ${settings.tileGap} px, tab padding ${settings.rowSpace} px`);
}

function displayPreset() {
  const gradient = settings.gradients[settings.selected];
  stops.forEach((stop, index) => { stop.value = gradient.colors[index]; });
  $('intensity').value = gradient.intensity;
  $('blur').value = gradient.blur;
  $('texture').value = gradient.texture;
  preview();
}

form.addEventListener('input', event => {
  $('status').textContent = '';
  if (event.target === $('preset')) {
    settings.selected = $('preset').selectedIndex;
    displayPreset();
    return;
  }
  settings.enabled = $('enabled').checked;
  settings.tileGap = $('tileGap').valueAsNumber;
  settings.rowSpace = $('rowSpace').valueAsNumber;
  settings.gradients[settings.selected] = {
    colors: stops.map(stop => stop.value),
    intensity: $('intensity').valueAsNumber,
    blur: $('blur').valueAsNumber,
    texture: $('texture').value,
  };
  preview();
});

$('reset').addEventListener('click', () => {
  settings.gradients[settings.selected] = normalizeSidebarAppearance().gradients[settings.selected];
  displayPreset();
  $('status').textContent = 'Preset reset. Save to keep this change.';
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  fields.disabled = true;
  try {
    await chrome.storage.local.set({ [appearanceKey]: settings });
    $('status').textContent = settings.enabled ? 'Saved on this device.' : 'Saved. Your sidebar follows the browser theme.';
  } catch {
    $('status').textContent = 'Couldn’t save your changes. Try again.';
  } finally {
    fields.disabled = false;
  }
});

async function initialize() {
  const appearance = await chrome.breezerPrivate?.getAppearance?.().catch(() => null);
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const updateScheme = () => {
    document.documentElement.dataset.scheme = ['light', 'dark'].includes(appearance?.colorMode)
      ? appearance.colorMode : dark.matches ? 'dark' : 'light';
  };
  updateScheme();
  dark.addEventListener('change', updateScheme);
  if (Number.isInteger(appearance?.sidebarFontSize)) {
    $('sidebar').style.setProperty('--sidebar-font-size', Math.min(20, Math.max(12, appearance.sidebarFontSize)) + 'px');
  }
  const saved = await chrome.storage.local.get(appearanceKey);
  settings = normalizeSidebarAppearance(saved[appearanceKey]);
  for (const [name] of presets) $('preset').add(new Option(name));
  $('preset').selectedIndex = settings.selected;
  $('enabled').checked = settings.enabled;
  $('tileGap').value = settings.tileGap;
  $('rowSpace').value = settings.rowSpace;
  displayPreset();
  fields.disabled = false;
}

initialize().catch(() => { $('status').textContent = 'Couldn’t load your appearance. Reload to try again.'; });
