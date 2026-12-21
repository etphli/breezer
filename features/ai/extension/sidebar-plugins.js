export const pluginKey = 'sidebar.plugins.v1';
export const safeModeKey = 'sidebar.plugins.safeMode';
export const maxFileBytes = 16384;
const maxPlugins = 8;

function fields(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== names.length || !names.every(key => Object.hasOwn(value, key))) {
    throw new Error('Expected only these fields — ' + names.join(', ') + '.');
  }
}

function validLabel(value) {
  return typeof value === 'string' && value.length <= 40 && value.trim() === value
    && value.length > 0 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

export function validateManifest(value) {
  fields(value, ['id', 'name', 'version', 'actions']);
  const { id, name, version, actions } = value;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(id)) {
    throw new Error('Use a lowercase ID of up to 40 letters, digits or hyphens, starting with a letter.');
  }
  if (!validLabel(name)) throw new Error('Use a plugin name of 1–40 visible characters.');
  if (typeof version !== 'string' || !/^\d{1,6}(\.\d{1,6}){0,2}$/.test(version)) {
    throw new Error('Use a version string such as "1.0".');
  }
  if (!Array.isArray(actions) || !actions.length || actions.length > 5) {
    throw new Error('Include 1–5 link actions.');
  }
  const seen = new Set();
  const links = actions.map(action => {
    fields(action, ['label', 'url']);
    const { label, url } = action;
    if (!validLabel(label) || seen.has(label.toLowerCase())) {
      throw new Error('Give each action a unique label of 1–40 visible characters.');
    }
    seen.add(label.toLowerCase());
    const invalid = new Error('Use full HTTPS links without spaces, credentials or control characters.');
    if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\/[^/?#]/i.test(url)
        || /[\\\s\p{Cc}\p{Cf}\p{Cs}]/u.test(url) || !URL.canParse(url)) throw invalid;
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.href.length > 2048) throw invalid;
    return { label, url: parsed.href };
  });
  return { id, name, version, actions: links };
}

export async function readPluginState(api) {
  const values = await api.storage.local.get([pluginKey, safeModeKey]);
  const paused = values[safeModeKey] !== undefined && values[safeModeKey] !== false;
  const records = values[pluginKey] ?? [];
  if (!Array.isArray(records) || records.length > maxPlugins) throw new Error('Invalid plugin list.');
  const plugins = [];
  for (const record of records) {
    try {
      const current = validateManifest(record.current);
      if (plugins.some(plugin => plugin.current.id === current.id)) continue;
      let previous = null;
      try {
        if (record.previous?.id === current.id) previous = validateManifest(record.previous);
      } catch { /* A damaged backup cannot be restored. */ }
      const approval = record.approval === JSON.stringify(current) ? record.approval : null;
      plugins.push({ current, previous, approval });
    } catch { /* One invalid plugin must not break the Organize menu. */ }
  }
  return { plugins, paused };
}

export async function readPlugins(api) {
  return (await readPluginState(api)).plugins;
}

export function setPluginSafeMode(api, paused) {
  return navigator.locks.request(pluginKey, () => api.storage.local.set({ [safeModeKey]: paused }));
}

async function availablePlugins(api) {
  const { plugins, paused } = await readPluginState(api);
  return paused ? [] : plugins;
}

// Serialize changes across settings tabs and refuse to replace a newer review.
export async function changePlugin(api, expected, operation, candidate) {
  return navigator.locks.request(pluginKey, async () => {
    const { plugins, paused } = await readPluginState(api);
    if (paused && operation === 'approve') throw new Error('Exit safe mode to enable a plugin.');
    const id = expected?.current.id ?? candidate?.id;
    const index = plugins.findIndex(plugin => plugin.current.id === id);
    const saved = plugins[index];
    if (JSON.stringify(saved) !== JSON.stringify(expected)) {
      throw new Error('This plugin changed in another tab. Refresh and review it again.');
    }
    if (operation === 'remove' && saved) plugins.splice(index, 1);
    else if (operation === 'disable' && saved) saved.approval = null;
    else if (operation === 'approve') {
      const current = validateManifest(candidate);
      if (current.id !== id) throw new Error('Choose a file with the same plugin ID.');
      const approval = JSON.stringify(current);
      const previous = saved && JSON.stringify(saved.current) !== approval ? saved.current : saved?.previous ?? null;
      plugins.splice(saved ? index : plugins.length, saved ? 1 : 0, { current, previous, approval });
      if (plugins.length > maxPlugins) throw new Error('Remove a plugin first. You can save up to eight.');
    } else throw new Error('Unknown plugin change.');
    await api.storage.local.set({ [pluginKey]: plugins });
    return plugins;
  });
}

export async function getPluginActions({ api, createTab, showToast, staleMessage = 'Plugin changed or disabled. Reopen Organize tabs.' }) {
  try {
    const plugins = await availablePlugins(api);
    return plugins.filter(plugin => plugin.approval).flatMap(({ current, approval }) =>
      current.actions.map(({ label, url }, index) => ({
        id: `plugin-${current.id}-${index}`, pluginId: current.id, pluginName: current.name, title: label, url,
        label: `Link · ${current.name} · ${label}`,
        async run() {
          try {
            if (!(await availablePlugins(api)).some(plugin => plugin.approval === approval)) {
              return showToast(staleMessage);
            }
            await createTab({ url });
          } catch { showToast('Could not open this plugin link.'); }
        },
      })));
  } catch { return []; }
}
