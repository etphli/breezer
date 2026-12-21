import { MUTED_SITES_KEY, SITE_MUTE_MESSAGE, registerSiteMute } from './media-tools-sites.js';

const menu = 'breezer-media-tools';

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
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.remove(menu, () => {
      void api.runtime.lastError;
      api.contextMenus.create({
        id: menu, title: 'Media controls…', contexts: ['video', 'audio', 'page'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
    });
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== menu || !tab?.active || tab.incognito || info.frameId > 0 ||
        info.pageUrl !== tab.url || !/^https?:\/\//.test(tab.url)) return;
    return api.scripting.executeScript({
      target: { tabId: tab.id }, func: showMediaControls,
      args: [tab.url, info.srcUrl || '', pipKey, SITE_MUTE_MESSAGE, MUTED_SITES_KEY],
    }).catch(() => {}); // Protected page or the activeTab grant expired.
  });
}

// Runs in Chromium's isolated world, only for this document and selected player.
async function showMediaControls(url, src, pipKey, siteMessage, sitesKey) {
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
  let selection, seekSelected;
  function close() {
    const restore = document.activeElement === host && previousFocus?.isConnected;
    selection?.abort();
    lifetime.abort();
    host.remove();
    if (restore) previousFocus.focus({ preventScroll: true });
    delete globalThis.breezerCloseMediaTools;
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

  const picker = add(panel, 'select');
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
    selection?.abort();
    seekSelected = undefined;
    controls.replaceChildren();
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
    let automatic = false;
    signal.addEventListener('abort', () => {
      if (automatic && document.pictureInPictureElement === player) exit();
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
      else enter(false);
    });
    pip.hidden = !isVideo;
    pip.title = 'Picture-in-picture';
    const hint = add(panel, 'small', isVideo
      ? 'Use ← or → on a button or double-tap either side of the video to skip 10 seconds.'
      : 'Use ← or → on a button to skip 10 seconds.');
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
      updateTime();
      play.textContent = player.paused ? 'Play' : 'Pause';
      hint.hidden = back.disabled = forward.disabled = !canSeek();
      mute.textContent = player.muted ? 'Unmute' : 'Mute';
      volume.value = Math.round(player.volume * 100);
      amount.textContent = volume.value + '%';
      pip.textContent = document.pictureInPictureElement === player ? 'Return' : 'Float';
      pip.disabled = !available() || !player.videoWidth ||
        !!(document.pictureInPictureElement && document.pictureInPictureElement !== player);
      auto.disabled = !available() && !auto.checked;
      if (isVideo && !available()) status.textContent = 'Picture-in-picture is unavailable on this video.';
      else if (status.textContent.startsWith('Picture-in-picture is unavailable')) status.textContent = '';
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
      document.exitPictureInPicture().catch(() => { status.textContent = 'Close the floating window to return.'; });
    }
    async function enter(isAuto) {
      if (!available() || !player.isConnected || !player.videoWidth || document.pictureInPictureElement) return;
      status.textContent = '';
      try {
        await player.requestPictureInPicture();
        automatic = isAuto;
        if (isAuto && (!document.hidden || signal.aborted || !auto.checked) && document.pictureInPictureElement === player) exit();
      } catch {
        status.textContent = isAuto ? 'Automatic floating was blocked. Click Float before switching tabs.' : 'This video couldn’t open in picture-in-picture.';
      }
    }
    player.addEventListener('leavepictureinpicture', () => { automatic = false; }, { signal });
    document.addEventListener('visibilitychange', () => {
      resetTaps();
      if (!host.isConnected || !player.isConnected) return close();
      if (document.hidden) {
        if (auto.checked && !player.paused && !player.ended && !document.fullscreenElement) enter(true);
      } else if (automatic && document.pictureInPictureElement === player) exit();
    }, { signal });

    if (!isVideo) return;
    function preference(value) {
      auto.checked = value === true;
      if (!auto.checked && automatic && document.pictureInPictureElement === player) exit();
      refresh();
    }
    const changed = changes => { if (changes[key]) preference(changes[key].newValue); };
    chrome.storage.local.onChanged.addListener(changed);
    signal.addEventListener('abort', () => chrome.storage.local.onChanged.removeListener(changed));
    auto.onchange = async () => {
      try {
        if (auto.checked) await chrome.storage.local.set({ [key]: true });
        else await chrome.storage.local.remove(key);
      } catch {
        auto.checked = false;
        status.textContent = 'Couldn’t save this choice.';
      }
    };
    const saved = await chrome.storage.local.get(key);
    if (!signal.aborted) preference(saved[key]);
  }
}
