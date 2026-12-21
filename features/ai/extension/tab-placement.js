import { tabPreference, visibleTabs } from './workspace-store.js';

// Per sidebar window. Keep Chromium's lastAccessed as a cold-start fallback.
// Activations often arrive without a fresh Tab snapshot.
export function createTabPlacement({ state, tabs, createTab, activeTab, activate, now = Date.now }) {
  const origins = new Map();
  const visits = new Map();
  // A single tab update can arrive while its neighbours still have stale
  // indices. Only retire pending moves on a complete window snapshot.
  const planned = new Map();
  const groupMoves = new Map();
  let sequence = 0;
  let settled = 0;
  // A query can start during a group join and return after the move.
  // Only retire moves that had finished before the query began.
  function refreshed(through) {
    for (const [id, plan] of planned) {
      if (plan.settled <= through) planned.delete(id);
    }
  }
  const below = () => state.store?.prefs.belowCurrent;
  const firstToday = () => state.model?.today[0]?.index;
  const after = source => source.pinned ? firstToday() : source.index + 1;
  // Successive children of one source keep their opening order: each joins
  // the end of the run of earlier siblings directly below the source.
  // The result is the child's final index with the child itself excluded,
  // which is what tabs.create and tabs.move expect. Cached indices can be
  // stale after creation (only the new entry is fresh), so use them for
  // relative order only; on a tie the more recently recorded entry was
  // inserted there last and therefore comes first. Pending moves are then
  // replayed in the order they were issued.
  function afterSiblings(source, child, live = null) {
    const seen = live || [...state.tabs.values()];
    const order = new Map(seen.map((tab, i) => [tab.id, i]));
    const others = seen.filter(tab => tab.windowId === source.windowId && tab.id !== child.id)
      .sort((a, b) => a.index - b.index || order.get(b.id) - order.get(a.id));
    for (const [id, plan] of live ? [] : planned) {
      if (!state.tabs.has(id) || plan.until < now()) { planned.delete(id); continue; }
      const at = others.findIndex(tab => tab.id === id);
      if (at >= 0) others.splice(Math.min(plan.index, others.length - 1), 0, ...others.splice(at, 1));
    }
    let index;
    if (source.pinned) {
      const today = new Set((state.model?.today || []).map(tab => tab.id));
      index = others.findIndex(tab => today.has(tab.id));
      if (index < 0) return undefined;
    } else {
      index = others.findIndex(tab => tab.id === source.id) + 1;
      if (!index) return after(source);
    }
    // Younger queued siblings may already be in front of older ones.
    // Look past them, but only use a settled sibling as a live anchor.
    let target = index;
    while (index < others.length && origins.get(others[index].id) === source.id) {
      const sibling = others[index++];
      if (!live || planned.get(sibling.id)?.settled !== Infinity) target = index;
    }
    return target;
  }

  async function place(tab, source) {
    if (!tab || !source || tab.id === source.id || tab.windowId !== source.windowId || tab.pinned) return;
    let target = afterSiblings(source, tab);
    origins.set(tab.id, source.id);
    // Record the destination before any await so rapid siblings see it.
    const plan = { index: target, until: Infinity, settled: Infinity };
    if (target !== undefined && state.tabs.has(tab.id)) planned.set(tab.id, plan);
    // Joining a group appends the new tab. Apply the group's moves in
    // creation order even when a later child has inherited the group.
    const group = source.groupId;
    const previous = group >= 0 && groupMoves.get(group);
    async function move() {
      try {
        if (previous) {
          await previous;
          if (!state.tabs.has(tab.id) || !state.tabs.has(source.id)) return;
          // A close, drag or group join can shift every index while queued.
          // Only overlapping grouped creations need a fresh window snapshot.
          const live = await tabs.query({ windowId: source.windowId });
          const opener = live.find(item => item.id === source.id);
          const child = live.find(item => item.id === tab.id);
          if (!child || child.pinned || opener?.groupId !== group ||
              (child.groupId !== tab.groupId && child.groupId !== group)) {
            planned.delete(tab.id);
            return;
          }
          tab = child;
          target = plan.index = afterSiblings(opener, tab, live);
        }
        if (group >= 0 && group !== tab.groupId && tabs.group) {
          await tabs.group({ groupId: group, tabIds: [tab.id] });
        } else if (tab.index === target) return;
        if (target !== undefined) await tabs.move(tab.id, { index: target });
      } catch {
        // A closed group, drag or detached tab can invalidate the destination.
        if (planned.get(tab.id) === plan) planned.delete(tab.id);
      } finally {
        plan.settled = ++settled;
        plan.until = now() + 2000;
      }
    }
    const pending = move();
    if (!(group >= 0)) return pending;
    groupMoves.set(group, pending);
    await pending;
    if (groupMoves.get(group) === pending) groupMoves.delete(group);
  }

  function planNewTab() {
    const position = tabPreference(state.store.prefs, 'newTabPosition');
    const source = position === 'below' ? activeTab() : null;
    const index = source ? afterSiblings(source, {}) : position === 'top' ? firstToday() : undefined;
    return { source, index };
  }

  async function newTab() {
    const { source, index } = planNewTab();
    const tab = await createTab({ index });
    // A close or detach may have already cleared this tab before create resolved.
    if (source && tab && state.tabs.has(source.id) && state.tabs.has(tab.id)) await place(tab, source);
    return tab;
  }

  // Native new-tab shortcuts and links bypass the sidebar's createTab.
  // Never infer an opener for restores, background pages or arbitrary URLs.
  function created(tab) {
    if (!below() || tab.pinned) return;
    const url = tab.pendingUrl || tab.url || '';
    const source = tab.openerTabId != null ? state.tabs.get(tab.openerTabId)
      : tab.active && /^chrome:\/\/newtab\/?$/.test(url) ? activeTab() : null;
    if (source) void place(tab, source);
  }

  function activated(id, previous, space) {
    if (previous && state.tabs.has(previous.id) && !visits.has(previous.id)) visits.set(previous.id, ++sequence);
    visits.set(id, ++sequence);
    // A native close also activates a tab. Hidden-space activations are
    // already handled by the sidebar's delayed space reconciliation.
    const fallback = state.closeFallback;
    if (!fallback || (space && space !== state.activeSpaceId)) return;
    state.closeFallback = null;
    if (fallback.spaceId === state.activeSpaceId && fallback.until > now()
        && fallback.tabId !== id && state.tabs.has(fallback.tabId)) void activate(fallback.tabId);
  }

  function successor(visible, current, ids) {
    const closing = ids instanceof Set ? ids : new Set(ids);
    const available = tab => !closing.has(tab.id) && state.tabs.has(tab.id);
    const opener = origins.get(current.id) ?? current.openerTabId;
    if (below() && opener != null) {
      const origin = visible.find(tab => tab.id === opener && available(tab));
      if (origin) return origin;
    }
    if (state.store.prefs.closeSuccessor === 'recent') {
      let best, rank = 0, time = 0;
      for (const tab of visible) {
        if (!available(tab)) continue;
        const visit = visits.get(tab.id) || 0;
        const accessed = state.tabs.get(tab.id).lastAccessed || 0;
        if (visit > rank || (visit === rank && accessed > time)) {
          best = tab;
          rank = visit;
          time = accessed;
        }
      }
      if (best) return best;
    }
    const at = visible.findIndex(tab => tab.id === current.id);
    const next = () => visible.slice(at + 1).find(available);
    const previous = () => visible.slice(0, at).findLast(available);
    return state.store.prefs.closeSuccessor === 'above' ? previous() || next() : next() || previous();
  }

  function forget(id) {
    origins.delete(id);
    planned.delete(id);
    visits.delete(id);
  }

  // Replacement retires the old ID without a corresponding removal event.
  tabs?.onReplaced?.addListener((_added, retired) => forget(retired));

  function removed(id, info) {
    const current = state.tabs.get(id);
    if (current?.active && !info.isWindowClosing && state.model) {
      const visible = visibleTabs(state.model);
      if (visible.some(tab => tab.id === id)) {
        const next = successor(visible, current, [id]);
        state.closeFallback = { spaceId: state.activeSpaceId, tabId: next?.id ?? null, until: now() + 800 };
      }
    }
    forget(id);
  }

  return { newTab, planNewTab, created, activated, successor, removed, forget, snapshot: () => settled, refreshed, visitRank: id => visits.get(id) || 0 };
}
