import { patterns, allowedPrefix, automaticDark } from './reading-tools.js';

const allow = document.querySelector('#allow');
const status = document.querySelector('[role=status]');
document.querySelector('#back').onclick = () => window.close();

async function prepare() {
  const scope = decodeURIComponent(location.hash.slice(1));
  const dark = scope === 'dark';
  if (!dark) {
    const url = new URL(scope);
    if (!/^https?:$/.test(url.protocol) || scope !== url.origin || url.port || scope.includes('*')) return;
  }
  const key = dark ? 'breezer-reading-dark' : 'breezer-reading-hidden:' + scope;
  if (!(await chrome.storage.local.get(key))[key]) return;
  const origins = dark ? patterns : [scope + '/*'];
  document.querySelector('h1').textContent = dark ? 'Darken light pages automatically?' : 'Keep elements hidden on ' + scope + '?';
  document.querySelector('#detail').textContent = dark
    ? 'Breezer needs access to all HTTP and HTTPS sites to check each page’s background and darken light pages as they load.'
    : 'Breezer needs access to this site to hide your selections each time you visit.';
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[key] && !changes[key].newValue) window.close();
  });
  allow.hidden = false;
  allow.onclick = async () => {
    allow.disabled = true;
    try {
      if (await chrome.permissions.request({ origins })) {
        if ((await chrome.storage.local.get(key))[key]) {
          await chrome.storage.local.set({ [dark ? automaticDark : allowedPrefix + scope]: true });
        }
        return window.close();
      }
      status.textContent = 'Access declined. You can still use reading tools on the current page.';
    } catch {
      status.textContent = 'Access unavailable. Check site access in extension settings or try again.';
    }
    allow.disabled = false;
  };
  return true;
}

prepare().catch(() => false).then(valid => {
  if (!valid) status.textContent = 'Return to the page and reopen reading tools to change this setting.';
});
