import { MUTED_SITES_KEY, SITE_MUTE_MESSAGE, registerSiteMute } from './media-tools-sites.js';

const menu = 'breezer-media-tools';
const autoMenu = 'breezer-media-autopip';
const autoScript = 'breezer-media-autopip';
// One key per approved site. A site floats on every visit only while this key
// is true and the user's host grant for the site remains.
export const AUTO_PIP_PREFIX = 'breezer.media.autoPip:';

export function autoPipSite(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || !/^[a-z0-9.-]+$/i.test(url.hostname)) return null;
  return url.protocol + '//' + url.hostname;
}

async function reconcileAutoPip(api) {
  const keys = (await api.storage.local.getKeys()).filter(key => key.startsWith(AUTO_PIP_PREFIX));
  const values = keys.length ? await api.storage.local.get(keys) : {};
  const matches = [];
  for (const key of keys) {
    const site = key.slice(AUTO_PIP_PREFIX.length);
    const pattern = site + '/*';
    if (autoPipSite(site) === site && values[key] === true && await api.permissions.contains({ origins: [pattern] })) {
      matches.push(pattern);
    } else {
      await api.storage.local.remove(key); // A later grant for another tool must not reactivate floating.
    }
  }
  const filter = { ids: [autoScript] };
  const [previous] = await api.scripting.getRegisteredContentScripts(filter);
  if (!matches.length) {
    if (previous) await api.scripting.unregisterContentScripts(filter);
    return;
  }
  const script = { id: autoScript, matches, js: ['media-tools-autopip.js'], runAt: 'document_idle' };
  if (!previous) await api.scripting.registerContentScripts([script]);
  else if (previous.matches.length !== matches.length || matches.some(match => !previous.matches.includes(match))) {
    await api.scripting.updateContentScripts([script]);
  }
}

// The page menu offers a per-site checkbox. Chrome's menu state is global, so
// it follows the active tab of the focused window.
function registerAutoPip(api) {
  if (!api.permissions?.contains || !api.scripting?.registerContentScripts || !api.storage?.local?.getKeys) return;
  let pending = Promise.resolve();
  const run = task => { pending = pending.then(task).catch(() => {}); return pending; };
  const refresh = () => run(() => reconcileAutoPip(api));
  // What the menu last displayed. Chrome shows one global checkbox, so after a
  // fast tab or window switch it can still show another site's label and state
  // until the next update lands. Each update also limits the menu to the
  // labelled site's pages and hides it elsewhere, so Chrome itself never shows
  // one site's label on another. The menu ID stays fixed and names no site.
  // undefined: this worker has not updated the menu since it started, and the
  // browser's own scoping is the only record. null: the last update failed.
  let shown;
  let syncing = 0, queuedSync;
  const sync = () => {
    // Each job reads the active tab when it starts. Share a queued job, but
    // allow one more after a read starts so a switch cannot leave a stale menu.
    if (queuedSync) return queuedSync;
    syncing++;
    queuedSync = run(() => new Promise(resolve => {
      queuedSync = undefined;
      (async () => {
        const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
        const site = (!tab?.incognito && autoPipSite(tab?.url)) || null;
        const key = site && AUTO_PIP_PREFIX + site;
        const checked = !!key && (await api.storage.local.get(key))[key] === true;
        const state = { site, checked };
        if (!api.contextMenus.update) return resolve();
        api.contextMenus.update(autoMenu, site ? {
          checked, visible: true, documentUrlPatterns: [site + '/*'],
          title: 'Float ' + new URL(site).hostname + ' videos when I switch tabs',
        } : { checked: false, visible: false }, () => {
          shown = api.runtime.lastError ? null : state;
          resolve();
        });
      })().catch(() => { shown = null; resolve(); });
    })).finally(() => { syncing--; });
    return queuedSync;
  };
  api.runtime.onStartup?.addListener(() => { refresh(); sync(); });
  api.runtime.onInstalled?.addListener(refresh);
  api.permissions.onRemoved?.addListener(() => { refresh(); sync(); });
  api.storage.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some(key => key.startsWith(AUTO_PIP_PREFIX))) { refresh(); sync(); }
  });
  api.tabs.onActivated?.addListener(sync);
  // A reload can retain both tab ID and URL during the native permission prompt.
  const approvals = new Map();
  api.tabs.onUpdated?.addListener((id, change, tab) => {
    if (change.status === 'loading' || change.url || change.discarded) approvals.delete(id);
    if (change.url && tab?.active) sync();
  });
  api.tabs.onRemoved.addListener(id => approvals.delete(id));
  api.tabs.onReplaced?.addListener((added, removed) => approvals.delete(removed));
  api.windows?.onFocusChanged?.addListener(sync);
  return {
    create() {
      api.contextMenus.remove(autoMenu, () => {
        void api.runtime.lastError;
        api.contextMenus.create({
          id: autoMenu, type: 'checkbox', checked: false, visible: false, title: 'Float this site’s videos when I switch tabs',
          contexts: ['video', 'page'], documentUrlPatterns: ['http://*/*', 'https://*/*'],
        }, () => { void api.runtime.lastError; sync(); });
      });
    },
    // The menu click is the user gesture that lets Chrome ask for this one
    // site's access, so request it before anything else awaits. The checkbox
    // state the user saw is their intent.
    clicked(info, tab) {
      const site = tab?.active && !tab.incognito && !(info.frameId > 0) && info.pageUrl === tab.url && autoPipSite(tab.url);
      // Act only on a checkbox that showed this site's own state. Otherwise
      // the user agreed to another site's label, so redraw and ask again.
      // After a worker restart Chrome kept the menu scoped to the site it
      // names, so a click from this site's page saw this site's label.
      const fresh = site && !syncing && (shown === undefined || (shown?.site === site &&
        (typeof info.wasChecked === 'boolean' ? info.wasChecked === shown.checked : info.checked !== shown.checked)));
      if (!fresh) return sync();
      const key = AUTO_PIP_PREFIX + site;
      approvals.delete(tab.id);
      if (!info.checked) {
        return api.storage.local.remove([key, 'breezerAutoPip:' + new URL(tab.url).origin]).catch(() => {}).then(sync);
      }
      const approval = Symbol();
      approvals.set(tab.id, approval);
      const valid = () => approvals.get(tab.id) === approval;
      return api.permissions.request({ origins: [site + '/*'] }).then(async granted => {
        if (!granted || !valid()) return sync();
        const [document] = await api.scripting.executeScript({ target: { tabId: tab.id }, func: () => location.href });
        const current = await api.tabs.get(tab.id);
        if (!valid() || !document?.documentId || document.frameId !== 0 || document.result !== tab.url ||
            !current.active || current.incognito || current.url !== tab.url || current.pendingUrl ||
            current.windowId !== tab.windowId) return sync();
        await api.storage.local.set({ [key]: true });
        await refresh();
        if (valid()) await api.scripting.executeScript({
          target: { tabId: tab.id, documentIds: [document.documentId] }, files: ['media-tools-autopip.js'],
        });
      }).catch(() => sync()).finally(() => {
        if (valid()) approvals.delete(tab.id);
      });
    },
  };
}

// A tab keeps its ID across window moves. Store only floating documents so a
// newly opened sidebar can recover the signal even after the worker sleeps.
const pipKey = 'breezer.media.pip';
function trackPictureInPicture(api) {
  const session = api.storage?.session;
  if (!session || !api.runtime.onMessage || !api.tabs?.onUpdated) return;
  let floating;
  let pending = Promise.resolve();
  function update(tabId, active, documentId) {
    pending = pending.then(async () => {
      floating ??= (await session.get(pipKey))[pipKey] || {};
      if (active) {
        if (floating[tabId] === documentId) return;
        floating[tabId] = documentId;
      } else {
        if (!floating[tabId] || (documentId && floating[tabId] !== documentId)) return;
        delete floating[tabId];
      }
      if (Object.keys(floating).length) await session.set({ [pipKey]: floating });
      else await session.remove(pipKey);
    }).catch(() => { floating = undefined; });
  }
  api.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== pipKey || typeof message.active !== 'boolean') return;
    const { tab, documentId, url } = sender;
    if (!sender.id || sender.id !== api.runtime.id || sender.frameId !== 0 || sender.documentLifecycle !== 'active' ||
        typeof documentId !== 'string' || !documentId || !Number.isInteger(tab?.id) || tab.id < 0 ||
        tab.incognito !== false || url !== tab.url || !/^https?:\/\//.test(url)) return;
    try {
      if (sender.origin !== new URL(url).origin) return;
    } catch { return; }
    update(tab.id, message.active, documentId);
  });
  api.tabs.onUpdated.addListener((id, change) => {
    if (change.status === 'loading' || change.discarded) update(id, false);
  });
  api.tabs.onRemoved.addListener(id => update(id, false));
  api.tabs.onReplaced?.addListener((added, removed) => update(removed, false));
}

export function registerMediaTools(api) {
  if (!api.contextMenus?.onClicked) return;
  trackPictureInPicture(api);
  registerSiteMute(api);
  const automatic = registerAutoPip(api);
  api.runtime.onInstalled.addListener(() => {
    automatic?.create();
    api.contextMenus.remove(menu, () => {
      void api.runtime.lastError;
      api.contextMenus.create({
        id: menu, title: 'Media controls…', contexts: ['video', 'audio', 'page'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
    });
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === autoMenu) return automatic?.clicked(info, tab);
    if (info.menuItemId !== menu || !tab?.active || tab.incognito || info.frameId > 0 ||
        info.pageUrl !== tab.url || !/^https?:\/\//.test(tab.url)) return;
    return api.scripting.executeScript({
      target: { tabId: tab.id }, func: showMediaControls,
      args: [tab.url, info.srcUrl || '', pipKey, SITE_MUTE_MESSAGE, MUTED_SITES_KEY, AUTO_PIP_PREFIX],
    }).catch(() => {}); // Protected page or the activeTab grant expired.
  });
}

// Runs in Chromium's isolated world, only for this document and selected player.
async function showMediaControls(url, src, pipKey, siteMessage, sitesKey, approvalPrefix) {
  if (location.href !== url || document.hidden) return;
  globalThis.breezerCloseMediaTools?.();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const key = 'breezerAutoPip:' + location.origin;
  const matches = item => src && (item.currentSrc === src || item.src === src);
  const players = [...document.querySelectorAll('video,audio')].filter(item =>
    matches(item) || (!item.paused && !item.ended) ||
    (item.checkVisibility() && item.clientWidth && item.clientHeight));
  const candidates = src ? players.filter(matches) : players;
  const initial = candidates.find(item => !item.paused && !item.ended) || candidates[0];
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;top:12px!important;right:12px!important;z-index:2147483647!important';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    article { color-scheme:light dark; width:min(304px,100vw - 52px); max-height:calc(100dvh - 52px); overflow:auto;
      font:13px/1.4 system-ui; color:light-dark(#152c3e,#eff7ff); background:light-dark(#f5faff,#152c3e);
      padding:12px; border:1px solid #779aba66; border-radius:14px; box-shadow:0 5px 24px #001b3740; accent-color:light-dark(#1265a5,#83caff) }
    header,div,label { display:flex; align-items:center; gap:6px; flex-wrap:wrap }
    header { justify-content:space-between; font-weight:650 }
    header span { margin-left:auto; font-weight:500; font-variant-numeric:tabular-nums }
    select { width:100%; margin-top:8px; padding:5px; font:inherit; color:inherit; background:transparent;
      border:1px solid #779aba99; border-radius:7px; text-overflow:ellipsis }
    div,label { margin-top:10px }
    button { font:inherit; font-weight:550; color:inherit; cursor:pointer; border:none; border-radius:7px; background:#669aca24; padding:6px 9px }
    header button { font-size:18px; background:none; padding:0 7px }
    div button { flex:auto }
    button:enabled:hover { background:#669aca50 }
    :focus-visible { outline:2px solid light-dark(#1265a5,#83caff); outline-offset:2px }
    :disabled { opacity:.55; cursor:default }
    input[type=range] { flex:1; min-width:50px }
    output { min-width:4ch; text-align:right; font-variant-numeric:tabular-nums }
    small,p { display:block; font-size:12px; margin:5px 0 0; overflow-wrap:anywhere }
    p:empty, [hidden] { display:none }
  `;
  root.append(style);
  function add(parent, tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  function button(parent, name, action) {
    const node = add(parent, 'button', name);
    node.onclick = action;
    return node;
  }
  const panel = add(root, 'article');
  panel.setAttribute('aria-label', 'Breezer media controls');
  const title = add(panel, 'header', 'Media controls');
  const remaining = add(title, 'span');
  const previousFocus = document.activeElement;
  const dismiss = button(title, '×', close);
  dismiss.setAttribute('aria-label', 'Close media controls');
  dismiss.setAttribute('aria-keyshortcuts', 'Escape');
  let selection, seekSelected, focusLost = false;
  // A focused control that is removed or disabled drops focus to the page.
  // Keep it in the panel on the next control the reader can use.
  function keepFocus(fallback) {
    const target = [fallback, picker, dismiss].find(node => node?.isConnected && !node.hidden && !node.disabled);
    target?.focus({ preventScroll: true });
    focusLost = !target;
  }
  let picker;
  function close() {
    // Return keyboard focus from the panel, or from a control that vanished
    // while focused, to where the reader was.
    const active = document.activeElement;
    const restore = (active === host || ((!active || active === document.body) && focusLost)) &&
      previousFocus?.isConnected && previousFocus !== document.body;
    selection?.abort();
    lifetime.abort();
    host.remove();
    if (restore) previousFocus.focus({ preventScroll: true });
    delete globalThis.breezerCloseMediaTools;
    globalThis.breezerAutoPip?.sync(); // An approved site's own float report resumes.
  }
  globalThis.breezerCloseMediaTools = close;
  document.documentElement.append(host);
  // Leave page inputs and embedded editors alone when invoked from a page menu.
  if (previousFocus === initial || (previousFocus === document.body && !previousFocus.isContentEditable)) {
    dismiss.focus({ preventScroll: true });
  }
  window.addEventListener('pagehide', close, { signal });
  panel.onkeydown = event => {
    event.stopPropagation();
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.target.matches('button') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      if (seekSelected?.(event.key === 'ArrowLeft' ? -10 : 10)) event.preventDefault();
    }
  };
  // Mute Site covers every tab on this host, now and after a restart. The
  // background worker owns the list; this only asks it to change.
  function siteControls() {
    const row = add(panel, 'div');
    const toggle = button(row, 'Mute site', async () => {
      toggle.disabled = true;
      try {
        const reply = await chrome.runtime.sendMessage({ type: siteMessage, muted: !muted });
        if (reply?.error) siteStatus.textContent = reply.error;
      } catch {
        siteStatus.textContent = 'Couldn’t change this site’s sound.';
      } finally {
        if (!signal.aborted) toggle.disabled = false;
      }
    });
    toggle.title = 'Silence every ' + location.hostname + ' tab, including new ones';
    const siteStatus = add(panel, 'p');
    siteStatus.setAttribute('role', 'status');
    let muted = false;
    const show = value => {
      muted = Array.isArray(value) && value.includes(location.hostname);
      toggle.textContent = muted ? 'Unmute site' : 'Mute site';
      toggle.setAttribute('aria-pressed', String(muted));
      if (siteStatus.textContent && !siteStatus.textContent.startsWith('Couldn')) siteStatus.textContent = '';
    };
    const changed = changes => { if (changes[sitesKey]) show(changes[sitesKey].newValue); };
    chrome.storage.local.onChanged.addListener(changed);
    signal.addEventListener('abort', () => chrome.storage.local.onChanged.removeListener(changed));
    chrome.storage.local.get(sitesKey).then(saved => { if (!signal.aborted) show(saved[sitesKey]); }, () => {});
  }
  if (!initial) {
    add(panel, 'p', 'No media found. Try opening the player in its own tab.');
    siteControls();
    return;
  }

  let reported = false;
  function reportPip() {
    const active = !signal.aborted && !!document.pictureInPictureElement && players.includes(document.pictureInPictureElement);
    if (reported === active) return;
    reported = active;
    chrome.runtime.sendMessage({ type: pipKey, active }).catch(() => {});
  }
  for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) {
    document.addEventListener(type, reportPip, { capture: true, signal });
  }
  signal.addEventListener('abort', reportPip);
  reportPip();

  picker = add(panel, 'select');
  picker.setAttribute('aria-label', 'Media player');
  picker.hidden = players.length === 1;
  for (const [index, item] of players.entries()) {
    const name = item.getAttribute('aria-label')?.trim() || item.title.trim();
    const type = item instanceof HTMLVideoElement ? 'Video' : 'Audio';
    const option = add(picker, 'option', type + ' ' + (index + 1) + (name ? ' — ' + name : ''));
    option.value = index;
    option.selected = item === initial;
  }
  const controls = add(panel, 'section');
  siteControls();
  let selected;
  function choose() {
    const hadFocus = controls.contains(root.activeElement);
    selection?.abort();
    seekSelected = undefined;
    controls.replaceChildren();
    if (hadFocus) keepFocus();
    remaining.textContent = '';
    selected = players[picker.value];
    if (!selected?.isConnected) {
      add(controls, 'p', 'Player removed. Choose another player.');
      return;
    }
    selection = new AbortController();
    return bind(selected, controls, selection.signal);
  }
  picker.onchange = choose;

  // Watch only the original players’ ancestor chains while the panel is open.
  const watched = new Set();
  const removal = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (watched.has(node)) return watchPlayers();
      }
    }
  });
  function watchPlayers() {
    removal.disconnect();
    watched.clear();
    watched.add(host);
    if (!host.isConnected) return close();
    for (const option of [...picker.options]) {
      const item = players[option.value];
      if (!item.isConnected || item.ownerDocument !== document) {
        players[option.value] = null;
        option.remove();
        continue;
      }
      watched.add(item);
      for (let parent = item.parentNode; parent && !watched.has(parent); parent = parent.parentNode) {
        watched.add(parent);
        removal.observe(parent, { childList: true });
      }
    }
    if (!picker.length) return close();
    if (selected && !players.includes(selected)) {
      picker.selectedIndex = -1;
      choose();
    }
    reportPip();
  }
  signal.addEventListener('abort', () => removal.disconnect());
  watchPlayers();
  return choose();

  async function bind(player, panel, signal) {
    const isVideo = player instanceof HTMLVideoElement;
    let automatic = false, exiting = false, focusBefore = null, sessionHandler = false;
    signal.addEventListener('abort', () => {
      if (automatic && document.pictureInPictureElement === player) exit();
      if (sessionHandler) mediaSession(false);
      if (globalThis.breezerMediaToolsAuto === automaticRequest) delete globalThis.breezerMediaToolsAuto;
    });
    seekSelected = seek;
    const transport = add(panel, 'div');
    function canSeek() {
      return player?.isConnected && Number.isFinite(player.duration) && player.duration > 0;
    }
    function seek(seconds) {
      if (!canSeek()) return false;
      player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + seconds));
      updateTime();
      return true;
    }

    // Native controls share the player's event target. Reserve the bottom strip
    // and centre, and cancel only a completed pair of short, nearby side taps.
    let start, last;
    function resetTaps() {
      start = last = null;
    }
    player.addEventListener('touchstart', event => {
      if (event.defaultPrevented || event.touches.length !== 1) return resetTaps();
      start = event.timeStamp;
    }, { signal, passive: true });
    player.addEventListener('touchmove', resetTaps, { signal, passive: true });
    player.addEventListener('touchcancel', resetTaps, { signal, passive: true });
    player.addEventListener('touchend', event => {
      const previous = last;
      const began = start;
      resetTaps();
      if (began == null || event.timeStamp - began > 300 || event.defaultPrevented || !event.cancelable ||
          event.touches.length || event.changedTouches.length !== 1 || !host.isConnected || document.hidden) return;
      const rect = player.getBoundingClientRect();
      const { clientX, clientY } = event.changedTouches[0];
      const x = clientX - rect.left, y = clientY - rect.top;
      if (x < 0 || x >= rect.width || y < 0 || y >= rect.height - (player.controls ? 64 : 0)) return;
      const side = x < rect.width / 3 ? -1 : x > rect.width * 2 / 3 ? 1 : 0;
      if (!side) return;
      if (previous?.side === side && event.timeStamp - previous.time <= 350 &&
          Math.hypot(x - previous.x, y - previous.y) <= 32) {
        if (seek(side * 10)) event.preventDefault();
      } else {
        last = { x, y, side, time: event.timeStamp };
      }
    }, { signal, passive: false });
    const back = button(transport, '−10 s', () => seek(-10));
    back.setAttribute('aria-keyshortcuts', 'ArrowLeft');
    const play = button(transport, 'Play', () => {
      if (player.paused) player.play().catch(() => { status.textContent = 'Start playback in the site’s player.'; });
      else player.pause();
    });
    const forward = button(transport, '+10 s', () => seek(10));
    forward.setAttribute('aria-keyshortcuts', 'ArrowRight');
    const pip = button(transport, 'Float', () => {
      if (document.pictureInPictureElement === player) exit();
      else enter('');
    });
    pip.hidden = !isVideo;
    pip.title = 'Picture-in-picture';
    const hint = add(panel, 'small', isVideo
      ? 'Use ← or → on a button or double-tap either side of the video to skip 10 seconds.'
      : 'Use ← or → on a button to skip 10 seconds.');
    hint.textContent += isVideo ? ' Return brings a floating video back here.' : '';
    const sound = add(panel, 'div');
    const mute = button(sound, 'Mute', () => { player.muted = !player.muted; });
    const volume = add(sound, 'input');
    volume.type = 'range';
    volume.setAttribute('aria-label', 'Media volume');
    volume.oninput = () => { player.volume = volume.valueAsNumber / 100; };
    const amount = add(sound, 'output');
    const label = add(panel, 'label');
    const auto = add(label, 'input');
    auto.type = 'checkbox';
    label.append('Float when I switch tabs');
    const note = add(panel, 'small', 'Remember for ' + location.host + ' while Media controls are open.');
    label.hidden = note.hidden = !isVideo;
    const status = add(panel, 'p');
    status.setAttribute('role', 'status');

    function available() {
      return isVideo && document.pictureInPictureEnabled && player.requestPictureInPicture && !player.disablePictureInPicture;
    }
    function updateTime() {
      if (!canSeek()) {
        remaining.textContent = player.duration === Infinity ? 'Live' : '';
        return;
      }
      const seconds = Math.ceil(Math.max(0, player.duration - player.currentTime));
      const digits = value => String(value).padStart(2, '0');
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor(seconds / 60) % 60;
      const clock = hours ? hours + ':' + digits(minutes) : minutes;
      const text = clock + ':' + digits(seconds % 60) + ' left';
      if (remaining.textContent !== text) remaining.textContent = text;
    }
    player.addEventListener('timeupdate', () => { if (canSeek()) updateTime(); }, { signal });
    function refresh() {
      const focused = root.activeElement;
      updateTime();
      play.textContent = player.paused ? 'Play' : 'Pause';
      hint.hidden = back.disabled = forward.disabled = !canSeek();
      mute.textContent = player.muted ? 'Unmute' : 'Mute';
      volume.value = Math.round(player.volume * 100);
      amount.textContent = volume.value + '%';
      volume.setAttribute('aria-valuetext', amount.textContent + (player.muted ? ', muted' : ''));
      const floating = document.pictureInPictureElement;
      pip.textContent = floating === player ? 'Return' : 'Float';
      pip.disabled = !available() || !player.videoWidth;
      auto.disabled = !available() && !auto.checked;
      if (isVideo && !available()) status.textContent = 'Picture-in-picture is unavailable on this video.';
      else if (status.textContent.startsWith('Picture-in-picture is unavailable')) status.textContent = '';
      if (focused?.disabled || focused?.hidden) keepFocus(play);
    }
    for (const type of ['play', 'pause', 'volumechange', 'durationchange', 'emptied', 'resize']) {
      player.addEventListener(type, refresh, { signal });
    }
    for (const type of ['enterpictureinpicture', 'leavepictureinpicture']) {
      document.addEventListener(type, refresh, { capture: true, signal });
    }
    const observer = new MutationObserver(refresh);
    observer.observe(player, { attributes: true, attributeFilter: ['disablepictureinpicture'] });
    signal.addEventListener('abort', () => observer.disconnect());
    refresh();

    function exit() {
      exiting = true;
      document.exitPictureInPicture().catch(() => {
        exiting = false;
        status.textContent = 'Close the floating window to return.';
      });
    }
    // mode: '' when the user chose Float, which may replace another of this
    // page's floats; 'tab' on a tab switch; 'session' when Chrome offers an
    // automatic float through the page's media session.
    async function enter(mode) {
      const floating = document.pictureInPictureElement;
      if (!available() || !player.isConnected || !player.videoWidth || floating === player || (floating && mode)) return;
      status.textContent = '';
      const active = document.activeElement;
      try {
        await player.requestPictureInPicture();
        automatic = !!mode;
        focusBefore = active === host ? root.activeElement : active;
        if (mode && (signal.aborted || !auto.checked || (mode === 'tab' && !document.hidden))) {
          if (document.pictureInPictureElement === player) exit();
        } else if (!mode) status.textContent = 'Floating. Choose Return to bring it back.';
      } catch {
        status.textContent = mode ? 'Automatic floating was blocked. Click Float before switching tabs.' : 'This video couldn’t open in picture-in-picture.';
      }
    }
    function automaticRequest() {
      if (auto.checked) enter('session');
    }
    function mediaSession(on) {
      try {
        navigator.mediaSession.setActionHandler('enterpictureinpicture', on ? automaticRequest : null);
        sessionHandler = on;
      } catch { sessionHandler = false; } // Chrome without automatic picture-in-picture.
    }
    // Bring the reader back to the player they floated: keep it in view and,
    // if the page lost keyboard focus meanwhile, restore it where it was.
    function returnToSource() {
      const rect = player.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) {
        player.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      const active = document.activeElement;
      if ((!active || active === document.body) && focusBefore?.isConnected && focusBefore !== document.body) {
        focusBefore.focus({ preventScroll: true });
      }
    }
    // Chrome pauses a video whose floating window is closed. Closing the
    // window should only dismiss it, so playback stopped with it resumes. A
    // pause the user made earlier, or the end of the video, is kept.
    let pausedAt = -Infinity, resumeUntil = 0;
    player.addEventListener('pause', () => {
      if (performance.now() < resumeUntil) {
        resumeUntil = 0;
        player.play().catch(() => {});
      } else pausedAt = performance.now();
    }, { signal });
    player.addEventListener('leavepictureinpicture', () => {
      const ours = exiting, wasAutomatic = automatic;
      exiting = automatic = false;
      if (!ours && !player.ended) {
        if (!player.paused) resumeUntil = performance.now() + 500;
        else if (performance.now() - pausedAt < 500) player.play().catch(() => {});
      }
      if (document.hidden) return;
      if (!wasAutomatic) returnToSource();
      if (!wasAutomatic || ours) status.textContent = 'Back on the page.';
    }, { signal });
    document.addEventListener('visibilitychange', () => {
      resetTaps();
      if (!host.isConnected || !player.isConnected) return close();
      if (document.hidden) {
        if (auto.checked && !player.paused && !player.ended && !document.fullscreenElement) enter('tab');
      } else if (automatic && document.pictureInPictureElement === player) exit();
    }, { signal });

    if (!isVideo) return;
    // The page menu approves a site for every visit. Only the worker records
    // that approval; this panel can show or withdraw it.
    const approvedKey = approvalPrefix + location.protocol + '//' + location.hostname;
    function preference(saved) {
      const approved = saved[approvedKey] === true;
      auto.checked = saved[key] === true || approved;
      note.textContent = approved
        ? 'Floats on every visit to ' + location.hostname + '. Turn off here or in the page menu.'
        : 'Remember for ' + location.host + ' while Media controls are open.';
      if (!auto.checked && automatic && document.pictureInPictureElement === player) exit();
      // An approved site's own script answers Chrome's automatic request.
      const handle = auto.checked && !globalThis.breezerAutoPip;
      if (handle !== sessionHandler) mediaSession(handle);
      if (auto.checked) globalThis.breezerMediaToolsAuto = automaticRequest;
      else if (globalThis.breezerMediaToolsAuto === automaticRequest) delete globalThis.breezerMediaToolsAuto;
      refresh();
    }
    const load = () => chrome.storage.local.get([key, approvedKey]).then(saved => { if (!signal.aborted) preference(saved); });
    const changed = changes => { if (changes[key] || changes[approvedKey]) load().catch(() => {}); };
    chrome.storage.local.onChanged.addListener(changed);
    signal.addEventListener('abort', () => chrome.storage.local.onChanged.removeListener(changed));
    auto.onchange = async () => {
      try {
        if (auto.checked) await chrome.storage.local.set({ [key]: true });
        else await chrome.storage.local.remove([key, approvedKey]);
      } catch {
        auto.checked = false;
        status.textContent = 'Couldn’t save this choice.';
      }
    };
    await load();
  }
}
