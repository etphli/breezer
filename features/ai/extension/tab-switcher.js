import { keys } from './shortcut-guide.js';
import { displayTitle, hostLabel } from './workspace-store.js';

// Keep split panes in strip order even when the right pane was used last.
export function switcherEntries(tabs, order, visitRank = () => 0) {
  const recent = (a, b) => visitRank(a.id) - visitRank(b.id) ||
    (a.lastAccessed || 0) - (b.lastAccessed || 0);
  const groups = new Map();
  for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
    const key = Number.isInteger(tab.splitViewId) && tab.splitViewId >= 0 ? 'split-' + tab.splitViewId : tab.id;
    if (!groups.has(key)) groups.set(key, { tabs: [], target: tab });
    const entry = groups.get(key);
    entry.tabs.push(tab);
    if (tab.active || (!entry.target.active && recent(tab, entry.target) > 0)) entry.target = tab;
  }
  const entries = [...groups.values()];
  if (order === 'recent') entries.sort((a, b) =>
    Number(!!b.target.active) - Number(!!a.target.active) || recent(b.target, a.target));
  return entries;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function preference(key, choices) {
  const select = element('select');
  select.setAttribute('aria-label', key);
  for (const [value, label] of Object.entries(choices)) select.add(new Option(label, value));
  const storageKey = 'workspace.switcher.' + key;
  const saved = localStorage.getItem(storageKey);
  if (Object.hasOwn(choices, saved)) select.value = saved;
  select.addEventListener('change', () => localStorage.setItem(storageKey, select.value));
  return select;
}

// The browser owns Ctrl+Tab, Cmd+digits, etc. Only use these sidebar
// chords when no extension command has already claimed them.
export function switcherDirection(event, commands) {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
      event.defaultPrevented || event.isComposing || !['KeyJ', 'KeyK'].includes(event.code)) return 0;
  const letter = event.code.slice(-1);
  if (commands.some(command => {
    const chord = keys(command.shortcut || '');
    return chord.length === 3 && ['Alt', 'Shift', letter].every(key => chord.includes(key));
  })) return 0;
  return letter === 'J' ? 1 : -1;
}

// Load the dialog and its stylesheet only on first use. Forwarded commands
// have no keyup event, so they retain the ordinary menu/direct behavior.
export function installTabSwitcher(options) {
  let ui;
  const dialog = () => ui ??= createDialog(options);
  const cancelPending = options.shortcuts && bindShortcuts(options, dialog);
  return (direction = 1, shortcut = false) => {
    if (cancelPending) cancelPending();
    dialog().cycle(direction, shortcut ? 'shortcut' : 'menu');
  };
}

function bindShortcuts({ sidebar, state }, dialog) {
  let commands;
  let revision = 0;
  async function refresh() {
    const current = ++revision;
    commands = null;
    try {
      const assigned = await chrome.commands.getAll();
      if (revision === current) commands = assigned;
    } catch { /* Without assignments we can't safely claim a chord. */ }
  }
  void refresh();
  window.addEventListener('focus', refresh);

  let gesture;
  function finish(cancel) {
    if (!gesture) return;
    const { direction, timer } = gesture;
    gesture = null;
    clearTimeout(timer);
    if (timer) {
      if (!cancel) dialog().cycle(direction, 'tap');
    } else if (cancel) dialog().hide();
    else dialog().commit();
  }
  function reveal() {
    clearTimeout(gesture.timer);
    gesture.timer = null;
    const ui = dialog();
    ui.cycle(gesture.direction, 'shortcut');
    if (!ui.visible()) gesture = null;
    else ui.whileHeld(() => { gesture = null; });
  }
  sidebar.addEventListener('keydown', event => {
    if (gesture && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(true);
      return;
    }
    if (!commands || state.drag || state.renaming || event.target.isContentEditable ||
        event.target.closest('input,textarea,select,[role=menu]')) return;
    const direction = switcherDirection(event, commands);
    if (!direction) return;
    event.preventDefault();
    if (event.repeat) return;
    if (gesture?.timer) reveal();
    const ui = dialog();
    if (gesture || ui.visible() || ui.direct()) {
      ui.cycle(direction, 'shortcut');
      return;
    }
    gesture = { direction, timer: setTimeout(reveal, 180) };
  });
  window.addEventListener('keyup', event => {
    if (event.key === 'Alt' || event.key === 'Shift') finish(false);
  });
  window.addEventListener('blur', () => finish(true));
  function cancelPending() {
    if (gesture?.timer) finish(true);
  }
  document.addEventListener('pointerdown', cancelPending, true);
  sidebar.addEventListener('focusout', cancelPending);
  return cancelPending;
}

function createDialog({ sidebar, state, activate, closeTabs, faviconFor, visitRank }) {
  const style = element('link');
  style.rel = 'stylesheet';
  style.href = new URL('./tab-switcher.css', import.meta.url).href;
  document.head.append(style);

  const panel = element('section');
  panel.id = 'tab-switcher';
  panel.popover = 'auto';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Switch tabs');
  const header = element('header');
  const order = preference('Tab order', { recent: 'Recent', position: 'Position' });
  const layout = preference('Tab layout', { list: 'List', cards: 'Cards', direct: 'Direct' });
  layout.title = 'Direct switches tabs without an overlay on shortcuts.';
  layout.setAttribute('aria-description', layout.title);
  const cancel = element('button', '×');
  cancel.setAttribute('aria-label', 'Cancel');
  cancel.title = 'Cancel (Esc)';
  header.append(order, layout, cancel);
  const list = element('div');
  list.tabIndex = 0;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Open tabs');
  list.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End Enter Delete');
  const footer = element('footer');
  const close = element('button');
  const choose = element('button', 'Switch');
  footer.append(close, choose);
  const hint = element('p', 'Release to switch · Esc to cancel');
  hint.hidden = true;
  hint.id = 'tab-switcher-hint';
  panel.append(header, list, hint, footer);
  sidebar.append(panel);

  let entries = [];
  let index = 0;
  const visible = () => panel.matches(':popover-open');
  function select(next) {
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = (next + entries.length) % entries.length;
    const option = list.children[index];
    option.setAttribute('aria-selected', 'true');
    list.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
    close.textContent = entries[index].tabs.length > 1 ? 'Close split' : 'Close tab';
    close.title = close.textContent + ' (Delete)';
  }

  function pane(tab) {
    const row = element('div');
    const host = hostLabel(tab.url || tab.pendingUrl || '');
    const title = displayTitle(null, tab);
    const icon = element('span', Array.from(host || title)[0]?.toUpperCase());
    const src = faviconFor?.(tab) || (tab.favIconUrl?.startsWith('data:image/') ? tab.favIconUrl : '');
    if (src) {
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.onerror = () => image.remove();
      image.src = src;
      icon.append(image);
    }
    icon.setAttribute('aria-hidden', 'true');
    const label = element('bdi', title);
    row.title = title;
    row.append(icon, label, element('small', host));
    return row;
  }

  function render() {
    if (!entries.length) { panel.hidePopover(); return; }
    panel.dataset.layout = layout.value;
    list.replaceChildren(...entries.map(({ tabs, target }, i) => {
      const option = element('div');
      option.id = 'switch-tab-' + target.id;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      if (target.active) option.setAttribute('aria-current', 'true');
      option.append(...tabs.map(pane));
      option.addEventListener('click', () => { select(i); commit(); });
      return option;
    }));
    select(Math.min(index, entries.length - 1));
  }

  function commit() {
    const id = entries[index].target.id;
    panel.hidePopover();
    if (state.tabs.has(id)) void activate(id);
  }

  async function remove() {
    if (close.disabled) return;
    const ids = entries[index].tabs.map(tab => tab.id).filter(id => state.tabs.has(id));
    close.disabled = true;
    list.focus();
    try { await closeTabs(ids); }
    finally { close.disabled = false; }
  }

  // Only remove confirmed closures. A page can decline a close request.
  function removed(id) {
    const at = entries.findIndex(entry => entry.tabs.some(tab => tab.id === id));
    if (at < 0) return;
    const remaining = entries[at].tabs.filter(tab => tab.id !== id);
    entries.splice(at, 1, ...switcherEntries(remaining, order.value, visitRank));
    if (!remaining.length && at < index) index--;
    render();
  }

  // As with new tabs, the replacement joins the snapshot on the next open.
  const replaced = (_added, retired) => removed(retired);
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') {
      chrome.tabs.onRemoved.addListener(removed);
      chrome.tabs.onDetached?.addListener(removed);
      chrome.tabs.onReplaced?.addListener(replaced);
    } else {
      chrome.tabs.onRemoved.removeListener(removed);
      chrome.tabs.onDetached?.removeListener(removed);
      chrome.tabs.onReplaced?.removeListener(replaced);
      list.replaceChildren();
      entries = [];
    }
  });
  order.onchange = () => {
    const id = entries[index].target.id;
    entries = switcherEntries(state.tabs.values(), order.value, visitRank);
    index = Math.max(0, entries.findIndex(entry => entry.tabs.some(tab => tab.id === id)));
    render();
    list.focus();
  };
  layout.onchange = () => {
    panel.dataset.layout = layout.value;
    select(index);
    list.focus();
  };
  cancel.onclick = () => panel.hidePopover();
  close.onclick = remove;
  choose.onclick = commit;
  panel.addEventListener('wheel', event => event.stopPropagation());
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') panel.hidePopover();
    else if (event.target !== list || event.ctrlKey || event.metaKey || event.altKey) return;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') select(index + 1);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') select(index - 1);
    else if (event.key === 'Home') select(0);
    else if (event.key === 'End') select(entries.length - 1);
    else if (event.key === 'Enter' || event.key === ' ') commit();
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!event.repeat) void remove();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  const direct = () => layout.value === 'direct';
  function cycle(direction, mode) {
    if (visible()) select(index + direction);
    else {
      entries = switcherEntries(state.tabs.values(), order.value, visitRank);
      if (!entries.length) return;
      const current = entries.findIndex(entry => entry.target.active);
      index = current < 0 ? 0 : (current + direction + entries.length) % entries.length;
      if (mode === 'tap' || (mode === 'shortcut' && direct())) {
        const target = entries[index].target.id;
        entries = [];
        if (state.tabs.has(target) && !state.tabs.get(target).active) void activate(target);
        return;
      }
      panel.showPopover();
      render();
    }
    list.focus({ preventScroll: true });
  }
  function whileHeld(onDismiss) {
    hint.hidden = false;
    list.setAttribute('aria-describedby', hint.id);
    panel.addEventListener('beforetoggle', () => {
      hint.hidden = true;
      list.removeAttribute('aria-describedby');
      onDismiss();
    }, { once: true });
  }
  return { cycle, visible, direct, commit, hide: () => panel.hidePopover(), whileHeld };
}
