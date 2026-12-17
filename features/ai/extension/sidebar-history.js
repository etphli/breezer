// One history per sidebar document. Only retain the edited row, its neighbours
// and (for dissolving a folder) the identities of the promoted children.
import { findNode, MAX_FAVORITES, normalizeStore, removeNode, spaceById, uid } from './workspace-store.js';

const MAX_EDITS = 32;
const MAX_CHILDREN = 512;
const fields = ['name', 'color', 'section', 'url', 'title', 'customTitle'];

function snapshot(found, normalize = false) {
  if (!found) return null;
  const { node, list, index, space, folder } = found;
  // Compare against what the next transaction will read. For example, rename
  // accepts 120 characters but stored folder names normalize to 80.
  let value = node;
  if (normalize) {
    value = space
      ? normalizeStore({ version: 1, spaces: [{ id: space.id, pinned: [{ ...node, children: [] }] }] }).spaces[0].pinned[0]
      : normalizeStore({ version: 1, favorites: [node] }).favorites[0];
    check(value);
  }
  const { id, children, ...row } = value;
  return {
    row, space: space?.id, folder: folder?.id,
    left: list[index - 1]?.id, right: list[index + 1]?.id,
  };
}

function sameParent(a, b) {
  return a.space === b.space && a.folder === b.folder;
}

function moved(a, b) {
  return !sameParent(a, b) || a.left !== b.left || a.right !== b.right;
}

function check(ok) {
  if (!ok) throw new Error('The sidebar changed. This edit can no longer be applied safely.');
}

function container(store, position) {
  if (!position.space) return store.favorites;
  const root = spaceById(store, position.space)?.pinned;
  check(root);
  if (!position.folder) return root;
  const folder = root.find(node => node.id === position.folder);
  check(folder?.kind === 'folder');
  return folder.children;
}

// Independent insertions can shift numeric indexes. Require the original
// neighbours to still bracket the item or destination in the same order.
function bounds(list, position) {
  const left = position.left ? list.findIndex(node => node.id === position.left) : -1;
  const right = position.right ? list.findIndex(node => node.id === position.right) : list.length;
  check((!position.left || left >= 0) && right > left);
  return { left, right };
}

function insert(store, position, node, children = []) {
  const list = container(store, position);
  const { left, right } = bounds(list, position);
  check(list !== store.favorites || list.length < MAX_FAVORITES);
  let index = position.right ? right : left + 1;
  if (children.length) {
    index = list.findIndex(child => child.id === children[0]);
    check(index > left && index + children.length <= right);
    check(children.every((id, offset) => list[index + offset]?.id === id));
    node.children = list.splice(index, children.length);
  }
  list.splice(index, 0, node);
}

function apply(store, edit, from, to) {
  const { id, children } = edit;
  const found = findNode(store, id);
  if (!from) {
    // Sync tombstones are permanent. Keep surviving child identities intact.
    check(!found && !spaceById(store, id));
    const node = { ...to.row, id: uid(to.row.kind === 'folder' ? 'f' : 'e') };
    if (node.kind === 'folder') node.children = [];
    insert(store, to, node, children);
    return node.id;
  }

  const current = snapshot(found);
  check(current && current.row.kind === from.row.kind && sameParent(current, from));
  const { node, list, index } = found;
  const relocating = !to || moved(from, to);
  if (relocating) {
    const { left, right } = bounds(list, from);
    check(left < index && index < right);
  }
  if (!to) {
    check(fields.every(key => node[key] === from.row[key]));
    if (node.children) {
      check(node.children.length === children.length && children.every((child, i) => child === node.children[i].id));
    }
    removeNode(store, id);
    return id;
  }

  // Keep concurrent changes to fields outside this edit, including open state.
  for (const key of fields) {
    if (from.row[key] === to.row[key]) continue;
    check(node[key] === from.row[key]);
    if (to.row[key] === undefined) delete node[key];
    else node[key] = to.row[key];
  }
  if (relocating) {
    list.splice(index, 1);
    insert(store, to, node);
  }
  return id;
}

function remap(edit, oldId, newId) {
  if (edit.id === oldId) edit.id = newId;
  for (const position of [edit.before, edit.after]) {
    if (!position) continue;
    for (const key of ['folder', 'left', 'right']) {
      if (position[key] === oldId) position[key] = newId;
    }
  }
  const index = edit.children.indexOf(oldId);
  if (index >= 0) edit.children[index] = newId;
}

export function createSidebarHistory(workspace) {
  const past = [], future = [];
  // Publish stack changes only after the corresponding storage write succeeds.
  // Serialize rapid keyboard repeats, including the gap after lock release.
  let tail = Promise.resolve();
  function enqueue(task) {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
  }

  // Existing row edits supply id. Creation callbacks return the new row.
  function edit(fn, { id, label, tabId, spaceId }) {
    return enqueue(async () => {
      let frame;
      const result = await workspace.update(async (store, members) => {
        const found = id && findNode(store, id);
        if (id) check(found);
        const before = snapshot(found);
        const original = found?.node;
        const value = await fn(store, members);
        const key = id ?? value?.id;
        const after = key ? snapshot(findNode(store, key), true) : null;
        if (!before && !after) return value;
        if (before && after && !moved(before, after) && fields.every(k => before.row[k] === after.row[k])) return value;
        const children = !after ? original.children : null;
        if (children?.length > MAX_CHILDREN) frame = null;
        else frame = { token: Symbol(), id: key, label, tabId, spaceId, before, after, children: children?.map(child => child.id) ?? [] };
        return value;
      });
      if (frame !== undefined) {
        future.length = 0;
        if (!frame) past.length = 0;
        else {
          past.push(frame);
          if (past.length > MAX_EDITS) past.shift();
        }
      }
      return result;
    });
  }

  function replay(source, target, token) {
    return enqueue(async () => {
      const frame = source.at(-1);
      if (!frame || (token !== undefined && token !== frame.token)) return null;
      const { before, after, id, label, tabId, spaceId } = frame;
      const [from, to] = source === past ? [after, before] : [before, after];
      const next = await workspace.update(store => apply(store, frame, from, to));
      if (next !== id) {
        for (const item of [...past, ...future]) remap(item, id, next);
      }
      target.push(source.pop());
      return { id: next, label, tabId, spaceId: spaceId ?? (to ?? from).space, present: !!to, kind: (to ?? from).row.kind };
    });
  }

  return {
    edit,
    get undoLabel() { return past.at(-1)?.label ?? null; },
    get redoLabel() { return future.at(-1)?.label ?? null; },
    get token() { return past.at(-1)?.token ?? null; },
    undo: token => replay(past, future, token),
    redo: () => replay(future, past),
  };
}
