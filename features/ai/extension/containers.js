// Only local names and colours live here. Native SiteInstances own tab identity.
const KEY = 'breezer.tab-containers.v1';
const COLORS = { Tide: '#3576c4', Mint: '#168361', Rose: '#c34f71', Dusk: '#9560cc', Amber: '#b37416' };
const LIMIT = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DEFAULT = { id: '', name: 'Regular tabs' };
const clean = name => name.normalize('NFKC').trim().replace(/ +/g, ' ');
const key = name => clean(name).toLowerCase();

export function validateContainers(items) {
  const ids = new Set();
  const names = new Set([key(DEFAULT.name), 'unlisted container', 'tab containers', 'choose a destination']);
  if (!Array.isArray(items) || items.length > LIMIT) throw Error('Check the saved containers.');
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !UUID.test(item.id) || ids.has(item.id) ||
        !Object.hasOwn(COLORS, item.color)) throw Error('Check the saved containers.');
    if (typeof item.name !== 'string' || !item.name || item.name !== clean(item.name) ||
        item.name.length > 24 || /[\p{C}\p{Zl}\p{Zp}]/u.test(item.name)) {
      throw Error('Use a visible name of up to 24 characters.');
    }
    if (names.has(key(item.name))) throw Error('Choose a distinct container name.');
    names.add(key(item.name));
    ids.add(item.id);
  }
  return items;
}

export function mountContainers({ api, windowId }) {
  const native = api.breezerPrivate;
  if (!native?.getTabContainer || !native.openTabContainer) return;

  function call(method, ...args) {
    return new Promise((resolve, reject) => native[method](...args, result => {
      const error = api.runtime.lastError;
      if (error) reject(Error(error.message));
      else resolve(result);
    }));
  }
  const read = async () => validateContainers((await api.storage.local.get(KEY))[KEY] ?? []);
  const button = document.createElement('button');
  button.id = 'tab-containers';
  button.hidden = true;
  button.setAttribute('aria-haspopup', 'dialog');
  const dialog = document.createElement('dialog');
  dialog.id = 'container-editor';
  dialog.setAttribute('aria-labelledby', 'container-heading');
  // Static markup only. Names and native errors always use textContent.
  dialog.innerHTML = `
    <header><strong id="container-heading">Tab containers</strong><button type="button" aria-label="Close">×</button></header>
    <p id="container-current"></p>
    <p>Tabs in one container share cookies and site storage. History and saved passwords stay with this profile.</p>
    <select aria-label="Destination" id="container-destination"></select>
    <p id="container-selected" aria-live="polite" hidden></p>
    <button data-action="blank">New blank tab</button>
    <div id="container-reopen">
      <p>Reopen the full address with the destination’s login. Moving closes the original. Unsaved work can be lost.</p>
      <button data-action="copy">Open a copy</button>
      <button data-action="move">Move this tab</button>
    </div>
    <details><summary>Create container</summary>
      <form>
        <input id="container-name" aria-label="Container name" placeholder="Name" maxlength="24" required>
        <select id="container-color" aria-label="Colour"></select>
        <button>Save container</button>
      </form>
    </details>
    <p role="alert"></p>`;
  document.getElementById('space-dock').before(button, dialog);
  const find = selector => dialog.querySelector(selector);
  const destination = find('#container-destination');
  const color = find('#container-color');
  const name = find('#container-name');
  const status = find('[role=alert]');
  for (const value of Object.keys(COLORS)) color.add(new Option(value, value));
  let snapshot;
  let items = [];
  let revision = 0;
  let busy = false;

  function controls() {
    const selected = items.find(item => item.id === destination.value);
    find('#container-selected').hidden = !selected;
    find('#container-selected').textContent = selected ? 'Destination · ' + selected.name : '';
    destination.style.borderInlineStartColor = COLORS[selected?.color] || 'var(--line)';
    for (const action of dialog.querySelectorAll('[data-action]')) {
      action.disabled = busy || !selected || !snapshot ||
        (action.dataset.action === 'move' && selected.id === snapshot.containerId);
    }
    find('form button').disabled = busy;
  }
  function populate(selected = '-') {
    destination.replaceChildren(new Option('Choose a destination', '-'));
    for (const item of items) {
      destination.add(new Option(item.color ? item.name + ' · ' + item.color : item.name, item.id));
    }
    destination.value = selected;
    find('details').hidden = items.length > LIMIT;
    controls();
  }

  async function refresh(open = false) {
    const current = ++revision;
    snapshot = undefined;
    button.textContent = 'Tab containers';
    button.removeAttribute('title');
    button.removeAttribute('aria-label');
    button.style.removeProperty('--container-color');
    controls();
    try {
      const [tab, saved] = await Promise.all([call('getTabContainer'), read()]);
      if (current !== revision) return;
      items = [DEFAULT, ...saved];
      snapshot = tab;
      const active = items.find(item => item.id === tab.containerId);
      const label = active?.name || 'Unlisted container';
      button.textContent = tab.containerId ? label : 'Tab containers';
      button.title = 'Tab containers · ' + label;
      button.setAttribute('aria-label', button.title);
      button.style.setProperty('--container-color', COLORS[active?.color] || 'var(--muted)');
      button.hidden = false;
      if (open) {
        status.textContent = '';
        find('#container-current').textContent = 'Current tab · ' + label;
        find('#container-reopen').hidden = !tab.url;
        find('details').open = !saved.length;
        populate();
        dialog.showModal();
        (saved.length ? destination : name).focus();
      }
    } catch {
      if (current === revision) button.hidden = true;
    }
  }
  button.onclick = () => void refresh(true);
  find('header button').onclick = () => dialog.close();
  destination.onchange = controls;
  find('form').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    controls();
    const item = { name: clean(name.value), color: color.value, id: crypto.randomUUID() };
    try {
      const saved = await navigator.locks.request(KEY, async () => {
        const next = validateContainers([...(await read()), item]);
        await api.storage.local.set({ [KEY]: next });
        return next;
      });
      items = [DEFAULT, ...saved];
      name.value = status.textContent = '';
      find('details').open = false;
      populate(item.id);
      destination.focus();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      controls();
    }
  };
  for (const action of dialog.querySelectorAll('[data-action]')) {
    action.onclick = async () => {
      if (busy || !snapshot || action.disabled) return;
      busy = true;
      controls();
      try {
        await call('openTabContainer', destination.value, action.dataset.action,
          snapshot.tabId, snapshot.documentId, snapshot.url);
        dialog.close();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        busy = false;
        controls();
      }
    };
  }
  function changed() {
    if (dialog.open) dialog.close();
    void refresh();
  }
  api.tabs.onActivated.addListener(info => { if (info.windowId === windowId) changed(); });
  api.tabs.onUpdated.addListener((_id, change, tab) => {
    if (tab.windowId === windowId && tab.active && (change.url || change.status === 'complete')) changed();
  });
  api.tabs.onReplaced.addListener(changed);
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    // Chrome can deliver our own storage event after the save promise.
    // Leave the new destination selected, but invalidate external changes.
    const next = changes[KEY].newValue;
    if (Array.isArray(next) && next.length === items.length - 1 &&
        next.every((item, i) => item?.id === items[i + 1].id &&
          item.name === items[i + 1].name && item.color === items[i + 1].color)) return;
    if (!busy) changed();
  });
  void refresh();
}
