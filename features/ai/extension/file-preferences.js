import { validateAppearancePatch } from './workspace-store.js';
import { normalizeSidebarAppearance, presets } from './sidebar-appearance.js';

export async function checkReadAccess(handle) {
  if (handle.queryPermission && await handle.queryPermission({ mode: 'read' }) !== 'granted') {
    throw new DOMException('File access ended.', 'NotAllowedError');
  }
}

function validateTheme(theme) {
  const gradient = normalizeSidebarAppearance({ gradients: [theme] }).gradients[0];
  // The sidebar editor repairs invalid input. Files must pass without repairs.
  if (!Array.isArray(theme?.colors) || theme.colors.length !== 3 ||
      theme.colors.some((color, i) => color !== gradient.colors[i]) ||
      Object.keys(theme).some(key => key !== 'colors' &&
        (!Object.hasOwn(gradient, key) || gradient[key] !== theme[key]))) {
    throw new Error('Check sidebarTheme colors, intensity, blur and texture.');
  }
  return gradient;
}

export async function readPreferences(handle) {
  await checkReadAccess(handle);
  const file = await handle.getFile();
  if (!/\.json$/i.test(file.name)) throw new Error('Choose a .json file.');
  if (file.size > 65536) throw new Error('Choose a file no larger than 64 KiB.');
  const bytes = await file.arrayBuffer();
  let text, data;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    data = JSON.parse(text);
  } catch {
    throw new Error('Check that the file contains valid UTF-8 JSON.');
  }
  const hasTheme = data && Object.hasOwn(data, 'sidebarTheme');
  const theme = hasTheme && validateTheme(data.sidebarTheme);
  const count = Object.keys(data ?? {}).length + (hasTheme ? Object.keys(data.sidebarTheme).length : 0);
  if (hasTheme) delete data.sidebarTheme;
  const patch = hasTheme && !Object.keys(data).length ? {} : validateAppearancePatch(data);
  if (hasTheme) patch.sidebarTheme = theme;
  // No accepted key or value contains a colon. Count nested separators too,
  // since JSON.parse collapses repeated keys, including escaped spellings.
  if (text.split(':').length - 1 !== count) throw new Error('Use each setting only once.');
  // The legacy boolean also changes bookmarkBarMode on the native side.
  if ('showBookmarks' in patch) throw new Error('Use bookmarkBarMode instead of showBookmarks.');
  return patch;
}

export function previewPreferences(patch, current) {
  const rows = Object.entries(patch).map(([key, value]) => {
    if (!Object.hasOwn(current, key)) throw new Error(`This browser does not support ${key}.`);
    return [key, current[key], value];
  });
  return rows.filter(([, before, after]) => before !== after);
}

export function planSidebarTheme(theme, saved, undo) {
  const current = normalizeSidebarAppearance(saved);
  // Reuse the last import only while the user hasn't changed the sidebar.
  const previous = undo && JSON.stringify(current) === JSON.stringify(normalizeSidebarAppearance(undo.after))
    ? normalizeSidebarAppearance(undo.before) : current;
  const defaults = normalizeSidebarAppearance();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const after = structuredClone(previous);
  let slot = after.gradients.findIndex(gradient => same(gradient, theme));
  if (slot < 0) slot = after.gradients.findIndex((gradient, i) => same(gradient, defaults.gradients[i]));
  if (slot < 0) throw new Error('All sidebar presets are customized. Reset one in Sidebar appearance first.');
  after.enabled = true;
  after.selected = slot;
  after.gradients[slot] = theme;
  const rows = [];
  if (!current.enabled) rows.push(['Sidebar theme', 'Off', 'On']);
  if (slot !== current.selected) rows.push(['Preset', presets[current.selected][0], presets[slot][0]]);
  for (const [i, gradient] of after.gradients.entries()) {
    const before = current.gradients[i];
    for (const key of Object.keys(gradient)) {
      if (!same(before[key], gradient[key])) {
        const display = value => Array.isArray(value) ? value.join(' ') : value;
        rows.push([presets[i][0] + ' ' + key, display(before[key]), display(gradient[key])]);
      }
    }
  }
  return { current, before: previous, after, rows };
}
