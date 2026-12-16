(() => {
  const key = 'breezer-mouse:' + location.protocol + '//' + location.hostname;
  let bindings, start, consumed;
  const reset = () => { start = consumed = null; };
  const button = { 1: 'middle', 3: 'previous', 4: 'next' };
  const modified = event => event.ctrlKey || event.shiftKey || event.metaKey;
  function down(event) {
    if (!event.isTrusted) return;
    reset();
    if (!bindings || modified(event) || event.buttons !== [1, 4, 2, 8, 16][event.button]) return;
    const drag = event.button === 2;
    if (drag ? !['left', 'right', 'up', 'down'].some(dir => bindings[dir])
             : event.altKey || !bindings[button[event.button]]) return;
    start = event;
    if (!drag || event.altKey) event.preventDefault();
  }
  function up(event) {
    if (!event.isTrusted || !start) return;
    const press = start;
    start = null;
    if (event.button !== press.button || modified(event) || event.altKey !== press.altKey) return;
    const dx = event.clientX - press.clientX;
    const dy = event.clientY - press.clientY;
    const x = Math.abs(dx), y = Math.abs(dy);
    let input = button[event.button];
    if (event.button === 2) {
      if (Math.max(x, y) < 48 || Math.max(x, y) < Math.min(x, y) * 1.5) return;
      input = x > y ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
    } else if (Math.max(x, y) > 8) return;
    const action = bindings[input];
    if (!action) return;
    consumed = event.button;
    event.preventDefault();
    if (action === 'top' || action === 'bottom') {
      window.scrollTo({ top: action === 'top' ? 0 : document.scrollingElement.scrollHeight, behavior: 'instant' });
    } else {
      void chrome.runtime.sendMessage({ mouseGesture: input, action }).catch(() => {});
    }
  }
  function menu(event) {
    if (!event.isTrusted || event.button !== 2) return;
    // Some platforms open the menu on press. Only Alt/Option reserves that press.
    if (consumed === 2 || (start?.button === 2 && start.altKey)) event.preventDefault();
    else start = null;
    consumed = null;
  }
  function auxiliary(event) {
    if (event.isTrusted && event.button === consumed && event.button !== 2) {
      event.preventDefault();
      consumed = null;
    }
  }
  function configure(value) {
    reset();
    bindings = value;
    const listen = value ? 'addEventListener' : 'removeEventListener';
    for (const [type, handler] of Object.entries({
      mousedown: down, mouseup: up, contextmenu: menu, auxclick: auxiliary, pagehide: reset,
    })) window[listen](type, handler, true);
  }
  window.addEventListener('blur', reset);
  window.addEventListener('pageshow', event => {
    if (event.persisted) void chrome.storage.local.get(key).then(prefs => configure(prefs[key]));
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[key]) configure(changes[key].newValue);
  });
  void chrome.storage.local.get(key).then(prefs => configure(prefs[key]));
})();
