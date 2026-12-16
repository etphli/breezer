import { localStorageChanges } from './storage-events.js';

export const appearanceKey = 'sidebar.appearance.v1';
export const presets = [
  ['Estuary', '#36aa99', '#9fdfea', '#558ada'],
  ['Orchard', '#87ab32', '#ffe68d', '#ed7a58'],
  ['Glacier', '#4679cb', '#b5dce6', '#9582da'],
  ['Lagoon', '#07737a', '#42bda0', '#c9de7c'],
  ['Heather', '#8064b3', '#edbcdc', '#b76988'],
  ['Sandbar', '#d08b4e', '#f2ca92', '#66acbc'],
  ['Ember', '#bf495f', '#f0954b', '#ffde81'],
  ['Rain', '#47616d', '#93aab1', '#cedad5'],
  ['Twilight', '#364682', '#af659d', '#fcab84'],
];

function integer(value, min, max, fallback) {
  return Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function normalizeSidebarAppearance(raw) {
  return {
    enabled: raw?.enabled === true,
    selected: integer(raw?.selected, 0, presets.length - 1, 0),
    tileGap: integer(raw?.tileGap, 2, 12, 6),
    rowSpace: integer(raw?.rowSpace, 0, 12, 4),
    gradients: presets.map(([, ...defaults], index) => {
      const gradient = raw?.gradients?.[index];
      return {
        colors: defaults.map((fallback, stop) => {
          const color = gradient?.colors?.[stop];
          return typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? color : fallback;
        }),
        intensity: integer(gradient?.intensity, 0, 100, 72),
        blur: integer(gradient?.blur, 0, 48, 12),
        texture: ['fine', 'coarse', 'paper', 'linen'].includes(gradient?.texture) ? gradient.texture : 'none',
      };
    }),
  };
}

// Build small, repeatable grain tiles only for textures actually used.
const tiles = new Map();
function grain(texture) {
  if (texture === 'none') return 'none';
  if (!tiles.has(texture)) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 96;
    const context = tile.getContext('2d');
    const width = { fine: 1, coarse: 2, paper: 6, linen: 1 }[texture];
    const height = texture === 'coarse' ? 2 : 1;
    let seed = 73;
    for (let y = 0; y < tile.height; y += height) {
      for (let x = 0; x < tile.width; x += width) {
        seed = (seed * 16807) % 2147483647;
        const value = texture === 'linen' ? (x % 3 + y % 3) / 4 : seed / 2147483647;
        context.fillStyle = value > .5 ? 'white' : 'black';
        context.globalAlpha = Math.abs(value - .5) * .1;
        context.fillRect(x, y, width, height);
      }
    }
    tiles.set(texture, 'url("' + tile.toDataURL() + '")');
  }
  return tiles.get(texture);
}

export function paintSidebar(sidebar, settings) {
  sidebar.toggleAttribute('data-sidebar-appearance', settings.enabled);
  const gradient = settings.gradients[settings.selected];
  const values = {
    '--wash-start': gradient.colors[0],
    '--wash-middle': gradient.colors[1],
    '--wash-end': gradient.colors[2],
    '--wash-intensity': gradient.intensity / 100,
    '--wash-blur': gradient.blur + 'px',
    '--wash-grain': settings.enabled ? grain(gradient.texture) : 'none',
    '--tile-gap': settings.tileGap + 'px',
    '--row-space': settings.rowSpace + 'px',
  };
  for (const [name, value] of Object.entries(values)) {
    if (settings.enabled) sidebar.style.setProperty(name, value);
    else sidebar.style.removeProperty(name);
  }
}

export async function installSidebarAppearance({ sidebar }) {
  if (!chrome.storage?.local) return;
  let changed = false;
  localStorageChanges(chrome).addListener(changes => {
    if (!changes[appearanceKey]) return;
    changed = true;
    paintSidebar(sidebar, normalizeSidebarAppearance(changes[appearanceKey].newValue));
  });
  const saved = await chrome.storage.local.get(appearanceKey);
  if (!changed && saved?.[appearanceKey]) paintSidebar(sidebar, normalizeSidebarAppearance(saved[appearanceKey]));
}
