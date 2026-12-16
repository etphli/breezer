const key = 'contentFilters.v1';
const permission = 'declarativeNetRequestWithHostAccess';
export const maxLength = 256 * 1024;

export function domains(text, sites = false) {
  if (typeof text !== 'string' || text.length > maxLength) throw Error('Use up to 256 KiB of text.');
  const result = new Set();
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    let host = raw.trim();
    if (!host || /^[!#]/.test(host)) continue;
    if (!sites) {
      // Avoid rescanning long runs of whitespace on malformed input.
      const comment = host.search(/\s#/);
      if (comment >= 0) host = host.slice(0, comment).trimEnd();
      const match = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+(\S+)$|^\|\|([^|]+)\^$/.exec(host);
      if (match) host = match[1] || match[2];
    }
    const labels = host.split('.');
    if (host.length > 253 || labels.length < 2 || !/[a-z]/i.test(labels.at(-1))
        || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
        || URL.parse('https://' + host)?.hostname !== host.toLowerCase()) {
      throw Error(`${sites ? 'Sites' : 'Block list'}, line ${index + 1} needs a valid domain.`);
    }
    result.add(host.toLowerCase());
    if (result.size > 1000) throw Error('Use up to 1,000 unique domains per field.');
  }
  return [...result].sort();
}

export function grants({ sites, blocked }) {
  return {
    permissions: [permission],
    origins: [...new Set([...sites, ...blocked])].flatMap(host => [`http://*.${host}/*`, `https://*.${host}/*`]),
  };
}

function rule({ id, blocked, sites }) {
  return {
    id, priority: 1, action: { type: 'block' },
    condition: { requestDomains: blocked, initiatorDomains: sites, excludedResourceTypes: ['main_frame'] },
  };
}

// Chromium may reorder domain arrays when serializing an installed rule.
function matches(actual, config) {
  const expected = rule(config);
  const condition = actual.condition;
  return actual.action.type === 'block' && actual.priority === 1
    && Object.keys(condition).length === 3
    && Object.entries(expected.condition).every(([name, values]) =>
      Array.isArray(condition[name]) && [...condition[name]].sort().join('\n') === values.join('\n'));
}

export async function readFilters(api) {
  const saved = (await api.storage.local.get(key))[key] || {};
  const permitted = await api.permissions.contains({ permissions: [permission] });
  if (!permitted && (saved.current || saved.pending)) return { ...saved, unavailable: true };
  const rules = permitted ? await api.declarativeNetRequest.getDynamicRules() : [];
  for (const config of [saved.pending, saved.current]) {
    if (!config) continue;
    const installed = rules.find(item => item.id === config.id);
    if (!installed) continue;
    if (!matches(installed, config)) throw Error('Another rule uses this filter ID. No rules were changed.');
    return { current: config, active: true, access: await api.permissions.contains(grants(config)) };
  }
  return { current: saved.current, active: false };
}

export async function setFilters(api, draft) {
  let next;
  if (draft) {
    const sites = domains(draft.sites, true);
    const blocked = domains(draft.blocked);
    if (!sites.length || !blocked.length) throw Error('Enter a site and a domain to block.');
    next = { sites, blocked, id: crypto.getRandomValues(new Uint32Array(1))[0] % 2147483647 + 1 };
    // Request directly from the click, before waiting on storage or the lock.
    if (!await api.permissions.request(grants(next))) throw Error('Access declined. No rules changed.');
  }
  return navigator.locks.request(key, async () => {
    const { current, active, unavailable } = await readFilters(api);
    if (unavailable) throw Error('Restore filtering permission to manage saved rules.');
    if (!next && !active) return;
    if (next && !await api.permissions.contains(grants(next))) throw Error('Some host access is missing.');
    // Journal both versions before the atomic swap. If the page closes, the
    // installed ID identifies the committed version on the next visit.
    await api.storage.local.set({ [key]: { current, pending: next } });
    try {
      await api.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: active ? [current.id] : [],
        addRules: next ? [rule(next)] : [],
      });
    } catch (error) {
      await api.storage.local.set({ [key]: { current } });
      throw error;
    }
    await api.storage.local.set({ [key]: { current: next || current } });
  });
}

// File handles require structured cloning. Keep the link independent of the
// saved rules so disconnecting or losing file access never disables filtering.
export async function subscription(handle) {
  const database = await new Promise((resolve, reject) => {
    const open = indexedDB.open('filter-lists', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('sources');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('sources', handle === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('sources');
      const request = handle === undefined ? store.get('blocked')
        : handle === null ? store.delete('blocked') : store.put(handle, 'blocked');
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    database.close();
  }
}

export async function readList(file) {
  if (file.size > maxLength) throw Error('Choose a file up to 256 KiB.');
  const text = await file.text();
  if (!domains(text).length) throw Error('No domains found in this file.');
  return text;
}

export async function readSubscription(handle, timeout = 10000) {
  let timer;
  let expired = false;
  try {
    return await Promise.race([
      (async () => {
        if (await handle.requestPermission({ mode: 'read' }) !== 'granted') {
          throw Error('File access declined. Choose the file again to reconnect.');
        }
        if (expired) return;
        const file = await handle.getFile();
        if (!expired) return readList(file);
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(Error('File read timed out. Try refreshing again.'));
        }, timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
