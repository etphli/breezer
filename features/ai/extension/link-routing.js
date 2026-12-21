export const ROUTING_KEY = 'linkRouting.v1';
const menuId = 'breezer-route-link';
const web = ['http://*/*', 'https://*/*'];

function parseWeb(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch { return null; }
}

// Bare hosts are exact. A leading *. requires a subdomain. URL prefixes
// include the parsed origin so example.org cannot match example.org.evil.
export function compilePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 1024) return null;
  const prefix = parseWeb(pattern);
  if (prefix && !pattern.includes('*')) return url => url.href.startsWith(prefix.href);
  const wildcard = pattern.startsWith('*.');
  const host = wildcard ? pattern.slice(2) : pattern;
  if (!/^[\p{L}\p{N}.-]+$/u.test(host) || host.split('.').some(label => !label || /^-|-$/.test(label))) return null;
  const parsed = parseWeb('https://' + host);
  if (!parsed) return null;
  return url => wildcard ? url.hostname.endsWith('.' + parsed.hostname) : url.hostname === parsed.hostname;
}

export function isGroupTarget(target) {
  return typeof target === 'string' && target.startsWith('group:');
}

// Group IDs last only for the browser session. Resolve the saved name in
// the source window, keeping duplicate names unavailable even in the picker.
export async function groupTargets(api, win) {
  const targets = new Map();
  if (!Number.isInteger(win?.id) || win.id < 0 || win.incognito !== false || win.type !== 'normal') return targets;
  for (const group of await api.tabGroups.query({ windowId: win.id })) {
    if (group.windowId !== win.id || !group.title?.trim() || !Number.isInteger(group.id) || group.id < 0) continue;
    const key = 'group:' + group.title.trim();
    targets.set(key, targets.has(key) ? null : group.id);
  }
  return targets;
}

async function openInGroup(api, windowId, target, url) {
  if (!Number.isInteger(windowId) || windowId < 0) return;
  const win = await api.windows.get(windowId);
  if (win.id !== windowId) return;
  const groupId = (await groupTargets(api, win)).get(target);
  if (groupId == null) return;

  // Never send the link to an ungrouped tab if the group changes mid-click.
  const blank = await api.tabs.create({ windowId, url: 'about:blank', active: false });
  let opened = false;
  try {
    if (blank.windowId !== windowId || blank.incognito !== false) return;
    if (await api.tabs.group({ tabIds: blank.id, groupId }) !== groupId) return;
    const [groups, tab] = await Promise.all([groupTargets(api, win), api.tabs.get(blank.id)]);
    if (groups.get(target) !== groupId || tab.windowId !== windowId || tab.groupId !== groupId
      || tab.incognito !== false || (tab.pendingUrl || tab.url) !== 'about:blank') return;
    await api.tabs.update(blank.id, { url, active: true });
    opened = true;
  } finally {
    if (!opened) {
      const tab = await api.tabs.get(blank.id).catch(() => null);
      if (tab && (tab.pendingUrl || tab.url) === 'about:blank') await api.tabs.remove(blank.id);
    }
  }
}

export function resolveRoute(value, config, spaces, source = '') {
  const url = parseWeb(value);
  if (!url) return null;
  const rules = Array.isArray(config?.rules) ? config.rules : [];
  const index = rules.findIndex(rule => rule && (!rule.source || rule.source === source)
    && compilePattern(rule.pattern)?.(url));
  const valid = target => isGroupTarget(target) || ['tab', 'window', 'popup'].includes(target)
    || spaces.some(space => space?.id && target === 'space:' + space.id);
  const matched = rules[index]?.target;
  if (valid(matched)) return { index, target: matched };
  return { index: -1, target: valid(config?.fallback) ? config.fallback : 'tab' };
}

async function openLink(api, info, tab) {
  const local = api.storage.local;
  const config = (await local.get(ROUTING_KEY))[ROUTING_KEY];
  const url = info.linkUrl;
  const needsSpaces = value => typeof value === 'string' && value.startsWith('space:');
  const useSpaces = needsSpaces(config?.fallback)
    || (Array.isArray(config?.rules) && config.rules.some(rule => needsSpaces(rule?.target)));
  const spaces = useSpaces && (await local.get('workspace.v1'))['workspace.v1']?.spaces;
  const route = resolveRoute(url, config, Array.isArray(spaces) ? spaces : [], 'Breezer');
  if (!route) return;
  const { target } = route;
  if (target === 'popup') return api.windows.create({ url, type: 'popup', width: 620, height: 720, focused: true });
  if (target === 'window') return api.windows.create({ url, type: 'normal', focused: true });
  const windowId = tab.windowId;
  if (isGroupTarget(target)) return openInGroup(api, windowId, target, url);
  const opened = await api.tabs.create({ url, windowId, active: true });
  if (target === 'tab') return;
  // The sidebar owns live membership. It also consumes this session
  // request during startup if the message arrived before it was ready.
  await api.storage.session.set({
    [`workspace.open-space.${windowId}`]: { spaceId: target.slice(6), tabId: opened.id },
  });
  await api.runtime.sendMessage({ type: 'breezer.workspace.open-space', windowId }).catch(() => {});
}

export function registerLinkRouting(api) {
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.remove(menuId, () => {
      void api.runtime.lastError;
      api.contextMenus.create({ id: menuId, title: 'Open link with rules', contexts: ['link'],
        documentUrlPatterns: web, targetUrlPatterns: web });
    });
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== menuId || !tab?.active || tab.incognito || info.pageUrl !== tab.url || !parseWeb(tab.url)) return;
    return openLink(api, info, tab).catch(() => console.warn('Could not open link with rules.'));
  });
}
