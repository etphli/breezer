const key = 'workspace.peek-pinned.v1';
// The native bridge rejects the entire request above kMaxPeekSources.
const maxSources = 64;

export function createPeekOptions(view, render, showToast) {
  function read() {
    try { return view.localStorage?.getItem(key) === 'true'; }
    catch { return false; }
  }

  let includePins = read();
  view.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    const next = read();
    if (next === includePins) return;
    includePins = next;
    render();
  });

  function menu() {
    const enable = !includePins;
    return {
      label: enable ? 'Enable Peek for pinned tabs' : 'Disable Peek for pinned tabs',
      run() {
        try { view.localStorage.setItem(key, String(enable)); }
        catch { return showToast('Couldn’t save Peek settings.'); }
        includePins = enable;
        render();
      },
    };
  }

  function sourceIds(model) {
    const ids = new Set();
    function add({ tab }) {
      if (Number.isInteger(tab?.id) && tab.id >= 0 && ids.size < maxSources) ids.add(tab.id);
    }
    // Give favourites first claim on capacity, then follow the active space's
    // saved order even when a folder is collapsed. Never infer pins from Today.
    model.favorites.forEach(add);
    if (includePins) {
      for (const node of model.pinned) {
        if (ids.size === maxSources) break;
        if (node.kind === 'folder') node.children.forEach(add);
        else add(node);
      }
    }
    return [...ids].sort((a, b) => a - b);
  }

  return { menu, sourceIds };
}
