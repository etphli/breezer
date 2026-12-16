// A device-local projection of the flat favorites list. Never copy entry data
// into folders or change the order used by numbered browser commands.
const key = 'workspace.favoriteFolders.v1';
const dragKey = 'workspace.favoriteFolders.drag.v1';

function resolveFavoriteFolders(raw, items) {
  const available = new Set(items.map(item => item.entry.id));
  const folders = [];
  const seen = new Set();
  for (const folder of Array.isArray(raw) ? raw : []) {
    if (typeof folder?.id !== 'string' || !folder.id || seen.has(folder.id) ||
        typeof folder.name !== 'string' || !folder.name.trim() || !Array.isArray(folder.ids)) continue;
    seen.add(folder.id);
    const ids = folder.ids.filter(id => available.delete(id));
    if (ids.length) folders.push({ id: folder.id, name: folder.name.trim().slice(0, 60), ids });
  }
  return { folders, visible: items.filter(item => available.has(item.entry.id)) };
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action, className) {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function installFavoriteFolders({ sidebar, openEntry, favoriteTitle, showToast, render }) {
  const strip = element('div', '', 'favorite-folders');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Favorite folders');
  const dialog = element('dialog', '', 'favorite-folder-dialog');
  dialog.setAttribute('aria-labelledby', 'favorite-folder-title');
  sidebar.insertBefore(strip, document.getElementById('space-pane'));
  sidebar.append(dialog);
  strip.addEventListener('wheel', event => event.stopPropagation());
  dialog.addEventListener('wheel', event => event.stopPropagation());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });

  strip.hidden = true;
  let items = [], visible = [], folders = [], source;
  let snapshot = [], indices = [], activeId, lastSource;
  function read(storageKey = key) {
    try { return localStorage.getItem(storageKey); } catch { return null; }
  }
  function refresh() {
    if (dialog.open) dialog.close();
    source = read();
    update(items);
    render();
  }
  source = read();
  let dragEnabled = read(dragKey) === 'true';
  addEventListener('storage', event => {
    if (event.key === dragKey || event.key === null) {
      dragEnabled = read(dragKey) === 'true';
      const toggle = dialog.querySelector('.favorite-folder-drag input');
      if (toggle) toggle.checked = dragEnabled;
    }
    if (event.key === key || event.key === null) refresh();
  });

  function update(next, preparingEdit = false) {
    if (!source && !lastSource && !dialog.open && !preparingEdit) {
      items = visible = next;
      return next;
    }
    const changed = snapshot.length !== next.length || next.some(({ entry }, i) =>
      entry.id !== snapshot[i]?.id || entry.url !== snapshot[i].url || favoriteTitle(entry) !== snapshot[i].title);
    items = next;
    if (changed || source !== lastSource) {
      lastSource = source;
      snapshot = items.map(({ entry }) => ({ id: entry.id, url: entry.url, title: favoriteTitle(entry) }));
      let raw;
      try { raw = JSON.parse(source); } catch { /* Fall back to flat tiles. */ }
      // Prune on the next explicit edit. A temporary removal followed by Undo
      // or an incomplete workspace read must not erase saved membership.
      ({ folders, visible } = resolveFavoriteFolders(raw, items));
      indices = visible.map(item => items.indexOf(item));
      strip.hidden = !folders.length;
      if (dialog.open) dialog.close();
      strip.replaceChildren();
      for (const folder of folders) {
        const tile = button('', () => browse(folder), 'favorite-folder-tile');
        tile.title = folder.name;
        tile.setAttribute('aria-haspopup', 'dialog');
        tile.append(element('span', folder.name), element('small', String(folder.ids.length)));
        strip.append(tile);
      }
      activeId = undefined;
    } else if (folders.length) {
      visible = indices.map(index => items[index]);
    } else {
      visible = items;
    }
    if (folders.length) {
      const current = items.find(item => item.tab?.active)?.entry.id;
      if (current !== activeId) {
        activeId = current;
        folders.forEach((folder, index) => strip.children[index].classList.toggle('active', folder.ids.includes(current)));
      }
    }
    return visible;
  }

  function saveError(message) {
    let error = dialog.querySelector('[role="alert"]');
    if (!error) {
      error = element('p');
      error.setAttribute('role', 'alert');
      dialog.querySelector('form').append(error);
    }
    error.textContent = message;
  }

  function save(next, id) {
    if (read() !== source) {
      dialog.close();
      refresh();
      showToast('Favorite folders changed in another window. Try again.');
      return;
    }
    const value = JSON.stringify(next);
    try { localStorage.setItem(key, value); }
    catch {
      saveError('Couldn’t save favorite folders on this device.');
      return;
    }
    dialog.close();
    source = value;
    update(items);
    render();
    const target = folders.findIndex(folder => folder.id === id);
    (strip.children[Math.max(0, target)] || document.getElementById('organize-tabs'))?.focus();
  }

  function panel(title) {
    const form = element('form');
    const heading = element('h2', title);
    heading.id = 'favorite-folder-title';
    const close = button('×', () => dialog.close());
    close.setAttribute('aria-label', 'Close');
    const header = element('header');
    header.append(heading, close);
    form.append(header);
    dialog.replaceChildren(form);
    if (!dialog.open) dialog.showModal();
    return form;
  }

  function browse(folder) {
    const form = panel(folder.name);
    const search = element('input');
    search.type = 'search';
    search.placeholder = 'Search this folder';
    search.setAttribute('aria-label', search.placeholder);
    const list = element('div', '', 'favorite-folder-list');
    const members = items.filter(item => folder.ids.includes(item.entry.id));
    const results = members.map(({ entry }) => {
      const title = favoriteTitle(entry);
      const row = button(title, () => {
        const item = items.find(current => current.entry.id === entry.id);
        dialog.close();
        if (item) void openEntry(item.entry, item.tab);
      });
      row.title = entry.url;
      list.append(row);
      return { row, text: [title, entry.title, entry.url].join(' ').toLowerCase() };
    });
    const empty = element('p', 'No matching favorites');
    empty.setAttribute('role', 'status');
    empty.hidden = true;
    search.addEventListener('input', () => {
      const query = search.value.toLowerCase().trim();
      for (const { row, text } of results) row.hidden = !text.includes(query);
      empty.hidden = results.some(({ row }) => !row.hidden);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      results.find(({ row }) => !row.hidden)?.row.click();
    });
    const actions = element('footer');
    actions.append(button('Dissolve', () => save(folders.filter(item => item.id !== folder.id))),
      button('Edit folder', () => edit(folder), 'primary'));
    form.append(search, list, empty, actions);
    search.focus();
  }

  function dragPreference() {
    const label = element('label', '', 'favorite-folder-drag');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.checked = dragEnabled;
    toggle.addEventListener('change', () => {
      try {
        localStorage.setItem(dragKey, String(toggle.checked));
        dragEnabled = toggle.checked;
      } catch {
        toggle.checked = dragEnabled;
        saveError('Couldn’t save the drag setting on this device.');
      }
    });
    label.append(toggle, 'Drag favorites onto each other to create folders');
    return label;
  }

  function edit(folder, ids = folder?.ids ?? []) {
    const form = panel(folder ? 'Edit folder' : 'New favorite folder');
    const name = element('input');
    name.placeholder = 'Folder name';
    name.setAttribute('aria-label', name.placeholder);
    name.required = true;
    name.maxLength = 60;
    name.value = folder?.name || '';
    const list = element('div', '', 'favorite-folder-list');
    const choices = items.filter(item => visible.includes(item) || folder?.ids.includes(item.entry.id));
    const checks = choices.map(({ entry }) => {
      const label = element('label');
      const check = element('input');
      check.type = 'checkbox';
      check.value = entry.id;
      check.checked = ids.includes(entry.id);
      label.append(check, element('span', favoriteTitle(entry)));
      list.append(label);
      return check;
    });
    const submit = element('button', folder ? 'Save' : 'Create', 'primary');
    submit.type = 'submit';
    const selected = () => checks.filter(check => check.checked).map(check => check.value);
    const validate = () => { submit.disabled = !name.value.trim() || !selected().length; };
    form.addEventListener('input', validate);
    validate();
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (submit.disabled) return;
      const value = { id: folder?.id ?? crypto.randomUUID(), name: name.value.trim(), ids: selected() };
      save(folder ? folders.map(item => item.id === folder.id ? value : item) : [...folders, value], value.id);
    });
    const actions = element('footer');
    actions.append(button('Cancel', () => dialog.close()), submit);
    form.append(name, element('p', 'Choose favorites to group on this device.'), list, dragPreference(), actions);
    name.focus();
    name.select();
  }

  return {
    update,
    canCreate: () => visible.length > 0,
    dropTarget(drag, tile, rect, x, y) {
      if (!dragEnabled || drag?.item.type !== 'favorite' || drag.copy || tile.classList.contains('leaving')) return;
      // Leave the outer quarters for inserting before or after a tile.
      if (Math.abs(x - rect.left - rect.width / 2) > rect.width / 4 ||
          Math.abs(y - rect.top - rect.height / 2) > rect.height / 3) return;
      const from = drag.item.entry.id;
      const to = tile.dataset.key.slice(2);
      if (from !== to) return { zone: 'favorite-folder', into: tile, ids: [from, to] };
    },
    create(ids = []) {
      if (!visible.length) return;
      update(items, true);
      if (ids.every(id => visible.some(item => item.entry.id === id))) edit(null, ids);
    },
    flatIndex(index) { return folders.length ? indices[index] ?? items.length : index; },
  };
}
