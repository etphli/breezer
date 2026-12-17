import { WorkspaceStore, addFolder, resolveSpaceId, spaceById, uid, windowStateKey } from './workspace-store.js';

const listUrl = /^https:\/\/github\.com\/(?:([\w.-]+\/[\w.-]+)\/)?pulls\/?(?:[?#].*)?$/;
const liveKey = 'prFolders.live';
const actions = new Map([
  ['breezer-pr-live', 'Keep PR folder updated while this list is visible'],
  ['breezer-pr-live-unfinished', 'Keep open PRs updated while this list is visible'],
  ['breezer-pr-stop', 'Stop live PR folder updates'],
  ['breezer-pr-refresh', 'Refresh PR folder from visible results'],
  ['breezer-pr-unfinished', 'Refresh PR folder without closed or merged PRs'],
]);
const repositoryActions = new Map([
  ['breezer-pr-stack', 'Set PR stack order for this repository…'],
  ['breezer-pr-exclude', 'Exclude this repository from future PR folder refreshes'],
  ['breezer-pr-restore', 'Include this repository in future PR folder refreshes'],
]);

// Separate profile-local keys keep changes to different repositories independent.
const exclusionKey = repo => 'prFolders.excluded.' + repo.toLowerCase();
const stackKey = repo => 'prFolders.stack.' + repo.toLowerCase();

// Runs in the isolated world of the clicked document. Only read rendered
// result titles, explicit dependency links and state icons. Page filters (including -repo:) apply as-is.
export function readPullRequests(expected, token) {
  if (token && !globalThis.breezerPrList?.matches(token)) return;
  if (document.hidden || location.href !== expected || location.origin !== 'https://github.com') return;
  const main = document.querySelector('main');
  if (!main || main.matches('[aria-busy="true"]') || main.querySelector('[aria-busy="true"]')) return;
  const results = new Map();
  const rowSelector = '.js-issue-row, [id^="issue_"], [data-testid="list-row"]';
  const byRow = new Map();
  for (const link of main.querySelectorAll('a[href*="/pull/"]')) {
    const row = link.closest(rowSelector) || link.closest('[role="listitem"], li, tr');
    if (!row || !link.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
        !link.getClientRects().length || link.closest('[aria-hidden="true"], [hidden]')) continue;
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?(?:[?#].*)?$/.exec(link.href);
    if (!match) continue;
    const [, repo, number] = match;
    const url = 'https://github.com/' + repo + '/pull/' + number;
    if (!byRow.has(row)) byRow.set(row, { titles: new Map(), parents: new Set() });
    const { titles, parents } = byRow.get(row);
    const label = link.getAttribute('aria-label')?.trim() || '';
    const dependency = /^(?:depends on|blocked by)\s*:?\s*(?:pull request )?#(\d+)$/i.exec(label);
    const context = link.closest('[aria-label="Depends on" i], [aria-label="Blocked by" i]');
    if (link.matches('[rel~="depends-on"]') || (context && context !== row && row.contains(context)) || dependency) {
      if (dependency && dependency[1] !== number) byRow.get(row).ambiguous = true;
      parents.add(url.toLowerCase());
      continue;
    }
    const title = (link.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160).toWellFormed();
    if (title && !titles.has(url.toLowerCase())) titles.set(url.toLowerCase(), { url, repo, number, title });
  }
  for (const [row, { titles, parents, ambiguous = false }] of byRow) {
    if (titles.size !== 1) continue;
    const [[key, result]] = titles;
    if (results.has(key)) {
      results.get(key).ambiguous = true;
      continue;
    }
    const completed = Boolean(row.querySelector('.octicon-git-merge, .octicon-git-pull-request-closed, [aria-label="Merged"], [aria-label="Closed"], [aria-label="Merged pull request" i], [aria-label="Closed pull request" i]'));
    results.set(key, { ...result, completed, ambiguous, parents: [...parents] });
    if (results.size > 200) return;
  }
  return [...results.values()];
}

// Only linear components have one unambiguous review order. Emit each
// chain at its first result, leaving unrelated rows in their original order.
function orderStacks(group, manual = []) {
  const visible = new Map(group.map(row => [row.url.toLowerCase(), row]));
  const children = new Map(group.map(row => [row, []]));
  const hasParent = new Set();
  const chosen = new Set(manual);
  for (const row of group) {
    if (chosen.has(row.number)) continue;
    for (const url of row.parents ?? []) {
      const parent = visible.get(url);
      if (!parent || chosen.has(parent.number)) continue;
      children.get(parent).push(row);
      hasParent.add(row);
    }
  }
  const stacks = new Map();
  const selected = manual.map(n => group.find(row => row.number === n)).filter(Boolean);
  for (const row of selected) stacks.set(row, selected);
  for (const root of group) {
    if (hasParent.has(root) || stacks.has(root) || !children.get(root).length) continue;
    const chain = [];
    for (let row = root; row; row = children.get(row)[0]) {
      if (row.ambiguous || children.get(row).length > 1 ||
          (row.parents?.length ?? 0) !== (chain.length ? 1 : 0)) {
        chain.length = 0;
        break;
      }
      chain.push(row);
    }
    for (const row of chain) stacks.set(row, chain);
  }
  const emitted = new Set();
  return group.flatMap(row => {
    const stack = stacks.get(row);
    if (!stack) return [row];
    if (emitted.has(stack)) return [];
    emitted.add(stack);
    return stack;
  });
}

export function refreshPrFolder(store, spaceId, rows, hideCompleted, excluded = new Set(), session, orders = new Map()) {
  if (!rows?.length) return;
  const groups = new Map();
  for (const row of rows) {
    if (hideCompleted && row.completed) continue;
    const key = row.repo.toLowerCase();
    if (excluded.has(key)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  // The workspace normalizer retains IDs but discards arbitrary metadata.
  // Scope ownership to one folder so moving a pin out releases it.
  const space = spaceById(store, spaceId);
  let folder = space.pinned.find(node => node.kind === 'folder' && node.id.startsWith('pr-folder-'));
  if (session?.folderId && folder?.id !== session.folderId) return;
  if (!folder) {
    if (!groups.size) return 0;
    folder = addFolder(store, spaceId, 'GitHub PRs');
    folder.id = uid('pr-folder');
  }
  const prefix = folder.id + '-item';
  const managed = new Map();
  const personal = [];
  for (const entry of folder.children) {
    // “Pin this page instead” retains the ID. Only manage the original PR.
    const pr = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/.exec(entry.url);
    if (entry.id.startsWith(prefix + '-') && !entry.customTitle && pr &&
        entry.title.startsWith(pr[1] + '#' + pr[2] + ' · ')) managed.set(entry.url, entry);
    else personal.push(entry);
  }
  // A disappearing result can return. A pin removed or repurposed by the
  // user stays dismissed until the next explicit refresh.
  const dismissed = new Set(session?.dismissed);
  for (const [url, id] of session?.previous ?? []) {
    if (managed.get(url)?.id !== id) dismissed.add(url.toLowerCase());
  }
  const saved = new Set(personal.map(entry => entry.url.toLowerCase()));
  const entries = [];
  for (const [key, group] of groups) {
    const visible = group.filter(({ url }) => !saved.has(url.toLowerCase()) && !dismissed.has(url.toLowerCase()));
    for (const { url, repo, number, title } of orderStacks(visible, orders.get(key))) {
      const entry = managed.get(url) ?? { kind: 'entry', id: uid(prefix), url };
      entry.title = (repo + '#' + number + ' · ' + title).slice(0, 200).toWellFormed();
      entries.push(entry);
    }
  }
  folder.children = [...entries, ...personal];
  if (session) {
    session.folderId = folder.id;
    session.previous = entries.map(entry => [entry.url, entry.id]);
    session.dismissed = [...dismissed];
  }
  return entries.length;
}

// Injected only after a menu click. Keep the exact URL (including private
// filters) in this document. Messages carry no page data or workspace IDs.
function watchList(expected, token) {
  globalThis.breezerPrList?.stop();
  if (document.hidden || location.href !== expected) return false;
  const events = new AbortController();
  const options = { signal: events.signal };
  let timer;
  const observer = new MutationObserver(records => {
    // Ignore unrelated page chrome, including our own status messages.
    if (records.some(record => record.target.parentElement?.closest('main') ||
        record.target.matches?.('main') || [...record.addedNodes].some(node =>
          node.matches?.('main') || node.querySelector?.('main')))) changed();
  });
  function stop() {
    if (events.signal.aborted) return;
    clearTimeout(timer);
    observer.disconnect();
    events.abort();
    delete globalThis.breezerPrList;
    chrome.runtime.sendMessage({ type: 'pr-list-ended', token }).catch(() => {});
  }
  function changed() {
    if (location.href !== expected) return stop();
    if (document.hidden || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (location.href !== expected) return stop();
      if (!document.hidden) chrome.runtime.sendMessage({ type: 'pr-list-changed', token }).catch(stop);
    }, 250);
  }
  function visibility() {
    observer.disconnect();
    clearTimeout(timer);
    timer = undefined;
    if (document.hidden) return;
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true,
      attributeFilter: ['href', 'aria-busy', 'aria-hidden', 'aria-label', 'hidden', 'rel', 'class', 'style'],
    });
    changed();
  }
  globalThis.breezerPrList = { stop, matches: id => token === id && location.href === expected };
  document.addEventListener('visibilitychange', visibility, options);
  window.addEventListener('pagehide', stop, options);
  window.navigation?.addEventListener('currententrychange', () => {
    if (location.href !== expected) stop();
  }, options);
  visibility();
  return true;
}

function currentTab(live, tab) {
  return live.active && !live.incognito && !live.pendingUrl &&
    live.windowId === tab.windowId && live.url === tab.url;
}

function documentTarget(session) {
  return { tabId: session.tabId, documentIds: [session.documentId] };
}

async function stopWatching(api, session) {
  if (!session) return;
  await api.storage.session.remove(liveKey);
  await api.scripting.executeScript({
    target: documentTarget(session), args: [session.token],
    func: token => {
      if (globalThis.breezerPrList?.matches(token)) globalThis.breezerPrList.stop();
    },
  }).catch(() => {}); // The original document may already be gone.
}

async function refresh(api, tab, hideCompleted, session, valid = () => true) {
  const target = session ? documentTarget(session) : { tabId: tab.id };
  const [{ result: rows, documentId }] = await api.scripting.executeScript({
    target, func: readPullRequests, args: session ? [tab.url, session.token] : [tab.url],
  });
  if (!valid() || !currentTab(await api.tabs.get(tab.id), tab)) return;
  let message = 'Couldn’t read the PR list. Let it finish loading and try again.';
  if (rows?.length === 0) message = 'No PRs found. Your folder is unchanged.';
  if (rows?.length) {
    try {
      const repos = new Set(rows.map(row => row.repo.toLowerCase()));
      const flags = await api.storage.local.get([...repos].flatMap(repo => [exclusionKey(repo), stackKey(repo)]));
      const orders = new Map([...repos].map(repo => [repo, flags[stackKey(repo)]]));
      const excluded = new Set([...repos].filter(repo => flags[exclusionKey(repo)] === true));
      const workspace = new WorkspaceStore({ storage: api.storage });
      const count = await workspace.update(async (store, members) => {
        const key = windowStateKey(tab.windowId);
        const state = (await api.storage.session.get(key))[key];
        const selected = state?.activeSpaceId ?? members.tabs[tab.id]?.s;
        const spaceId = resolveSpaceId(store, selected);
        if (session) {
          if (spaceId !== session.spaceId || (selected && selected !== spaceId)) return;
          const [check] = await api.scripting.executeScript({
            target, args: [session.token],
            func: token => !document.hidden && globalThis.breezerPrList?.matches(token),
          });
          if (!check?.result || !currentTab(await api.tabs.get(tab.id), tab)) return;
        }
        if (!valid()) return;
        return refreshPrFolder(store, spaceId, rows, hideCompleted, excluded, session, orders);
      });
      if (session && count !== undefined && valid()) await api.storage.session.set({ [liveKey]: session });
      message = count ? `Refreshed ${count} pull request${count === 1 ? '' : 's'}` : 'No matching PRs to add.';
    } catch {
      message = 'Couldn’t save the PR folder. Try refreshing again.';
    }
  }
  if (!session) await showStatus(api, { ...target, documentIds: [documentId] }, message);
}

async function startWatching(api, tab, hideCompleted, valid) {
  const key = windowStateKey(tab.windowId);
  const state = (await api.storage.session.get(key))[key];
  const { store, members } = await new WorkspaceStore({ storage: api.storage }).read();
  const spaceId = state?.activeSpaceId ?? members.tabs[tab.id]?.s ?? store.spaces[0].id;
  if (!spaceById(store, spaceId) || !currentTab(await api.tabs.get(tab.id), tab) || !valid()) return;
  const folder = spaceById(store, spaceId).pinned.find(node => node.kind === 'folder' && node.id.startsWith('pr-folder-'));
  const token = crypto.randomUUID();
  const [watch] = await api.scripting.executeScript({
    target: { tabId: tab.id }, func: watchList, args: [tab.url, token],
  });
  if (!watch?.result || !watch.documentId) return;
  const session = { token, tabId: tab.id, windowId: tab.windowId, documentId: watch.documentId, spaceId, hideCompleted };
  if (folder) session.folderId = folder.id;
  try {
    await api.storage.session.set({ [liveKey]: session });
  } catch {
    await stopWatching(api, session);
    return showStatus(api, documentTarget(session), 'Couldn’t start live PR updates.');
  }
  await showStatus(api, documentTarget(session), 'Live PR updates enabled for this list while visible.');
}

async function setStack(api, tab, repo) {
  const key = stackKey(repo);
  const saved = (await api.storage.local.get(key))[key] ?? [];
  if (!currentTab(await api.tabs.get(tab.id), tab)) return;
  const [{ documentId, result }] = await api.scripting.executeScript({
    target: { tabId: tab.id }, args: [tab.url, repo, saved.join(', ')],
    func: (expected, name, order) => {
      if (document.hidden || location.href !== expected) return;
      return prompt('Enter PR numbers for ' + name + ' in review order, base first (e.g. 12, 15, 18). Leave blank to clear.', order);
    },
  });
  if (typeof result !== 'string' || !currentTab(await api.tabs.get(tab.id), tab)) return;
  const numbers = result.trim().split(/[\s,]+/).map(n => n.replace(/^#/, ''));
  let message = 'Enter 2–200 different PR numbers separated by commas.';
  if (!result.trim()) {
    await api.storage.local.remove(key);
    message = 'Stack cleared. Refresh the PR folder to apply.';
  } else if (numbers.length >= 2 && numbers.length <= 200 && new Set(numbers).size === numbers.length &&
      numbers.every(n => /^[1-9]\d{0,15}$/.test(n))) {
    await api.storage.local.set({ [key]: numbers });
    message = 'Stack saved. Refresh the PR folder to apply.';
  }
  await showStatus(api, { tabId: tab.id, documentIds: [documentId] }, message);
}

async function setExcluded(api, tab, repo, exclude) {
  if (!currentTab(await api.tabs.get(tab.id), tab)) return;
  let message;
  try {
    const key = exclusionKey(repo);
    if (exclude) await api.storage.local.set({ [key]: true });
    else await api.storage.local.remove(key);
    message = exclude ? 'Repository excluded from future PR refreshes.' : 'Repository included in future PR refreshes.';
  } catch {
    message = 'Couldn’t save the repository preference. Try again.';
  }
  await showStatus(api, { tabId: tab.id }, message);
}

async function showStatus(api, target, message) {
  await api.scripting.executeScript({
    target, args: [message],
    func: text => {
      const note = document.createElement('div');
      note.setAttribute('role', 'status');
      note.style.cssText = 'position:fixed;z-index:2147483647;bottom:24px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:10px;background:Canvas;color:CanvasText;box-shadow:0 2px 14px #0003;font:14px system-ui;pointer-events:none';
      note.textContent = text;
      document.documentElement.append(note);
      setTimeout(() => note.remove(), 3500);
    },
  });
}

export function registerPrFolders(api) {
  api.runtime.onInstalled.addListener(() => {
    for (const [id, title] of [...actions, ...repositoryActions]) {
      api.contextMenus.remove(id, () => {
        void api.runtime.lastError;
        const documentUrlPatterns = ['https://github.com/*/*/pulls*'];
        if (actions.has(id)) documentUrlPatterns.push('https://github.com/pulls*');
        api.contextMenus.create({ id, title, contexts: ['page'], documentUrlPatterns });
      });
    }
  });
  // Serialize updates across tabs. Session storage survives worker restarts.
  // A new click immediately invalidates an in-flight scan.
  let pending = Promise.resolve();
  let generation = 0;
  function enqueue(task) {
    const id = generation;
    pending = pending.then(() => task(() => id === generation)).catch(() => {});
    return pending;
  }
  const current = async () => (await api.storage.session.get(liveKey))[liveKey];
  api.runtime.onMessage?.addListener((message, sender, respond) => {
    if (!['pr-list-changed', 'pr-list-ended'].includes(message?.type) || sender.frameId !== 0 ||
        !sender.tab || sender.tab.incognito) return;
    enqueue(async valid => {
      const session = await current();
      if (!session || !valid() || message.token !== session.token || sender.documentId !== session.documentId ||
          sender.tab.id !== session.tabId || sender.tab.windowId !== session.windowId) return;
      if (message.type === 'pr-list-ended') return api.storage.session.remove(liveKey);
      if (!sender.tab.active || sender.tab.pendingUrl || sender.url !== sender.tab.url ||
          !listUrl.test(sender.url) || !currentTab(await api.tabs.get(session.tabId), sender.tab)) return;
      await refresh(api, sender.tab, session.hideCompleted, session, valid);
    }).then(() => respond());
    return true;
  });
  api.tabs.onRemoved?.addListener(tabId => enqueue(async () => {
    if ((await current())?.tabId === tabId) await api.storage.session.remove(liveKey);
  }));
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.active || tab.incognito || info.frameId || info.pageUrl !== tab.url) return;
    const list = listUrl.exec(tab.url);
    if (!list) return;
    if (repositoryActions.has(info.menuItemId) && list[1]) {
      if (info.menuItemId === 'breezer-pr-stack') return setStack(api, tab, list[1]).catch(() => {});
      return setExcluded(api, tab, list[1], info.menuItemId === 'breezer-pr-exclude').catch(() => {});
    }
    if (!actions.has(info.menuItemId)) return;
    if (tab.pendingUrl) return;
    generation++;
    return enqueue(async valid => {
      if (api.runtime.onMessage) await stopWatching(api, await current());
      if (!valid()) return;
      if (info.menuItemId === 'breezer-pr-stop') return showStatus(api, { tabId: tab.id }, 'Live PR updates stopped.');
      if (info.menuItemId.startsWith('breezer-pr-live')) {
        return startWatching(api, tab, info.menuItemId.endsWith('-unfinished'), valid);
      }
      return refresh(api, tab, info.menuItemId === 'breezer-pr-unfinished', undefined, valid);
    });
  });
}
