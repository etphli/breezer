// History and advice never enter the
// synced workspace. Session storage also prevents browser group IDs being reused
// after restart and keeps closed page URLs off disk.
import { hostLabel, isOpenableUrl, spaceById, uid } from './workspace-store.js';

const site = url => /^https?:\/\//i.test(url) ? hostLabel(url).toLowerCase() : '';
const group = tab => tab.groupId >= 0 ? tab.groupId : -1;
const count = n => `${n} ${n === 1 ? 'tab' : 'tabs'}`;

function protectedTab(tab) {
  return tab.active || tab.audible || tab.incognito || tab.pendingUrl || tab.status === 'loading'
    || tab.autoDiscardable === false || tab.capturing || tab.sharingState?.camera
    || tab.sharingState?.microphone || tab.sharingState?.screen || tab.hasUnsavedChanges
    || tab.splitViewId >= 0 || !isOpenableUrl(tab.url);
}

export function canSleep(tab) {
  return !protectedTab(tab) && !tab.discarded && Boolean(site(tab.url));
}

export function cleanupTargets(tabs, { duplicates = false, before = Infinity } = {}) {
  const ordinary = tabs.filter(tab => !tab.pinned && !tab.incognito);
  const keep = new Map();
  if (duplicates) {
    // Exact URL including fragment. Two different routes in an SPA need not
    // represent the same work. A selected tab wins over a more recent visit.
    const rank = tab => tab.active ? 2 : tab.highlighted || tab.selected ? 1 : 0;
    for (const tab of ordinary) {
      const previous = keep.get(tab.url);
      if (!previous || rank(tab) > rank(previous)
          || (rank(tab) === rank(previous) && (tab.lastAccessed || 0) > (previous.lastAccessed || 0))) {
        keep.set(tab.url, tab);
      }
    }
  }
  return ordinary.filter(tab => !protectedTab(tab)
    && (!duplicates || (site(tab.url) && keep.get(tab.url) !== tab))
    && (before === Infinity || (tab.lastAccessed > 0 && tab.lastAccessed < before)));
}

// Preserve live pin bindings, custom labels, curated folder contents and
// favorites. A folder containing only one site can accept further loose pins.
export function tidyPins(store, spaceId, linked) {
  const space = spaceById(store, spaceId);
  if (!space) throw new Error('This space no longer exists.');
  const before = structuredClone(space.pinned);
  const bySite = new Map();
  const seen = new Set();
  const loose = new Map();
  for (const node of space.pinned) {
    if (node.kind === 'folder') {
      const hosts = new Set(node.children.map(child => site(child.url)));
      const [host] = hosts;
      if (host && hosts.size === 1 && !bySite.has(host)) bySite.set(host, node);
      if (!node.children.length) bySite.set(node.name.toLowerCase(), node);
      for (const child of node.children) seen.add(child.url);
    } else if (linked.has(node.id) || node.customTitle) seen.add(node.url);
  }
  const remove = new Set();
  for (const node of space.pinned) {
    if (node.kind === 'folder') continue;
    const host = site(node.url);
    if (!host) continue;
    if (seen.has(node.url) && !linked.has(node.id) && !node.customTitle) {
      remove.add(node.id);
      continue;
    }
    seen.add(node.url);
    if (!loose.has(host)) loose.set(host, []);
    loose.get(host).push(node);
  }
  const replacements = new Map();
  for (const [host, entries] of loose) {
    let folder = bySite.get(host);
    if (!folder && entries.length < 2) continue;
    if (!folder) {
      folder = { kind: 'folder', id: uid('f'), name: host.slice(0, 80), open: true, children: [] };
      replacements.set(entries[0].id, folder);
    }
    for (const entry of entries) {
      folder.children.push(entry);
      remove.add(entry.id);
    }
  }
  if (!remove.size) return null;
  space.pinned = space.pinned.flatMap(node => replacements.get(node.id) || (remove.has(node.id) ? [] : [node]));
  const after = JSON.stringify(space.pinned);
  const surviving = new Set(space.pinned.flatMap(node => node.children || [node]).map(entry => entry.id));
  return draft => {
    const current = spaceById(draft, spaceId);
    if (!current || JSON.stringify(current.pinned) !== after) throw new Error('Pins have changed since Tidy.');
    // A sync tombstone can outlive undo. Give deleted pins new identities.
    for (const entry of before) if (entry.kind === 'entry' && !surviving.has(entry.id)) entry.id = uid('e');
    current.pinned = before;
  };
}

export function sortedTabs(tabs, key) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const buckets = new Map();
  for (const tab of tabs) {
    if (tab.pinned || tab.splitViewId >= 0) continue;
    const id = group(tab);
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push({ tab, value: key === 'site' ? hostLabel(tab.url) : tab.title || tab.url });
  }
  for (const bucket of buckets.values()) bucket.sort((a, b) => collator.compare(a.value, b.value)).reverse();
  return tabs.map(tab => tab.pinned || tab.splitViewId >= 0 ? tab : buckets.get(group(tab)).pop().tab);
}

// Swap within a bucket so intervening groups and other spaces keep their slots.
// Move only eligible IDs, never the intervening tabs.
async function reorder(api, current, desired) {
  const order = current.map(tab => tab.id);
  const positions = new Map(order.map((id, i) => [id, i]));
  for (const [i, tab] of desired.entries()) {
    const j = positions.get(tab.id);
    if (j === i) continue;
    const other = order[i];
    await api.tabs.move(tab.id, { index: current[i].index });
    if (current[j].index > current[i].index + 1) await api.tabs.move(other, { index: current[j].index });
    order[i] = tab.id;
    order[j] = other;
    positions.set(other, j);
    positions.set(tab.id, i);
  }
}

async function recentSessions(api) {
  if (!api.sessions?.getRecentlyClosed) return null;
  return api.sessions.getRecentlyClosed({ maxResults: 25 }).catch(() => null);
}

async function groupDetails(api, targets) {
  const groups = {};
  for (const id of new Set(targets.map(group))) {
    if (id < 0 || !api.tabGroups?.get) continue;
    const info = await api.tabGroups.get(id).catch(() => null);
    if (info) groups[id] = { title: info.title || '', color: info.color, collapsed: info.collapsed };
  }
  return groups;
}

// A remove request can finish before beforeunload is answered, or never
// settle on cancellation. Only count removals observed in the original window.
async function closeTabs(api, tabs, windowId) {
  const waiting = new Map(tabs.map(tab => [tab.id, tab.url]));
  const closed = new Set();
  if (!waiting.size) return closed;
  if (!api.tabs.onRemoved) {
    await api.tabs.remove([...waiting.keys()]).catch(() => {});
    const live = new Set((await api.tabs.query({})).map(tab => tab.id));
    return new Set([...waiting.keys()].filter(id => !live.has(id)));
  }

  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  function settle(id, removed = false) {
    if (!waiting.delete(id)) return;
    if (removed) closed.add(id);
    if (!waiting.size) finish();
  }
  const listeners = [
    [api.tabs.onRemoved, (id, info) => settle(id, info.windowId === windowId && !info.isWindowClosing)],
    [api.tabs.onDetached, id => settle(id)],
    [api.tabs.onReplaced, (_, id) => settle(id)],
    [api.tabs.onUpdated, (id, change) => {
      if (change.url && change.url !== waiting.get(id)) settle(id);
    }],
  ];
  const timeout = setTimeout(finish, 2000);
  try {
    for (const [event, listener] of listeners) event?.addListener(listener);
    // A rejected batch may still have closed some of its tabs.
    void api.tabs.remove([...waiting.keys()]).catch(() => {});
    await done;
  } finally {
    clearTimeout(timeout);
    for (const [event, listener] of listeners) event?.removeListener(listener);
  }
  return closed;
}

export function organization({ api, state, mutate, restoreClosed, showToast, refreshTabs }) {
  const key = `workspace.cleaned.${state.windowId}`;
  const advice = 'workspace.cleanupAdviceHidden';
  const history = async () => ((await api.storage.session.get(key))[key] || [])
    .filter(batch => !batch.pending && batch.items?.length);
  // Sidebar instances for one window share session storage, but not run()'s busy flag.
  const exclusive = action => globalThis.navigator?.locks
    ? navigator.locks.request(key, { ifAvailable: true }, lock => lock ? action() : showToast('Finish the current tab action first.'))
    : action();
  const save = batches => api.storage.session.set({ [key]: batches });
  const query = () => api.tabs.query({ windowId: state.windowId });
  const today = async spaceId => {
    const tabs = await query();
    if (state.activeSpaceId !== spaceId || state.model.space.id !== spaceId) throw new Error('Space changed. Try again.');
    const ids = new Set(state.model.today.map(tab => tab.id));
    return tabs.filter(tab => ids.has(tab.id) && !tab.pinned && !state.records[tab.id]?.e
      && state.records[tab.id]?.s === spaceId).sort((a, b) => a.index - b.index);
  };

  async function restore(id) {
    const batches = await history();
    const batch = batches.find(item => item.id === id);
    if (!batch) return showToast('This cleanup is no longer available.');
    if (!spaceById(state.store, batch.spaceId)) return showToast('The original space no longer exists.');
    if (state.activeSpaceId !== batch.spaceId) return showToast('Return to the original space to restore these tabs.');

    // Manual reopen (including the browser's own Undo) can precede ours.
    // Do not count copies that survived Close duplicates as reopened tabs.
    const live = await today(batch.spaceId);
    const survivors = new Set(batch.survivors);
    const reopened = new Map();
    for (const tab of live) {
      if (!survivors.has(tab.id)) reopened.set(tab.url, (reopened.get(tab.url) || 0) + 1);
    }
    const items = batch.items.filter(item => {
      if (!reopened.get(item.url)) return true;
      reopened.set(item.url, reopened.get(item.url) - 1);
      return false;
    });
    // Claim before opening anything. A reload or failed write after a partial
    // restore must never leave an already-consumed batch available again.
    const rest = batches.filter(item => item.id !== id);
    await save(rest);
    if (!items.length) return showToast('These tabs are already open.');
    const { failed, restored } = await restoreClosed(items, batch.spaceId, batch.groups);
    if (failed.length) {
      batch.items = failed;
      const urls = new Set(failed.map(item => item.url));
      try {
        // A late, unconfirmed tab must count as reopened on the next retry.
        // Only exclude pre-existing tabs and confirmed successes.
        batch.survivors = [...live, ...restored].filter(tab => urls.has(tab.url || tab.pendingUrl)).map(tab => tab.id);
        await save(batches);
      } catch {
        return showToast(`Couldn’t restore ${count(failed.length)} or save a retry. Check Recently Closed.`);
      }
      showToast(`Couldn’t restore ${count(failed.length)}. Try Recently Cleaned again.`);
    }
  }

  async function clean(spaceId, options = {}) {
    const batches = await history();
    const previous = await recentSessions(api);
    const prior = new Set(previous?.map(s => s.tab?.sessionId));
    const tabs = await today(spaceId);
    const targets = cleanupTargets(tabs, options);
    if (!targets.length) return showToast(options.duplicates ? 'No duplicates to close.' : 'No eligible tabs to close.');
    const groups = await groupDetails(api, targets);
    const urls = new Set(targets.map(tab => tab.url));
    const batch = { id: uid('clean'), spaceId, time: Date.now(), groups,
      survivors: tabs.filter(tab => urls.has(tab.url)).map(tab => tab.id),
      items: targets.map(tab => ({ url: tab.url, index: tab.index, groupId: group(tab), sessionId: '' })) };
    // Reserve capacity without publishing candidates or evicting older undo
    // entries if the user cancels, the sidebar reloads or the final write fails.
    await save([{ ...batch, pending: true }, ...batches]);
    let closed;
    try {
      const fresh = new Map(cleanupTargets(await today(spaceId), options).map(tab => [tab.id, tab]));
      const ready = targets.filter(tab => {
        const live = fresh.get(tab.id);
        return live && live.url === tab.url && group(live) === group(tab) && live.index === tab.index;
      });
      closed = await closeTabs(api, ready, state.windowId);
    } catch (error) {
      await save(batches);
      throw error;
    }
    if (!closed.size) {
      await save(batches);
      return showToast('No confirmed closures. Check for pending prompts.');
    }
    batch.items = batch.items.filter((_, i) => closed.has(targets[i].id));
    batch.survivors = batch.survivors.filter(id => !closed.has(id));
    // A failed baseline read cannot establish which sessions are new.
    const recent = previous && await recentSessions(api);
    for (const { tab } of recent || []) {
      if (!tab?.sessionId || prior.has(tab.sessionId) || tab.windowId !== state.windowId) continue;
      const item = batch.items.find(item => !item.sessionId && item.url === tab.url && item.index === tab.index);
      if (item) item.sessionId = tab.sessionId;
    }
    const message = `Closed ${count(closed.size)}.`;
    try {
      await save([batch, ...batches.slice(0, 9)]);
    } catch {
      return showToast(`${message} Couldn’t save Undo. Check Recently Closed.`);
    }
    const skipped = targets.length - closed.size;
    showToast(skipped ? `${message} Skipped ${count(skipped)}.` : message,
      'Undo', () => run(() => exclusive(() => restore(batch.id))));
  }

  async function tidy() {
    const spaceId = state.activeSpaceId;
    const linked = new Set(Object.values(state.records).map(record => record.e));
    const undo = await mutate((store, members) => {
      for (const record of Object.values(members.tabs)) if (record.e) linked.add(record.e);
      return tidyPins(store, spaceId, linked);
    });
    if (undo) showToast('Tidied pins.', 'Undo', () => run(() => mutate(undo)));
    else showToast('Pins are already tidy.');
  }

  async function sort(by, groupId) {
    const spaceId = state.activeSpaceId;
    const scope = async () => (await today(spaceId)).filter(tab => groupId === undefined || group(tab) === groupId);
    const original = await scope();
    const sorted = sortedTabs(original, by);
    if (original.every((tab, i) => tab === sorted[i])) return showToast('Already sorted.');
    await reorder(api, original, sorted);
    await refreshTabs();
    showToast(`Sorted by ${by}.`, 'Undo', () => run(async () => {
      const now = await scope();
      if (now.length !== sorted.length || now.some((tab, i) => tab.id !== sorted[i].id
          || group(tab) !== group(sorted[i]) || tab.index !== original[i].index)) throw new Error('Tabs have changed since sorting.');
      await reorder(api, now, original);
      await refreshTabs();
    }));
  }

  async function sleep(tabs) {
    const eligible = tabs.filter(canSleep);
    if (!eligible.length) return showToast('No eligible background tabs.');
    // Chromium does not expose all calls or dirty editors to extensions.
    if (!globalThis.confirm(`Sleep ${count(eligible.length)}? Save your work and finish calls first. Pages reload when selected and unsaved changes may be lost.`)) return;
    let slept = 0;
    for (const tab of eligible) {
      const live = await api.tabs.get(tab.id).catch(() => null);
      if (!live || live.windowId !== state.windowId || live.url !== tab.url || !canSleep(live)) continue;
      const result = await api.tabs.discard(live.id).catch(() => null);
      if (result?.discarded) slept++;
    }
    const skipped = eligible.length - slept;
    const summary = slept ? `Put ${count(slept)} to sleep.` : '';
    showToast(skipped ? `${summary} Skipped ${count(skipped)} that changed or couldn’t sleep.`.trim() : summary);
  }

  let busy = false;
  async function run(action) {
    if (busy) return showToast('Finish the current tab action first.');
    busy = true;
    try { return await action(); } catch (error) { showToast(error.message); }
    finally { busy = false; }
  }

  return {
    run, tidy, sort, sleep, history, advice,
    clean(options) {
      const spaceId = state.activeSpaceId;
      return exclusive(() => clean(spaceId, options));
    },
    restore: id => exclusive(() => restore(id)),
  };
}
