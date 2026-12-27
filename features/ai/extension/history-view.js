const $ = id => document.getElementById(id);
const dialog = document.querySelector('dialog');
const permission = { permissions: ['history'] };
const pageSize = 250;
const maxAddresses = 100_000;
let historyQuery;
let offset = 0;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
let closed = false;
let imported = false;
let archiveState, pending, channel;
let archiveGeneration = 0;
let generation = 0;
let timer;
let rows = [];
let anchor = null;
let keyboardBase = null;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function webAddress(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function updateSelection() {
  const count = rows.filter(row => row.box?.checked).length;
  $('selection').hidden = !count;
  $('count').textContent = count + ' selected';
}

function select(index, checked, extend) {
  keyboardBase = null;
  if (!extend || anchor === null) anchor = index;
  for (let i = Math.min(index, anchor); i <= Math.max(index, anchor); i++) {
    rows[i].box.checked = checked;
  }
  updateSelection();
}

function clearSelection() {
  for (const { box } of rows) if (box) box.checked = false;
  anchor = null;
  keyboardBase = null;
  updateSelection();
}

async function activate(item, button) {
  const current = generation;
  button.disabled = true;
  try {
    if (closed) {
      await chrome.sessions.restore(item.sessionId);
      if (current === generation) refresh();
    } else {
      await chrome.tabs.create({ url: item.url });
    }
  } catch {
    if (current === generation) $('status').textContent = 'Couldn’t open this page. Try again.';
  } finally {
    button.disabled = false;
  }
}

function render(items) {
  const sessions = new Set();
  let date, list;
  for (const item of items) {
    if (imported && !webAddress(item.url)) continue;
    if (closed) {
      if (!webAddress(item.url) || item.incognito || !Number.isFinite(item.time) ||
          !item.sessionId || sessions.has(item.sessionId)) continue;
      sessions.add(item.sessionId);
    }
    const label = day.format(item.time);
    if (date !== label) {
      date = label;
      list = document.createElement('ol');
      $('results').append(element('h2', date), list);
    }
    const index = rows.length;
    const li = document.createElement('li');
    const title = item.title || new URL(item.url).hostname;
    let box;
    if (!closed && !pending && (imported || typeof chrome.history.deleteUrl === 'function')) {
      box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', 'Select ' + title);
      box.addEventListener('click', event => select(index, box.checked, event.shiftKey));
      li.append(box);
    }
    const button = document.createElement('button');
    button.className = 'entry';
    button.title = item.url;
    button.append(element('span', title), element('small', item.url));
    if (pending) button.setAttribute('aria-disabled', 'true');
    else button.addEventListener('click', () => activate(item, button));
    li.append(element('time', clock.format(item.time)), button);
    if (closed) {
      button.setAttribute('aria-label', 'Restore ' + title);
      button.append(element('strong', 'Restore'));
    }
    list.append(li);
    rows.push({ button, box, item });
  }
}

function startTime() {
  const days = Number($('range').value);
  if (!days) return 0;
  const date = new Date();
  date.setDate(date.getDate() - days + 1);
  return date.setHours(0, 0, 0, 0);
}

// Cache data only for this search. Fetch one extra address to know whether
// Older leads anywhere, even when a batch contains only non-web URLs.
async function loadPage(query, current) {
  let maxResults = pageSize + 1;
  while (!query.done && query.items.length <= offset + pageSize) {
    const batch = await chrome.history.search({ ...query.filters, maxResults });
    if (current !== generation) return;
    const ordered = batch.filter(item => Number.isFinite(item.lastVisitTime))
      .sort((a, b) => b.lastVisitTime - a.lastVisitTime);
    const full = batch.length >= maxResults;
    const oldest = ordered.at(-1)?.lastVisitTime;
    // The API has no offset. Overlap the final millisecond to avoid
    // skipping ties, widening only when the time cursor cannot advance.
    const endTime = Math.floor(oldest) + 1;
    if (full && (!Number.isFinite(endTime) || endTime >= query.filters.endTime)) {
      if (maxResults < maxAddresses + 1) {
        maxResults = Math.min(maxResults * 2, maxAddresses + 1);
        continue;
      }
      query.truncated = true;
    }
    for (const { url, title, lastVisitTime: time, incognito } of ordered) {
      if (incognito || query.seen.has(url) || !webAddress(url)) continue;
      if (query.items.length === maxAddresses) {
        query.truncated = true;
        break;
      }
      query.seen.add(url);
      query.items.push({ url, title, time });
    }
    query.done = !full || query.truncated;
    query.filters.endTime = endTime;
    maxResults = pageSize + 1;
  }
  return query.items.slice(offset, offset + pageSize);
}

async function refresh(delay = 0, pageOffset = null, archiveMessage = '') {
  if (pageOffset === null) historyQuery = null;
  offset = pageOffset ?? 0;
  $('paging').hidden = true;
  clearTimeout(timer);
  const current = ++generation;
  dialog.close();
  $('clearClosed').hidden = true;
  $('closedDialog').close();
  $('addresses').replaceChildren();
  $('results').replaceChildren();
  rows = [];
  clearSelection();
  $('retry').hidden = $('allow').hidden = true;
  $('status').textContent = imported && !archiveState ? 'Loading imported visits…' : 'Loading…';
  if (delay) {
    timer = setTimeout(refresh, delay);
    return;
  }
  try {
    if (!closed && !imported) {
      const granted = await chrome.permissions.contains(permission);
      if (current !== generation) return;
      if (!granted) {
        historyQuery = null;
        $('allow').hidden = false;
        $('filters').hidden = true;
        $('status').textContent = 'Allow Breezer to search and manage this profile’s browsing history.';
        return;
      }
    }
    if (!imported) $('filters').hidden = false;
    $('range').hidden = closed;
    const text = $('query').value.trim();
    let items, hasOlder;
    if (imported) {
      if (!channel) {
        channel = new BroadcastChannel('breezer-imported-history');
        channel.onmessage = archiveChanged;
      }
      historyQuery ??= { needle: text.toLowerCase(), from: startTime() };
      const filters = historyQuery;
      const { readArchivePage, visitPage } = await import('./history-view-import.js');
      if (current !== generation) return;
      const page = pending ? visitPage(pending, filters, offset, pageSize)
        : await readArchivePage(filters, offset, pageSize);
      if (current !== generation) return;
      if (!pending) {
        const { revision, count } = page;
        if (archiveState && archiveState.revision !== revision) return archiveChanged();
        if (!archiveState) {
          archiveState = { revision, count };
          $('summary').textContent = archiveMessage || counted(count, 'imported visit');
          archiveControls(false);
        }
      }
      ({ items, hasOlder } = page);
    } else if (closed) {
      items = (await chrome.sessions.getRecentlyClosed({ maxResults: 25 }))
        .filter(({ tab }) => tab && (tab.title + ' ' + tab.url).toLowerCase().includes(text.toLowerCase()))
        .map(({ tab, lastModified }) => ({ ...tab, time: lastModified * 1000 }));
    } else {
      historyQuery ??= {
        filters: { text, startTime: startTime(), endTime: Date.now() + 1 },
        items: [], seen: new Set(),
      };
      items = await loadPage(historyQuery, current);
    }
    if (current !== generation) return;
    if (imported) $('filters').hidden = false;
    render(items);
    $('clearClosed').hidden = !closed || !chrome.breezerPrivate?.getRecentlyClosedIds ||
      !chrome.breezerPrivate?.clearRecentlyClosed;
    let message = closed ? 'Select a tab to restore it in this profile.' : 'Use ↑ and ↓ to move between entries.';
    if (pending) message = 'Review only. Import includes all new visits, even those outside your search.';
    if (rows[0]?.box) message += ' Press Space to select or Shift-click a checkbox to select a range.';
    if (!rows.length) message = text ? 'No matches. Try another search.' :
      closed ? 'No recently closed web tabs.' : 'No web pages in this time range.';
    if (imported && !pending && !archiveState.count) message = 'No imported visits yet.';
    if (!closed) {
      $('newer').disabled = offset === 0;
      $('older').disabled = imported ? !hasOlder : offset + rows.length >= historyQuery.items.length;
      $('paging').hidden = $('newer').disabled && $('older').disabled;
      $('position').textContent = (offset + 1) + '–' + (offset + rows.length);
      if (!$('paging').hidden) {
        message += ' Use Page Up and Page Down to change pages.';
        if (rows[0]?.box) message += ' Changing pages clears selection.';
      }
      if (historyQuery.truncated) message += ' Search limit reached. Narrow your search to see more.';
      if (pageOffset !== null) rows[0]?.button.focus();
    }
    $('status').textContent = message;
  } catch {
    if (current !== generation) return;
    $('status').textContent = imported ? 'Couldn’t read imported history. Check local storage and try again.'
      : closed ? 'Couldn’t load recently closed tabs.' : 'Couldn’t load history.';
    $('retry').hidden = false;
  }
}

function switchView(next) {
  archiveGeneration++;
  $('clearClosed').hidden = true;
  $('closedDialog').close();
  archiveState = pending = null;
  $('eraseDialog').close();
  closed = next === 'closed';
  imported = next === 'imported';
  for (const id of ['visited', 'closed', 'imported']) $(id).setAttribute('aria-pressed', String(id === next));
  $('archive').hidden = !imported;
  $('query').value = '';
  $('filters').hidden = true;
  if (!imported) {
    $('remove').disabled = false;
    return refresh();
  }
  $('range').value = '0';
  loadArchive();
}

function counted(n, label) {
  return n + ' ' + label + (n === 1 ? '' : 's');
}

function archiveControls(busy) {
  $('choose').hidden = $('instructions').hidden = !!pending;
  $('erase').hidden = !!pending || !archiveState?.count;
  $('discard').hidden = $('save').hidden = !pending;
  for (const id of ['choose', 'erase', 'discard', 'save', 'remove']) $(id).disabled = busy;
}

function archiveChanged() {
  if (imported) return loadArchive('Imported history changed in another tab. Review any file again.');
}

function loadArchive(message = '') {
  archiveGeneration++;
  pending = archiveState = null;
  $('eraseDialog').close();
  $('filters').hidden = true;
  $('summary').textContent = '';
  archiveControls(true);
  return refresh(0, null, message);
}

async function reviewFile() {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file || !imported || !archiveState || pending) return;
  const current = ++archiveGeneration;
  archiveControls(true);
  $('summary').textContent = 'Checking file…';
  try {
    const { archive, maxBytes, review } = await import('./history-view-import.js');
    if (file.size > maxBytes) throw new RangeError();
    const text = await file.text();
    if (current !== archiveGeneration) return;
    const saved = await archive();
    if (current !== archiveGeneration) return;
    if (saved.revision !== archiveState.revision) return archiveChanged();
    const { items, invalid, duplicates } = review(text, saved.items);
    $('summary').textContent = [counted(items.length, 'new visit'), counted(duplicates, 'duplicate'), invalid + ' unsupported'].join(' · ');
    if (!items.length) return;
    pending = items;
    $('query').value = '';
    $('range').value = '0';
    refresh();
  } catch (error) {
    if (current !== archiveGeneration) return;
    $('summary').textContent = error instanceof RangeError
      ? 'Limit exceeded. Use up to 16 MiB per file, 100,000 records per file and 100,000 saved visits with up to 16 million characters.'
      : 'Couldn’t read this file. Choose an extracted Google Takeout BrowserHistory.json.';
  } finally {
    if (current === archiveGeneration) archiveControls(false);
  }
}

async function changeArchive(change) {
  const current = ++archiveGeneration;
  const revision = archiveState.revision;
  archiveControls(true);
  let message;
  try {
    const { archive } = await import('./history-view-import.js');
    await archive(revision, change);
    channel.postMessage('changed');
    if (change.remove) message = 'Removed ' + counted(change.remove.length, 'imported visit') + '.';
    else if (change.add) message = 'Imported ' + counted(change.add.length, 'visit') + '.';
    else message = 'Cleared imported history.';
  } catch {
    message = 'Couldn’t update imported history. Check for changes or low storage and try again.';
  }
  if (current !== archiveGeneration) return;
  $('query').value = '';
  $('range').value = '0';
  loadArchive(message);
}

// The native list also includes groups, splits and closed windows that
// chrome.sessions can omit. Review one snapshot and reject a changed list.
async function reviewClosed() {
  const current = generation;
  const button = $('clearClosed');
  const prompt = $('closedDialog');
  button.disabled = true;
  try {
    const ids = await chrome.breezerPrivate.getRecentlyClosedIds();
    if (current !== generation || !closed) return;
    if (!ids.length) {
      $('status').textContent = 'Nothing to clear in this profile.';
      return;
    }
    $('closedTitle').textContent = 'Clear ' + counted(ids.length, 'recently closed item') + ' in this profile?';
    $('confirmClosed').onclick = async () => {
      if (!prompt.open || current !== generation || !closed) return;
      prompt.close();
      button.disabled = true;
      try {
        await chrome.breezerPrivate.clearRecentlyClosed(ids);
        if (current === generation) await refresh();
      } catch {
        if (current === generation) {
          $('status').textContent = 'Couldn’t clear the list. Refresh and review it again.';
          $('retry').hidden = false;
        }
      } finally { button.disabled = false; }
    };
    prompt.showModal();
  } catch {
    if (current === generation) $('status').textContent = 'Couldn’t review recently closed items. Try again.';
  } finally { button.disabled = false; }
}

function connect() {
  $('clearClosed').onclick = reviewClosed;
  $('keepClosed').onclick = () => $('closedDialog').close();
  $('closedDialog').onclose = () => {
    if (!$('closedDialog').open) $('confirmClosed').onclick = null;
  };
  for (const id of ['visited', 'closed', 'imported']) $(id).onclick = () => switchView(id);
  $('choose').onclick = () => $('file').click();
  $('file').onchange = reviewFile;
  $('discard').onclick = () => switchView('imported');
  $('save').onclick = () => pending && changeArchive({ add: pending });
  $('erase').onclick = () => $('eraseDialog').showModal();
  $('keep').onclick = () => $('eraseDialog').close();
  $('eraseConfirm').onclick = () => {
    if (!$('eraseDialog').open || !imported || pending) return;
    $('eraseDialog').close();
    changeArchive({ clear: true });
  };
  $('retry').onclick = () => imported ? loadArchive() : refresh(0, historyQuery ? offset : null);
  $('newer').onclick = () => {
    if (!$('paging').hidden && !$('newer').disabled) return refresh(0, offset - pageSize);
  };
  $('older').onclick = () => {
    if (!$('paging').hidden && !$('older').disabled) return refresh(0, offset + pageSize);
  };
  $('allow').onclick = async () => {
    const current = generation;
    try {
      const granted = await chrome.permissions.request(permission);
      if (current !== generation) return;
      if (granted) refresh();
      else $('status').textContent = 'History access was declined. You can still view recently closed tabs.';
    } catch {
      if (current === generation) $('status').textContent = 'History access is unavailable.';
    }
  };
  $('query').oninput = () => refresh(150);
  $('range').onchange = () => refresh();
  $('clear').onclick = clearSelection;
  $('cancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    $('addresses').replaceChildren();
    $('confirm').onclick = null;
  };
  $('remove').onclick = () => {
    const selected = rows.filter(row => row.box?.checked).map(row => row.item);
    if (!selected.length || pending || closed) return;
    $('warning').textContent = imported ? 'Remove selected imported visits?' : 'Delete all visits to these addresses?';
    $('scope').textContent = imported
      ? 'Only these visits will be removed from this profile’s imported history. Your file and browsing history won’t change.'
      : 'This includes visits outside the selected time range. You can’t undo this.';
    $('confirm').textContent = imported ? 'Remove selected visits' : 'Delete all visits';
    $('addresses').replaceChildren(...selected.map(item => element('li', imported
      ? (item.title || item.url) + ' · ' + new Date(item.time).toLocaleString() + ' · ' + item.url
      : item.url)));
    dialog.showModal();
    const current = generation;
    $('confirm').onclick = async function confirm() {
      if (!dialog.open || current !== generation || $('confirm').onclick !== confirm) return;
      dialog.close();
      if (imported) return changeArchive({ remove: selected });
      $('remove').disabled = true;
      $('newer').disabled = $('older').disabled = true;
      const results = await Promise.allSettled(selected.map(async ({ url }) => chrome.history.deleteUrl({ url })));
      $('remove').disabled = false;
      if (current !== generation) return;
      await refresh();
      if (generation === current + 1 && results.some(result => result.status === 'rejected')) {
        $('status').textContent = 'Some addresses couldn’t be deleted. Check the remaining pages.';
      }
    };
  };
  chrome.permissions.onRemoved?.addListener(({ permissions }) => {
    if (!closed && !imported && permissions?.includes('history')) switchView('visited');
  });
  document.addEventListener('keydown', event => {
    if (dialog.open || $('eraseDialog').open || $('closedDialog').open || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = rows.findIndex(({ button, box }) => button === event.target || box === event.target);
    if (event.key === '/' && event.target !== $('query') && !$('filters').hidden) {
      event.preventDefault();
      $('query').focus();
    } else if (index >= 0 && !event.shiftKey && !$('paging').hidden &&
        ['PageUp', 'PageDown'].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) $(event.key === 'PageUp' ? 'newer' : 'older').click();
    } else if (index >= 0 && event.key === 'Escape') {
      clearSelection();
      $('query').focus();
    } else if (index >= 0 && event.key === ' ' && rows[index].box) {
      event.preventDefault();
      if (!event.repeat) select(index, !rows[index].box.checked, event.shiftKey);
    } else if ((index >= 0 || event.target === $('query')) && rows.length &&
        ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      if (index >= 0 && event.shiftKey && rows[index].box) {
        if (!keyboardBase) {
          anchor = index;
          keyboardBase = rows.map(row => row.box.checked);
        }
        rows.forEach(({ box }, i) => {
          box.checked = keyboardBase[i] || (i >= Math.min(anchor, next) && i <= Math.max(anchor, next));
        });
        updateSelection();
      } else {
        keyboardBase = null;
      }
      rows[next].button.focus();
    }
  });
  refresh();
}

async function start() {
  try {
    if (chrome.extension.inIncognitoContext === false && (await chrome.windows.getCurrent()).incognito === false) {
      connect();
      return;
    }
  } catch { /* Keep history inaccessible if the window cannot be verified. */ }
  document.querySelector('nav').hidden = true;
  $('status').textContent = 'Open History in a regular Breezer window.';
}
start();
