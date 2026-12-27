import { readExperiments, watchExperiments } from './experiment-preferences.js';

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
        typeof item.color !== 'string' || !Object.hasOwn(COLORS, item.color)) throw Error('Check the saved containers.');
    if (typeof item.name !== 'string' || !item.name || item.name !== clean(item.name) ||
        item.name.length > 24 || /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(item.name)) {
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
      <p>Reopen the address with the destination’s login. Moving closes the original. Unsaved work can be lost.</p>
      <label hidden><input type="checkbox" id="container-include">
        Include the query or fragment. It may contain sign-in codes or private data.</label>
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
  const consent = find('#container-include');
  for (const value of Object.keys(COLORS)) color.add(new Option(value, value));
  let snapshot;
  let items = [];
  let labelsCurrent = false;
  let revision = 0;
  let enabled = false;
  let busy = false;
  let saving;

  function controls() {
    const selected = items.find(item => item.id === destination.value);
    find('#container-selected').hidden = !selected;
    find('#container-selected').textContent = selected ? 'Destination · ' + selected.name : '';
    destination.style.borderInlineStartColor = COLORS[selected?.color] || 'var(--line)';
    for (const action of dialog.querySelectorAll('[data-action]')) {
      action.disabled = busy || !selected || !snapshot ||
        (action.dataset.action !== 'blank' && (!snapshot.url ||
          (!consent.parentElement.hidden && !consent.checked))) ||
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
    consent.checked = false;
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
    if (dialog.open) controls();
    if (!enabled) {
      button.hidden = true;
      return;
    }
    try {
      // Only names and colours survive a switch. Always ask native code for
      // identity, and read fresh settings on a gesture or external change.
      const reload = open || !labelsCurrent;
      const [tab, saved] = await Promise.all([call('getTabContainer'), reload ? read() : null]);
      if (current !== revision) return;
      if (reload) {
        items = [DEFAULT, ...saved];
        labelsCurrent = true;
      }
      const active = items.find(item => item.id === tab.containerId);
      const label = active?.name || 'Unlisted container';
      button.textContent = tab.containerId ? label : 'Tab containers';
      button.title = 'Tab containers · ' + label;
      button.setAttribute('aria-label', button.title);
      button.style.setProperty('--container-color', COLORS[active?.color] || 'var(--muted)');
      button.hidden = false;
      if (open) {
        snapshot = tab;
        consent.parentElement.hidden = !/[?#]/.test(tab.url);
        status.textContent = '';
        find('#container-current').textContent = 'Current tab · ' + label;
        find('#container-reopen').hidden = !tab.url;
        find('details').open = !saved.length;
        populate();
        dialog.showModal();
        (saved.length ? destination : name).focus();
      }
    } catch {
      if (current === revision) {
        labelsCurrent = false;
        button.hidden = true;
      }
    }
  }
  button.onclick = () => void refresh(true);
  find('header button').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!dialog.open) snapshot = undefined;
  };
  destination.onchange = () => {
    consent.checked = false;
    controls();
  };
  consent.onchange = controls;
  find('form').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    controls();
    const started = revision;
    const item = { name: clean(name.value), color: color.value, id: crypto.randomUUID() };
    try {
      const saved = await navigator.locks.request(KEY, async () => {
        const next = validateContainers([...(await read()), item]);
        saving = next;
        await api.storage.local.set({ [KEY]: next });
        return next;
      });
      if (started !== revision || !dialog.open) return;
      items = [DEFAULT, ...saved];
      name.value = status.textContent = '';
      find('details').open = false;
      populate(item.id);
      destination.focus();
    } catch (error) {
      if (started === revision) status.textContent = error.message;
    } finally {
      saving = undefined;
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
        const kind = action.dataset.action;
        const include = kind !== 'blank' && consent.checked;
        await call('openTabContainer', destination.value, include ? kind + 'WithDetails' : kind,
          snapshot.tabId, snapshot.documentId, kind === 'blank' ? '' : snapshot.url);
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
    const expected = dialog.open && saving ? saving : items.slice(1);
    if (labelsCurrent && Array.isArray(next) && next.length === expected.length &&
        next.every((item, i) => item?.id === expected[i].id &&
          item.name === expected[i].name && item.color === expected[i].color)) return;
    labelsCurrent = false;
    changed();
  });
  // Off by default. Turning it off hides the button; container tabs keep their logins.
  const setEnabled = value => {
    if (value === enabled) return;
    enabled = value;
    changed();
  };
  let live = false;
  watchExperiments(api, next => { live = true; setEnabled(next.tabContainers); });
  void readExperiments(api).then(initial => { if (!live) setEnabled(initial.tabContainers); });
}
