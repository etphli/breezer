import { actions, defaults, mouseSite, prefix } from './mouse-gestures.js';

const url = document.querySelector('#url');
const sites = document.querySelector('#sites');
const status = document.querySelector('[role=status]');
const controls = document.querySelector('#bindings');
const labels = {
  left: ['←', 'Drag left'], right: ['→', 'Drag right'], up: ['↑', 'Drag up'], down: ['↓', 'Drag down'],
  middle: ['', 'Middle click'], previous: ['', 'Back button'], next: ['', 'Forward button'],
};
function report(error) {
  status.textContent = error.message;
}

async function render(selected = sites.value) {
  const keys = (await chrome.storage.local.getKeys()).filter(key => key.startsWith(prefix)).sort();
  sites.replaceChildren(...keys.map(key => new Option(key.slice(prefix.length), key)));
  if (keys.includes(selected)) sites.value = selected;
  document.querySelector('section').hidden = !keys.length;
  if (!keys.length) {
    status.textContent = 'Gestures are off on all sites.';
    return;
  }
  const key = sites.value;
  const values = (await chrome.storage.local.get(key))[key];
  if (!values || sites.value !== key) return;
  controls.replaceChildren(...Object.entries(labels).map(([input, [arrow, name]]) => {
    const label = document.createElement('label');
    const symbol = document.createElement('span');
    symbol.setAttribute('aria-hidden', 'true');
    symbol.textContent = arrow;
    const select = document.createElement('select');
    select.name = input;
    for (const [value, title] of Object.entries(actions)) select.add(new Option(title, value));
    select.value = values[input];
    select.onchange = () => {
      const value = select.value;
      // A stale settings tab must never recreate a disabled site.
      navigator.locks.request(key, async () => {
        const current = (await chrome.storage.local.get(key))[key];
        if (!current) return render();
        await chrome.storage.local.set({ [key]: { ...current, [input]: value } });
        status.textContent = 'Bindings saved.';
      }).catch(report);
    };
    label.append(symbol, name, select);
    return label;
  }));
}

url.oninput = () => {
  document.querySelector('output').textContent = mouseSite(url.value) || 'Enter an exact HTTP or HTTPS address.';
};
document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  const site = mouseSite(url.value);
  if (!site) return url.oninput();
  try {
    const origins = [site + '/*'];
    if (!await chrome.permissions.request({ origins })) {
      status.textContent = 'Access declined. No changes made.';
      return;
    }
    const key = prefix + site;
    if (!(await chrome.storage.local.get(key))[key]) await chrome.storage.local.set({ [key]: defaults });
    await render(key);
    url.value = '';
    document.querySelector('output').textContent = '';
    status.textContent = 'Reload open pages on this site to start using gestures.';
  } catch (error) { report(error); }
};
sites.onchange = () => render().catch(report);
document.querySelector('#disable').onclick = async () => {
  try {
    const key = sites.value;
    await navigator.locks.request(key, () => chrome.storage.local.remove(key));
    status.textContent = 'Gestures disabled for this site.';
    await render();
  } catch (error) { report(error); }
};
render().catch(report);
