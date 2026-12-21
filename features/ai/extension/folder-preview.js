// Bind once from the sidebar with installFolderPreview({ sidebar, state, openEntry, openItemMenu }).
// Load folder-preview.css after workspace.css. Spread menu() into the folder
// menu. show(folderElement) explicitly searches even with hover off.
const preference = 'workspace.folderHover.v1';
const delayPreference = 'workspace.folderHoverDelay.v1';
export const previewDelays = [['Short', 250], ['Standard', 400], ['Long', 800]];
const pageSize = 24;
// A pointer that drifts within this radius still counts as resting.
const jitter = 4;

function read(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

// The plain tooltip shown when the rich preview will not appear.
export function folderTooltip(name, count) {
  return name + '\n' + count + (count === 1 ? ' tab' : ' tabs');
}

function describe({ entry, tab }) {
  const url = tab?.url || entry.url;
  let domain = '', path = '';
  try {
    const parsed = new URL(url);
    domain = parsed.hostname.replace(/^www\./, '');
    path = parsed.pathname === '/' ? '' : parsed.pathname;
  } catch { /* A saved title can still identify an invalid address. */ }
  const title = [entry.customTitle, tab?.title, entry.title]
    .find(value => value?.trim() && value !== url && value !== entry.url)?.trim() || domain || url || 'Untitled';
  return { title, domain, path, search: [title, entry.title, tab?.title, domain, path].join(' ').toLowerCase() };
}

export function installFolderPreview({ sidebar, state, openEntry, openItemMenu, dwell }) {
  const enabled = () => read(preference) !== 'off';
  // An explicit dwell overrides the saved choice.
  const delay = () => dwell ?? (previewDelays.find(([, ms]) => String(ms) === read(delayPreference))?.[1] ?? 400);
  let timer, anchor, panel, input, observer, keys, pending, rest;
  const cancel = () => { clearTimeout(timer); pending = null; };
  function close() {
    cancel();
    keys?.abort();
    keys = null;
    observer?.disconnect();
    observer = null;
    const old = panel;
    panel = input = anchor = null;
    old?.remove();
  }
  function toggle() {
    close();
    write(preference, enabled() ? 'off' : 'on');
  }
  function menu() {
    const on = enabled(), current = delay();
    return [
      { label: on ? 'Disable folder previews' : 'Enable folder previews', run: toggle },
      ...(on ? [{
        label: 'Preview delay',
        children: previewDelays.map(([label, ms]) => ({
          label: label + ' (' + ms + ' ms)', checked: ms === current, run: () => { close(); write(delayPreference, String(ms)); },
        })),
      }] : []),
    ];
  }
  // Wait until the pointer rests. Movement beyond the jitter radius restarts the delay.
  function arm(node, x, y) {
    clearTimeout(timer);
    pending = node;
    rest = { x, y };
    timer = setTimeout(() => { pending = null; show(node, false); }, delay());
  }
  function label(row, node) {
    const item = state.items.get(node.dataset.key);
    const plain = item?.type === 'folder' && !(enabled() && current(node))
      ? folderTooltip(item.folder.name, item.children.length) : '';
    if (plain) row.title = plain;
    else row.removeAttribute('title');
  }
  function leave() {
    cancel();
    if (panel && document.activeElement !== input) timer = setTimeout(close, 160);
  }
  function current(node) {
    if (!node?.isConnected || state.drag || state.press || state.renaming ||
        node.matches('.leaving') || !document.getElementById('menu').hidden) return;
    const item = state.items.get(node.dataset.key);
    if (item?.type === 'folder' && !item.folder.open) return item;
  }

  function show(node, focus = true) {
    close();
    const item = current(node);
    if (!item) return;
    anchor = node;
    const rect = node.querySelector('.folder-row').getBoundingClientRect();
    const above = rect.top > innerHeight - rect.bottom;
    panel = document.createElement('div');
    panel.className = 'folder-search';
    panel.style[above ? 'bottom' : 'top'] = (above ? innerHeight - rect.top : rect.bottom) + 'px';
    panel.style.maxHeight = Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 6) + 'px';
    input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Search ' + item.folder.name;
    input.setAttribute('aria-label', input.placeholder);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'folder-results');
    input.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
    input.autocomplete = 'off';
    const list = document.createElement('div');
    list.id = 'folder-results';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', item.folder.name);
    panel.append(input, list);
    sidebar.append(panel);
    // A keyboard command or another window may expand or remove this folder.
    observer = new MutationObserver(() => { if (!current(node)) close(); });
    observer.observe(node, { attributes: true, attributeFilter: ['aria-expanded', 'class'] });
    observer.observe(node.parentElement, { childList: true });

    // Sort only this folder on demand. Defer URL parsing until a page is
    // visible or a query needs to search it, then reuse it for this session.
    const rows = item.children.map(child => ({ child }));
    rows.sort((a, b) => (b.child.tab?.lastAccessed || 0) - (a.child.tab?.lastAccessed || 0));
    const details = row => row.details ??= describe(row.child);
    let matches = rows, index = 0, start = 0;
    function select(next) {
      if (!matches.length) return;
      index = Math.max(0, Math.min(next, matches.length - 1));
      if (index < start || index >= start + pageSize) return render();
      list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
      const option = list.querySelector('[data-index="' + index + '"]');
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }
    function render() {
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      start = Math.floor(index / pageSize) * pageSize;
      if (!matches.length) {
        list.textContent = rows.length ? 'No matching tabs' : 'This folder is empty';
        return;
      }
      function add(text, at, role) {
        const el = document.createElement('div');
        el.setAttribute('role', role);
        el.dataset.index = at;
        el.textContent = text;
        list.append(el);
        return el;
      }
      if (start) add('Previous tabs', start - 1, 'button');
      for (let i = start; i < Math.min(start + pageSize, matches.length); ++i) {
        const { title, domain, path } = details(matches[i]);
        const option = add(title, i, 'option');
        option.id = 'folder-result-' + i;
        option.setAttribute('aria-posinset', i + 1);
        option.setAttribute('aria-setsize', matches.length);
        option.title = [title, domain + path].filter(Boolean).join('\n');
        const address = document.createElement('small');
        address.textContent = title === domain ? '' : domain;
        const suffix = document.createElement('span');
        suffix.textContent = path;
        address.append(suffix);
        option.append(address);
      }
      if (start + pageSize < matches.length) add('More tabs', start + pageSize, 'button');
      select(index);
    }
    function choose(at, menuOption) {
      const id = matches[at]?.child.entry.id;
      if (!id) return;
      const key = 'e:' + id;
      const live = state.items.get(key);
      const folder = current(node);
      const rect = menuOption?.getBoundingClientRect();
      close();
      if (!folder || live?.folder?.id !== folder.folder.id) return;
      // The pin's tree row is hidden. Return focus to the collapsed folder.
      if (rect) openItemMenu({ key, item: live, node }, rect);
      else openEntry(live.entry, live.tab);
    }
    input.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      matches = query ? rows.filter(row => details(row).search.includes(query)) : rows;
      index = 0;
      render();
    });
    list.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      const option = event.target.closest('[role="option"]');
      if (option) choose(Number(option.dataset.index), option);
    });
    list.addEventListener('click', event => {
      if (event.button !== 0) return;
      const target = event.target.closest('[data-index]');
      if (!target) return;
      const at = Number(target.dataset.index);
      if (target.role === 'option') choose(at);
      else { input.focus(); select(at); }
    });
    panel.addEventListener('pointerenter', cancel);
    panel.addEventListener('pointerleave', leave);
    input.addEventListener('blur', close);
    list.addEventListener('mousedown', event => event.preventDefault());
    function navigate(event) {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown') select(index + 1);
      else if (event.key === 'ArrowUp') select(index - 1);
      else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        const option = list.querySelector('[aria-selected="true"]');
        if (option) choose(index, option);
      }
      else if (event.key === 'Enter') choose(index);
      else if (event.key === 'Escape') { close(); node.focus(); }
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    panel.addEventListener('keydown', navigate);
    keys = new AbortController();
    // Hover alone must not steal focus. Accept arrows when the document or
    // this folder owns focus, without intercepting edits elsewhere.
    document.addEventListener('keydown', event => {
      if (event.target !== document.body && event.target !== node) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      cancel();
      input.focus();
      navigate(event);
    }, { capture: true, signal: keys.signal });
    render();
    if (focus) input.focus();
  }

  sidebar.addEventListener('pointerover', event => {
    const row = event.target.closest('.folder-row');
    if (!row || row.contains(event.relatedTarget) || event.buttons || event.pointerType === 'touch') return;
    const node = row.parentElement;
    label(row, node);
    if (anchor === node) return cancel();
    if (panel && document.activeElement === input) return;
    close();
    if (current(node) && enabled()) arm(node, event.clientX, event.clientY);
  });
  sidebar.addEventListener('pointermove', event => {
    if (!pending || event.buttons) return;
    const row = event.target.closest('.folder-row');
    if (row?.parentElement !== pending) return;
    if (Math.hypot(event.clientX - rest.x, event.clientY - rest.y) > jitter) arm(pending, event.clientX, event.clientY);
  });
  sidebar.addEventListener('pointerout', event => {
    const row = event.target.closest('.folder-row');
    if (row && !row.contains(event.relatedTarget)) leave();
  });
  sidebar.addEventListener('keydown', event => {
    if (!event.target.matches('.folder[aria-expanded="false"]') || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '/' || event.key === 'F4') {
      event.preventDefault();
      event.stopPropagation();
      show(event.target);
    }
  }, true);
  document.addEventListener('pointerdown', event => {
    if (!panel?.contains(event.target)) close();
  }, true);
  document.addEventListener('keydown', event => {
    if (panel && event.key === 'Escape') close();
  });
  sidebar.addEventListener('scroll', event => {
    if (!panel?.contains(event.target)) close();
  }, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  return { enabled, toggle, menu, delay, show, close };
}
