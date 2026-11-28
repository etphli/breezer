// Runs only in browser-owned chrome://breezer-sync. Recovery keys never enter
// the component extension, provider requests, its storage or AI messages.
const $ = id => document.getElementById(id);
let serial = 0, busy = false, installing = false, runs = 0;
const pending = new Map();
const sections = ['choose', 'vaults', 'recovery', 'connected', 'invalid'];
function show(section) { for (const id of sections) $(id).hidden = id !== section; $('cancel').hidden = !['vaults', 'recovery'].includes(section); }
function controls() {
  for (const node of document.querySelectorAll('button,select,input,textarea')) node.disabled = busy;
  $('confirm-key').disabled = busy || !$('saved-key').checked;
  // Once the connection is being saved it can no longer be cancelled.
  $('cancel').disabled = installing;
}
function clearKeys() { $('join-key').value = ''; $('recovery-key').value = ''; $('saved-key').checked = false; }
globalThis.breezerSyncReply = (id, result) => {
  const request = pending.get(id); if (!request) return;
  if (result.progress) { $('status').textContent = result.progress; return; }
  pending.delete(id);
  result.error ? request.reject(new Error(result.error)) : request.resolve(result);
};
const send = (action, values = {}) => new Promise((resolve, reject) => {
  const id = String(++serial); pending.set(id, { resolve, reject });
  if (typeof globalThis.chrome?.send !== 'function') { pending.delete(id); reject(new Error('Native Breezer sync is unavailable in this page.')); return; }
  chrome.send('breezerSync', [id, action, values]);
});
async function run(action, values = {}) {
  if (busy && action !== 'cancel') return;
  if (installing && action === 'cancel') return;
  busy = true; runs += 1;
  if (action === 'confirm') installing = true;
  if (action === 'provider') $('cancel').hidden = false;
  controls(); if (action !== 'status') $('error').hidden = true;
  let focusTarget;
  try {
    const response = await send(action, values);
    if (response.status) renderStatus(response.status);
    if (response.vaults) {
      $('vault').replaceChildren(...response.vaults.map(vault => new Option(vault.displayName, vault.vaultUuid)));
      $('join').hidden = !response.vaults.length;
      $('status').textContent = 'Provider ready. Choose or create a vault.';
      show('vaults'); focusTarget = response.vaults.length ? $('vault') : $('vault-name');
    }
    if (response.recoveryKey) { clearKeys(); $('recovery-key').value = response.recoveryKey; $('status').textContent = 'Vault prepared. Save the recovery key to connect.'; show('recovery'); focusTarget = $('recovery-key'); }
    if (action === 'cancel' || response.status?.configured) clearKeys();
  } catch (error) { $('error').textContent = error.message; $('error').hidden = false; }
  finally {
    if (action === 'confirm') installing = false;
    busy = false; controls(); focusTarget?.focus();
  }
}
// Background refresh: reads status without disabling controls, and drops the
// reply if the person started something meanwhile.
async function refresh() {
  if (busy || ($('connected').hidden && $('choose').hidden)) return;
  const at = runs;
  try {
    const response = await send('status');
    if (!busy && runs === at && response.status) renderStatus(response.status, { keepError: true });
  } catch { /* the next explicit action reports it */ }
}
function renderStatus(status, { keepError = false } = {}) {
  const message = !status.configured ? 'Sync is off for this profile.'
    : status.hasError ? 'Sync needs attention. Your local data is preserved.'
      : !status.active ? 'Connected. Sync is currently inactive. Check the provider and browser policy.'
        : status.initialSyncComplete ? 'Connected. Initial download has completed.' : 'Connected. Waiting for initial sync.';
  if ($('status').textContent !== message) $('status').textContent = message;
  if (!status.errorMessage && !keepError) $('error').hidden = true;
  if (status.invalidConfiguration) { $('error').textContent = status.errorMessage; $('error').hidden = false; show('invalid'); return; }
  if (status.configured) {
    $('connected-provider').textContent = status.providerName || status.providerId;
    $('spaces-status').textContent = status.spacesEnabled ? status.spacesActive ? 'Active' : 'Selected, waiting or restricted' : 'Off';
    $('passwords-status').textContent = status.passwordsEnabled ? status.passwordsActive ? 'Active' : 'Selected, waiting or restricted' : 'Off';
    if (status.errorMessage) { $('error').textContent = status.errorMessage; $('error').hidden = false; }
    $('last-success').textContent = status.lastSuccess > 0 ? new Date(status.lastSuccess).toLocaleString() : 'Not yet confirmed';
    show('connected');
  } else {
    // Rebuild the list only when it changed, keeping the person's choice.
    const list = JSON.stringify(status.providers.map(provider => [provider.id, provider.name]));
    if ($('provider').dataset.providers !== list) {
      const chosen = $('provider').value;
      $('provider').replaceChildren(...status.providers.map(provider => new Option(provider.name, provider.id)));
      $('provider').dataset.providers = list;
      if (status.providers.some(provider => provider.id === chosen)) $('provider').value = chosen;
    }
    $('no-providers').hidden = Boolean(status.providers.length);
    $('select-provider').hidden = !status.providers.length;
    show('choose');
  }
}
const choices = () => ({ spaces: $('spaces').checked, passwords: $('passwords').checked });
$('select-provider').onclick = () => run('provider', { providerId: $('provider').value });
// The provider broker accepts vault names of up to 128 UTF-8 bytes.
const MAX_VAULT_NAME_BYTES = 128;
$('create').onclick = () => {
  const displayName = $('vault-name').value.trim();
  const bytes = new TextEncoder().encode(displayName).length;
  const problem = !displayName ? 'Enter a vault name.'
    : bytes > MAX_VAULT_NAME_BYTES ? `Vault names can be up to ${MAX_VAULT_NAME_BYTES} bytes, and this one is ${bytes}. Characters outside basic Latin take 2 to 4 bytes each.` : '';
  if (problem) { $('error').textContent = problem; $('error').hidden = false; $('vault-name').focus(); return; }
  void run('create', { displayName, ...choices() });
};
$('join').onclick = () => { const recoveryKey = $('join-key').value.trim(); $('join-key').value = ''; void run('join', { vaultId: $('vault').value, recoveryKey, ...choices() }); };
$('saved-key').onchange = controls;
$('confirm-key').onclick = () => run('confirm', { saved: $('saved-key').checked });
$('retry').onclick = () => run('retry');
$('disconnect').onclick = () => { if (confirm('Disconnect this profile? Saved spaces and local passwords stay on this device. The remote vault is kept.')) void run('disconnect'); };
$('reset-configuration').onclick = () => { if (confirm('Disconnect the saved sync configuration? Local saved data and the remote vault are kept.')) void run('disconnect'); };
$('cancel').onclick = () => { clearKeys(); void run('cancel'); };
// A provider installed while the picker is open appears without reloading.
const timer = setInterval(() => void refresh(), 5000);
addEventListener('focus', () => void refresh());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); });
addEventListener('pagehide', () => { clearKeys(); clearInterval(timer); });
void run('status');
