import { PLATFORM } from './platform.js';

// Passwords stay in the native manager. This component only opens browser pages.
export const PASSWORD_ROUTES = Object.freeze({
  manager: 'chrome://password-manager/passwords',
  settings: 'chrome://password-manager/settings',
  import: 'chrome://password-manager/settings?import=true',
  browserImport: 'chrome://settings/importData',
  passkeys: 'chrome://settings/passkeys',
});

export const CHROME_EXPORT_HELP = 'https://support.google.com/chrome/answer/13068232?hl=en';
const EDGE_EXPORT_HELP = 'https://support.microsoft.com/en-us/edge/export-passwords-in-microsoft-edge';

export function createPasswordActions({ api = globalThis.chrome } = {}) {
  return Object.freeze({
    async open(destination) {
      if (!Object.hasOwn(PASSWORD_ROUTES, destination)) throw new Error('Unknown password page.');
      if (!api?.tabs?.create) throw new Error('Open this page in Breezer to continue.');
      // Never interpret opening a tab as proof that import completed.
      await api.tabs.create({ url: PASSWORD_ROUTES[destination], active: true });
    },
  });
}

// Mount into an empty settings section. Existing settings classes supply styles.
// onOpened receives only a destination key, never credentials or an import result.
export function mountPasswords({ container, api = globalThis.chrome, onOpened = () => {} }) {
  const doc = container.ownerDocument;
  const actions = createPasswordActions({ api });
  const events = new AbortController();
  let disposed = false;
  let pending = false;
  // This module stays self-contained, so it keeps its own element helper.
  const node = (tag, text, className, attrs = {}) => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    return element;
  };

  const section = node('section', '', 'settings-section', { 'aria-label': 'Passwords' });
  section.dataset.passwords = '';
  section.append(
    node('h2', 'Passwords', 'sr-only'),
    node('p', 'Breezer encrypts saved passwords on this device.', 'section-note'),
  );

  const status = node('p', '', 'section-note', { role: 'status', 'aria-live': 'polite' });
  const error = node('p', '', 'field-error', { role: 'alert' });
  error.hidden = true;
  const controls = [];
  function button(label, destination) {
    const control = node('button', label, 'button', { type: 'button' });
    control.dataset.passwordAction = destination;
    controls.push(control);
    control.addEventListener('click', async () => {
      if (pending || disposed) return;
      pending = true;
      for (const item of controls) item.disabled = true;
      error.hidden = true;
      status.textContent = '';
      try {
        await actions.open(destination);
      } catch {
        if (!disposed) {
          error.textContent = 'Could not open the native password page. Try again, or enter the address below in Breezer.';
          error.append(node('br'), node('code', PASSWORD_ROUTES[destination]));
          error.hidden = false;
        }
        return;
      } finally {
        pending = false;
        if (!disposed) for (const item of controls) item.disabled = false;
      }
      if (disposed) return;
      status.textContent = destination === 'import'
        ? 'Import opened in a new tab. Follow its prompts and check the import result there.'
        : destination === 'passkeys'
          ? 'Local passkey management opened in a new tab. Check availability there.'
          : 'Password manager opened in a new tab.';
      onOpened(destination);
    }, { signal: events.signal });
    return control;
  }

  const group = node('div', '', 'setting-group');
  const row = (title, description, control) => {
    const line = node('div', '', 'setting-row');
    const label = node('div', '', 'setting-label');
    label.append(node('span', title), node('small', description));
    line.append(label, control); group.append(line);
  };
  row('Saved passwords', 'View, edit and delete. Your device may ask you to authenticate.', button('Open password manager', 'manager'));
  row('Password preferences', 'Autofill, saving and password import.', button('Password settings', 'settings'));
  // The Windows build omits chrome://settings/passkeys.
  if (PLATFORM !== 'windows') row('Passkeys', 'Check passkey support on this device.', button('Check passkey availability', 'passkeys'));
  section.append(group);
  const passkeyDetails = node('details', '', 'setting-details');
  passkeyDetails.append(node('summary', 'About passkeys'));
  if (PLATFORM === 'mac') {
    passkeyDetails.append(
      node('p', 'A website may offer a security key or another device in its sign-in dialog. Phone sign-in needs Bluetooth and device approval. Touch ID and Apple Passwords require signing entitlements that this build does not have.'),
      node('p', 'The local passkey page lists only Breezer’s Mac profile authenticator. Apple Passwords, phone and security-key passkeys are managed with their provider. Local passkeys stay tied to the Mac and profile. Breezer AI cannot read or enter passkeys.'),
    );
  }
  passkeyDetails.append(node('p', 'Passkeys are not included in CSV import or Breezer sync.'));
  section.append(passkeyDetails);

  const guide = node('details', '', 'setting-details');
  guide.dataset.passwordImportGuide = '';
  guide.append(node('summary', 'Import passwords'), node('p', 'This makes a one-time copy of your passwords and does not sync later changes.'));
  if (PLATFORM === 'windows') {
    guide.append(node('p', 'For direct Firefox import, open Import browser data in Browser tools. Choose Firefox and check Saved passwords if the option appears.'));
  }
  const steps = node('ol');
  for (const [title, description] of [
    ['Export a CSV', 'In Chrome, Edge or your password manager, choose Export passwords and authenticate if asked.'],
    ['Import into Breezer', 'Choose Import password CSV below and select the exported file.'],
    ['Check the import', "Review conflicts or errors, then check the saved entries in Breezer's password manager."],
    ['Delete the export', 'After import succeeds, delete the CSV and remove it from the Trash or Recycle Bin. It contains readable passwords.'],
  ]) {
    const item = node('li');
    item.append(node('strong', title), node('span', ` ${description}`));
    steps.append(item);
  }
  guide.append(steps);
  const importActions = node('div', '', 'setting-actions');
  importActions.append(button('Import password CSV', 'import'));
  for (const [name, href] of [['Chrome export instructions', CHROME_EXPORT_HELP], ['Edge export instructions', EDGE_EXPORT_HELP]]) {
    importActions.append(node('a', name, '', { href, target: '_blank', rel: 'noopener noreferrer' }));
  }
  guide.append(importActions, node('p', 'Keep the CSV private. Do not send it to Breezer AI, attach it to feedback, or keep it in a shared folder.'));
  section.append(guide, status, error);

  if (!api?.tabs?.create) {
    for (const item of controls) item.disabled = true;
    error.textContent = 'Open this page in Breezer to use its native password manager.';
    error.hidden = false;
  }
  container.replaceChildren(section);
  return Object.freeze({
    showImport() {
      guide.open = true;
      guide.querySelector('summary').focus();
    },
    dispose() {
      disposed = true;
      events.abort();
      section.remove();
    },
  });
}
