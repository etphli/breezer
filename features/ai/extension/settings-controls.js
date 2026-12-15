// `text` in attrs sets textContent instead of an attribute.
export function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  return node;
}

// Arrow keys move and select inside a role="radiogroup" (roving tabindex).
export function wireRadioGroup(group, onSelect) {
  group.addEventListener('click', (event) => {
    const radio = event.target.closest('[role="radio"]');
    if (radio && group.contains(radio) && radio.getAttribute('aria-disabled') !== 'true') onSelect(radio.dataset.value);
  });
  group.addEventListener('keydown', (event) => {
    const radios = [...group.querySelectorAll('[role="radio"]')];
    const at = radios.indexOf(event.target.closest('[role="radio"]'));
    if (at < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = radios[(at + step + radios.length) % radios.length];
    next.focus();
    if (next.getAttribute('aria-disabled') !== 'true') onSelect(next.dataset.value);
  });
}

export function setRadioValue(group, value) {
  const radios = group.querySelectorAll('[role="radio"]');
  let matched = false;
  for (const radio of radios) {
    const checked = radio.dataset.value === value;
    matched ||= checked;
    radio.setAttribute('aria-checked', String(checked));
    radio.tabIndex = checked ? 0 : -1;
  }
  if (!matched && radios.length) radios[0].tabIndex = 0;
}

// A checkbox saved in extension storage, on unless the stored value is false. It stays
// disabled until the saved value loads, locks while a save is pending and returns to its
// previous state when the save fails. `report` shows status text; '' clears it.
// Resolves false when the saved value could not be read, leaving the switch disabled.
export async function mountStoredToggle(input, { api, key, report, loadError, saveError, savedText = () => '' }) {
  input.disabled = true;
  try {
    input.checked = (await api.storage.local.get(key))?.[key] !== false;
  } catch {
    report(loadError);
    return false;
  }
  input.disabled = false;
  input.addEventListener('change', async () => {
    const value = input.checked;
    input.disabled = true;
    report('');
    try {
      await api.storage.local.set({ [key]: value });
      report(savedText(value));
    } catch {
      input.checked = !value;
      report(saveError);
    } finally {
      input.disabled = false;
    }
  });
  return true;
}

// Requests to the background over a runtime port named `name`, opened on first use.
// The background may retire an idle port; the next request opens a new one. Messages
// from a replaced or closed port are ignored.
//
// Each request gets its own id and timer and settles once: onReply with the matching
// message, or onFail(reason) where reason is 'timeout', 'disconnected' (the port
// closed), 'unreachable' (posting failed) or 'closed' (the channel was disposed).
// A lost port fails every pending request and calls onClose(count of failed requests).
// Requests are never replayed. With onProgress, messages of type 'progress' for a
// pending request go there and leave it pending. Messages without a pending id go to onEvent.
export function createPortChannel(api, name, { idPrefix = '', onEvent = () => {}, onClose = () => {} } = {}) {
  const pending = new Map();
  let sequence = 0, port = null, closed = false;

  const take = (id) => {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    clearTimeout(entry.timer);
    return entry;
  };
  const failAll = (reason) => {
    const ids = [...pending.keys()];
    for (const id of ids) take(id)?.onFail(reason);
    return ids.length;
  };
  const lost = (reason) => {
    port = null;
    onClose(failAll(reason));
  };
  const connect = () => {
    if (port) return port;
    const connection = api.runtime.connect({ name });
    port = connection;
    connection.onMessage.addListener((message) => {
      if (closed || port !== connection) return;
      const entry = pending.get(message?.id);
      if (!entry) {
        onEvent(message);
      } else if (message.type === 'progress' && entry.onProgress) {
        entry.onProgress(message);
      } else {
        take(message.id);
        entry.onReply(message);
      }
    });
    connection.onDisconnect.addListener(() => {
      void api.runtime.lastError;
      if (!closed && port === connection) lost('disconnected');
    });
    return connection;
  };

  return {
    get closed() { return closed; },
    get connected() { return port !== null; },
    // Returns the request id while it is pending, or null when the channel is closed or
    // the request already failed.
    request(message, { timeoutMs, onReply, onProgress, onFail = () => {} }) {
      if (closed) return null;
      const id = idPrefix + ++sequence;
      const timer = setTimeout(() => take(id)?.onFail('timeout'), timeoutMs);
      pending.set(id, { timer, onReply, onProgress, onFail });
      try {
        connect().postMessage({ ...message, id });
      } catch {
        const connection = port;
        port = null;
        try { connection?.disconnect(); } catch {}
        lost('unreachable');
      }
      return pending.has(id) ? id : null;
    },
    // Forgets a pending request without settling it; a late reply is then ignored.
    cancel(id) { take(id); },
    dispose() {
      closed = true;
      failAll('closed');
      const connection = port;
      port = null;
      connection?.disconnect();
    },
  };
}

const $ = (id) => document.getElementById(id);
const REQUEST_TIMEOUT_MS = 65_000;
const STATUS_POLL_MS = 2000;
const BUSY_PHASES = ['downloading', 'verifying', 'restarting'];
const TERMINAL_PHASES = ['installed', 'failed'];

// The updater host owns the checked release, so a lost connection invalidates Install
// and asks for another check. Installation is never replayed (docs/updating.md).
export function mountUpdates(api, { sidebar = false } = {}) {
  const prefix = sidebar ? 'sidebar-update' : 'update';
  const container = $(sidebar ? prefix : 'update-settings');
  if (!container) return;
  const status = $(prefix + '-status'), check = $(prefix + '-check'), install = $(prefix + '-install');
  let pending = null, poll = null, available = false, installing = false;

  const showCheck = () => { check.hidden = sidebar && container.hidden; };
  const showError = (text) => {
    status.textContent = text;
    status.dataset.state = 'error';
  };
  const stopPolling = () => {
    clearInterval(poll);
    poll = null;
  };
  const disconnected = (interrupted) => {
    const needsCheck = interrupted > 0 || available || installing;
    stopPolling();
    pending = null;
    available = false;
    installing = false;
    check.disabled = false;
    showCheck();
    install.disabled = true;
    install.hidden = true;
    if (needsCheck) showError(sidebar ? 'Update check disconnected.' : 'The update check disconnected. Choose Check for updates to retry.');
  };
  const failed = (reason) => {
    // A lost port is handled once by disconnected(); disposal shows nothing.
    if (reason !== 'timeout') return;
    pending = null;
    check.disabled = false;
    showCheck();
    install.hidden = true;
    showError(sidebar ? 'Update check timed out.' : 'The update check did not respond. Choose Check for updates to retry.');
  };
  const replied = (message) => {
    pending = null;
    check.disabled = false;
    if (!message.ok) {
      showCheck();
      showError(String(message.error)
        .replace(/Update helper unavailable\.?/i, 'The update check is unavailable.')
        .replace(/Try again\.?$/i, 'Choose Check for updates to retry.'));
      return;
    }
    const value = message.value;
    status.dataset.state = value.phase === 'failed' ? 'error' : '';
    status.textContent = sidebar && value.available
      ? 'Update ready'
      : value.notice || (value.available ? `Breezer ${value.version} is available.` : status.textContent);
    if (sidebar && value.available === true) container.hidden = false;
    if (value.available !== undefined) {
      available = value.available === true;
      install.hidden = !available;
    }
    check.hidden = sidebar
      ? container.hidden || available || Boolean(value.installing) || !TERMINAL_PHASES.includes(value.phase)
      : available && value.phase !== 'failed';
    if (sidebar && value.available === false && !installing && !value.installing) container.hidden = true;
    install.disabled = !available;
    if (BUSY_PHASES.includes(value.phase)) check.disabled = true;
    if (value.installing) {
      installing = true;
      available = false;
      check.disabled = true;
      install.hidden = true;
      poll ??= setInterval(() => request('update-status'), STATUS_POLL_MS);
    }
    if (TERMINAL_PHASES.includes(value.phase)) {
      installing = false;
      stopPolling();
      check.disabled = false;
    }
  };

  const channel = createPortChannel(api, 'breezer-updates', { onClose: disconnected });
  const request = (type) => {
    if (channel.closed || pending || (type === 'update-install' && !available)) return;
    status.dataset.state = '';
    check.disabled = true;
    install.disabled = true;
    if (type === 'update-check') status.textContent = 'Checking GitHub releases…';
    pending = channel.request({ type }, { timeoutMs: REQUEST_TIMEOUT_MS, onReply: replied, onFail: failed });
  };
  check.addEventListener('click', () => request('update-check'));
  install.addEventListener('click', () => request('update-install'));
  const dispose = () => {
    channel.dispose();
    stopPolling();
  };
  window.addEventListener('pagehide', dispose, { once: true });
  request('update-check');
  return { dispose };
}
