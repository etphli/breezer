import { PROVIDERS } from './translation-provider.js';
import { startPanelTheme } from './panel-theme.js';

const api = chrome;
const $ = id => document.getElementById(id);
void startPanelTheme({ api });
const port = api.runtime.connect({ name: 'breezer-translation-ui' });
// MV3 ports alone do not retain a worker. Keep restore/new-text controls alive
// only for the lifetime of this visible translation window, with no network I/O.
const heartbeat = setInterval(() => { try { port.postMessage({ type: 'ping' }); } catch {} }, 20000);
addEventListener('pagehide', () => { clearInterval(heartbeat); clearInterval(retryTicker); port.disconnect(); }, { once: true });
let prefs, ready = false, running = false, connected = true, languages = [], translatedTotal = 0, retryAt = 0, retryTicker, recovery = false;
let localToken, loadingProvider = false, providerLanguages = [];
const siteChoice = document.createElement('button');
siteChoice.type = 'button';
siteChoice.className = 'settings-link';
siteChoice.textContent = 'Never translate this site';
let excluded = false;
siteChoice.addEventListener('click', () => {
  siteChoice.disabled = true;
  port.postMessage({ type: excluded ? 'allow-site' : 'exclude-site' });
});
const onDevice = document.createElement('input');
onDevice.type = 'checkbox';
onDevice.id = 'on-device';
const localChoice = document.createElement('label');
localChoice.className = 'check';
localChoice.append(onDevice, 'Use installed browser models on this device');
const consentText = $('consent').nextElementSibling.firstChild;
const sharingLabel = consentText.data;
const status = (message, state = '') => {
  $('status').textContent = message;
  $('status').dataset.state = state;
  $('translate').dataset.recovery = String(state === 'error');
};
function controls() {
  siteChoice.disabled = !connected;
  if (excluded) return;
  const remaining = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
  $('translate').disabled = !connected || !ready || running || remaining > 0 || !$('consent').checked || !$('target').value || $('source').value === $('target').value;
  $('translate').textContent = remaining ? `Retry in ${remaining}s` : recovery ? 'Retry translation' : 'Translate page';
  $('translate').dataset.waiting = String(remaining > 0);
  $('translate').hidden = running;
  $('cancel').disabled = !running;
  $('cancel').hidden = !running;
  $('restore').disabled = !connected || translatedTotal === 0;
  $('restore').hidden = translatedTotal === 0;
  onDevice.disabled = !connected || running || loadingProvider;
  $('languages').hidden = onDevice.checked;
  $('languages').disabled = loadingProvider || !connected || !prefs || running || remaining > 0;
  $('source').disabled = $('target').disabled = !ready || running;
  $('dynamic').disabled = $('consent').disabled = running;
  $('languages').textContent = ready ? 'Reload languages' : 'Connect and load languages';
  $('languages').classList.toggle('reload', ready);
  $('setup-help').hidden = ready;
}
function readinessStatus() {
  if (!connected || !ready || running || Date.now() < retryAt) return;
  const target = $('target').value;
  status(!target || $('source').value === target ? 'Choose different source and target languages.'
    : $('consent').checked ? 'Ready to translate.' : onDevice.checked ? 'Confirm on-device translation.' : 'Confirm sharing to translate this page.', 'ready');
  recovery = false;
}
const option = (value, text) => { const node = document.createElement('option'); node.value = value; node.textContent = text; return node; };
function targets() {
  const previous = $('target').value || prefs.target;
  const source = $('source').value;
  const supported = source === 'auto' ? languages.map(l => l.code) : (languages.find(l => l.code === source)?.targets || []);
  $('target').replaceChildren(...languages.filter(l => supported.includes(l.code) && l.code !== source).map(l => option(l.code, l.name)));
  if ([...$('target').options].some(o => o.value === previous)) $('target').value = previous;
}
function showLanguages(list) {
  languages = list;
  $('source').replaceChildren(option('auto', 'Auto-detect'), ...languages.map(l => option(l.code, l.name)));
  $('source').value = languages.some(l => l.code === prefs.source) ? prefs.source : 'auto';
  targets();
  if ([...$('target').options].some(o => o.value === prefs.target)) $('target').value = prefs.target;
  ready = languages.length > 0;
  if (ready) readinessStatus();
  else status('Connect to load provider languages.');
}
onDevice.addEventListener('change', () => {
  const local = onDevice.checked;
  $('consent').checked = false;
  consentText.data = local ? 'Translate visible page text on this device' : sharingLabel;
  document.querySelector('.sharing-details').hidden = local;
  if (local) {
    $('provider').textContent = 'Only installed language pairs work. Page text stays on this device.';
    $('provider').removeAttribute('title');
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    const codes = 'ar bg bn cs da de el en es et fi fr hi hr hu id it he ja kn ko lt lv mr nl no pl pt ro ru sk sl sv ta te th tr uk vi zh zh-Hant'.split(' ');
    showLanguages(codes.map(code => ({ code, name: names.of(code), targets: codes })).sort((a, b) => a.name.localeCompare(b.name)));
  } else {
    showProvider();
    showLanguages(providerLanguages);
  }
  controls();
});
function showProvider() {
  $('provider').textContent = prefs.provider === 'local' ? 'Local LibreTranslate receives page text on this device.' : 'LibreTranslate.com receives text outside this device.';
  $('provider').title = prefs.provider === 'local' ? 'Local server: http://localhost:5000' : 'https://libretranslate.com';
}
port.onMessage.addListener(message => {
  if (message.type === 'init') {
    prefs = message.prefs;
    try { $('page').textContent = new URL(message.origin).host; } catch { $('page').textContent = message.origin; }
    $('page').title = message.origin;
    $('settings').after(' · ', siteChoice);
    showProvider();
    $('dynamic').checked = prefs.dynamic;
  }
  if (message.type === 'allowed') { location.reload(); return; }
  if (message.type === 'excluded') {
    excluded = true;
    clearInterval(retryTicker);
    $('consent').checked = false;
    for (const element of document.querySelectorAll('#setup-help, .translation-form, .actions')) element.hidden = true;
    siteChoice.textContent = 'Allow translation on this site';
    status('Page translation is off for this site.', 'excluded');
    controls();
    return;
  }
  if (excluded && message.state !== 'error') return;
  if (message.type === 'languages') {
    loadingProvider = false;
    providerLanguages = message.languages;
    if (!onDevice.checked) showLanguages(providerLanguages);
  }
  if (message.type === 'status') {
    if (message.state === 'error') loadingProvider = false;
    if (message.localToken) {
      localToken = message.localToken;
      $('languages').before(localChoice);
      $('setup-help').textContent = 'Use installed browser models or connect to LibreTranslate. Nothing is shared until you choose Translate page.';
    }
    if (Number.isInteger(message.total)) translatedTotal = message.total;
    running = message.state === 'loading' || (message.state === 'done' && prefs?.dynamic);
    if (message.state === 'navigation' || message.unavailable) { connected = false; ready = false; }
    recovery = message.state === 'error' || message.state === 'cancelled';
    if (Number.isFinite(message.retryAt) && message.retryAt > Date.now()) {
      retryAt = Math.max(retryAt, message.retryAt);
      clearInterval(retryTicker);
      retryTicker = setInterval(() => {
        if (Date.now() >= retryAt) {
          clearInterval(retryTicker);
          status('Rate limit reached. You can retry now.', 'error');
        }
        controls();
      }, 1000);
    }
    const watching = message.state === 'done' && prefs?.dynamic ? ' Watching for new text while this window is open.' : '';
    status(`${message.message}${watching}${message.skipped ? ` ${message.skipped} text sections exceed the safety limit and were left unchanged.` : ''}`, message.state);
  }
  controls();
});
port.onDisconnect.addListener(() => { clearInterval(heartbeat); clearInterval(retryTicker); connected = false; running = false; status('Translation window disconnected. Reopen Translate page to retry.', 'error'); controls(); });
$('languages').addEventListener('click', async () => {
  try {
    loadingProvider = true; controls();
    const granted = await api.permissions.request({ origins: [PROVIDERS[prefs.provider].origin] });
    if (!granted) throw new Error('Provider connection was not allowed. Try again when ready.');
    status('Loading provider languages…'); port.postMessage({ type: 'languages' });
  } catch (error) { loadingProvider = false; controls(); status(error.message, 'error'); }
});
$('translate').addEventListener('click', () => {
  prefs.dynamic = $('dynamic').checked;
  running = true; controls(); status('Preparing translation…');
  if (onDevice.checked) {
    const tab = Number(new URL(location.href).searchParams.get('tab'));
    const message = { type: 'translate-installed', token: localToken, source: $('source').value,
      target: $('target').value, dynamic: prefs.dynamic, consent: $('consent').checked };
    void api.tabs.sendMessage(tab, message, { frameId: 0 }).catch(() => false).then(started => {
      if (started) return;
      running = false;
      status('On-device translation unavailable. Reopen Translate page to retry.', 'error');
      controls();
    });
    return;
  }
  port.postMessage({ type: 'start', source: $('source').value, target: $('target').value, dynamic: $('dynamic').checked, consent: $('consent').checked });
});
for (const [id, type] of [['cancel', 'cancel'], ['restore', 'restore']]) $(id).addEventListener('click', () => port.postMessage({ type }));
$('source').addEventListener('change', () => { targets(); readinessStatus(); controls(); });
for (const id of ['target', 'consent']) $(id).addEventListener('change', () => { readinessStatus(); controls(); });
$('settings').addEventListener('click', () => api.tabs.create({ url: api.runtime.getURL('workspace.html#/settings/languages') }));
controls();
