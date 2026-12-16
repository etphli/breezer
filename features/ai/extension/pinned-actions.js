import { visibleTabs } from './workspace-store.js';

const inSplit = tab => Number.isInteger(tab.splitViewId) && tab.splitViewId >= 0;

export function pinnedActions({ entry, tab, state, api, activate, setRecord, createTab, showToast }) {
  if (!tab) return [];
  const { id, splitViewId } = tab;
  const linked = () => state.tabs.has(id) && state.records[id]?.e === entry.id;
  const action = (label, icon, run) => ({
    label, icon,
    async run() {
      try {
        const current = await api.tabs.get(id);
        if (!linked() || current.windowId !== state.windowId || current.splitViewId !== splitViewId) {
          return showToast('The tab changed. Reopen its menu.');
        }
        await run(current);
      } catch (error) {
        showToast(error.message || 'The tab action failed.');
      }
    },
  });

  const items = [];
  if (!inSplit(tab)) {
    items.push(action('Move live tab to Today', 'window', async current => {
      const spaceId = state.activeSpaceId;
      // Keep the original WebContents. The vacant tile opens its saved URL
      // lazily through openEntry, so there is no replacement load to fail.
      if (current.pinned) {
        const updated = await api.tabs.update(id, { pinned: false });
        if (!updated || updated.pinned || updated.windowId !== state.windowId) {
          return showToast('Couldn’t confirm the tab was unpinned.');
        }
      }
      // onUpdated normally unlinks first. Never overwrite a newer binding.
      if (linked()) setRecord(id, { s: spaceId, e: '' });
    }));
  } else {
    const partner = [...state.tabs.values()].find(other => other.id !== id && other.splitViewId === splitViewId);
    if (partner) items.push(action('Focus other pane', 'split', async () => {
      const other = await api.tabs.get(partner.id);
      if (other.windowId !== state.windowId || other.splitViewId !== splitViewId) {
        return showToast('The other pane changed.');
      }
      await activate(other.id);
    }));
    // workspace.js already offers Exit Split View through the native bridge.
    if (!api.breezerPrivate?.toggleSplitView && typeof api.tabs.unsplit === 'function') {
      items.push(action('Exit Split View', 'split', () => api.tabs.unsplit(splitViewId)));
    }
  }

  if (tab.active) items.push(action('Switch away and keep open', 'space', async current => {
    if (!current.active) return;
    const next = visibleTabs(state.model).find(other => other.id !== id && state.tabs.has(other.id)
      && (!inSplit(current) || other.splitViewId !== splitViewId));
    if (next) await activate(next.id);
    else await createTab();
  }));
  return items;
}
