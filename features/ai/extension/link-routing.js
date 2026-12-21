import { compactHome, openCompact } from './compact-window.js';

export const ROUTING_KEY = 'linkRouting.v1';
export const CATCH_ALL = '*';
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
// A lone * matches every web link and makes later rules for its source unused.
export function describePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 1024) return null;
  if (pattern === CATCH_ALL) return { kind: 'all' };
  const prefix = parseWeb(pattern);
  if (prefix && !pattern.includes('*')) return { kind: 'prefix', host: prefix.hostname, href: prefix.href };
  const wildcard = pattern.startsWith('*.');
  const host = wildcard ? pattern.slice(2) : pattern;
  if (!/^[\p{L}\p{N}.-]+$/u.test(host) || host.split('.').some(label => !label || /^-|-$/.test(label))) return null;
  const parsed = parseWeb('https://' + host);
  return parsed && { kind: wildcard ? 'subdomains' : 'host', host: parsed.hostname };
}

export function compilePattern(pattern) {
  const shape = describePattern(pattern);
  if (!shape) return null;
  if (shape.kind === 'all') return () => true;
  if (shape.kind === 'prefix') return url => url.href.startsWith(shape.href);
  if (shape.kind === 'subdomains') return url => url.hostname.endsWith('.' + shape.host);
  return url => url.hostname === shape.host;
}

const within = (host, domain) => host.endsWith('.' + domain);

// True when every link that `later` matches is also matched by `earlier`.
// It errs towards false, so a reported overlap is always real.
function covers(earlier, later) {
  if (earlier.kind === 'all') return true;
  if (later.kind === 'all') return false;
  if (earlier.kind === 'host') return later.kind !== 'subdomains' && later.host === earlier.host;
  if (earlier.kind === 'subdomains') return later.host === earlier.host ? later.kind === 'subdomains' : within(later.host, earlier.host);
  return later.kind === 'prefix' && later.href.startsWith(earlier.href);
}

// For each rule, the index of the first earlier rule that always wins over
// it, or -1. Shadowed rules never take effect for that source.
export function shadowedRules(rules) {
  const shapes = (Array.isArray(rules) ? rules : []).map(rule => rule && describePattern(rule.pattern));
  return shapes.map((shape, i) => shape ? shapes.slice(0, i).findIndex((earlier, j) => earlier
    && (!rules[j].source || rules[j].source === rules[i].source) && covers(earlier, shape)) : -1);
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
    return true;
  } finally {
    if (!opened) {
      const tab = await api.tabs.get(blank.id).catch(() => null);
      if (tab && (tab.pendingUrl || tab.url) === 'about:blank') await api.tabs.remove(blank.id);
    }
  }
}

// The settings tester and the link command both use this decision. The
// first matching rule wins. Later matches are reported as `overlaps`. A
// winning rule whose space has gone uses the fallback, never a later rule.
export function resolveRoute(value, config, spaces, source = '') {
  const url = parseWeb(value);
  if (!url) return null;
  const rules = Array.isArray(config?.rules) ? config.rules : [];
  const matches = rules.flatMap((rule, i) => rule && (!rule.source || rule.source === source)
    && compilePattern(rule.pattern)?.(url) ? [i] : []);
  const [index = -1, ...overlaps] = matches;
  const valid = target => isGroupTarget(target) || ['tab', 'window', 'popup'].includes(target)
    || spaces.some(space => space?.id && target === 'space:' + space.id);
  const matched = rules[index]?.target;
  if (valid(matched)) return { index, target: matched, overlaps };
  const target = valid(config?.fallback) ? config.fallback : 'tab';
  return index < 0 ? { index, target, overlaps } : { index: -1, target, overlaps, unavailable: index };
}

const regular = win => win?.type === 'normal' && win.incognito === false;

// Rules open tabs, spaces and groups in the window where the link was
// clicked. From a compact window that is the window it came from. Never let
// Chromium pick another window, which may show a different space or account.
async function sourceHome(api, tab) {
  const win = await api.windows.get(tab.windowId).catch(() => null);
  if (!win || win.id !== tab.windowId || win.incognito !== false) return null;
  if (regular(win)) return { window: win, index: tab.index, sourceId: tab.id };
  if (win.type !== 'popup') return null;
  const home = await compactHome(api, tab);
  return home && { ...home, index: home.index - 1 };
}

async function openSpace(api, windowId, tabId, target) {
  // The sidebar owns live membership. It also consumes this session
  // request during startup if the message arrived before it was ready.
  await api.storage.session.set({
    [`workspace.open-space.${windowId}`]: { spaceId: target.slice(6), tabId },
  });
  await api.runtime.sendMessage({ type: 'breezer.workspace.open-space', windowId }).catch(() => {});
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
  if (target === 'window') return api.windows.create({ url, type: 'normal', focused: true });
  const home = await sourceHome(api, tab);
  if (target === 'popup') {
    const returnTo = home && { windowId: home.window.id, index: home.index + 1, sourceId: home.sourceId };
    return openCompact(api, url, returnTo);
  }
  if (isGroupTarget(target)) {
    if (home && await openInGroup(api, home.window.id, target, url) && home.window.id !== tab.windowId) {
      await api.windows.update(home.window.id, { focused: true }).catch(() => {});
    }
    return;
  }
  if (!home) {
    // A compact window without a recorded origin, or a closed origin.
    const opened = await api.windows.create({ url, type: 'normal', focused: true });
    const tabId = opened?.tabs?.[0]?.id;
    if (target !== 'tab' && Number.isInteger(opened?.id)) await openSpace(api, opened.id, tabId, target);
    return;
  }
  const windowId = home.window.id;
  const opened = await api.tabs.create({ url, windowId, active: true });
  if (home.window.id !== tab.windowId) await api.windows.update(windowId, { focused: true }).catch(() => {});
  if (target !== 'tab') await openSpace(api, windowId, opened.id, target);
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
