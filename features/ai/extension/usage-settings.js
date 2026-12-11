import { USAGE_ENABLED } from './usage.js';
import { el, mountStoredToggle } from './settings-controls.js';

// The section is built before the first await, so callers can regroup it right away.
export async function mountUsageSettings({ api, container }) {
  const status = el('p', 'field-note', { role: 'status', id: 'usage-status' });
  const row = (label, control) => {
    const line = el('div', 'setting-row');
    line.append(label, control);
    return line;
  };

  const browserLabel = el('div', 'setting-label');
  browserLabel.append(el('span', '', { text: 'Browsing privacy' }), el('small', '', { text: 'Cookies, site permissions and browsing data.' }));
  const browser = el('button', 'button', { type: 'button', text: 'Privacy and security' });
  browser.disabled = typeof api.tabs?.create !== 'function';
  browser.addEventListener('click', async () => {
    try { await api.tabs.create({ url: 'chrome://settings/privacy' }); }
    catch { status.textContent = 'Could not open privacy settings. Try again.'; }
  });

  const usageLabel = el('label', 'setting-label', { for: 'usage-enabled', text: 'Share basic usage statistics' });
  usageLabel.append(el('small', '', { text: 'Active-use counts only. No browsing history, URLs, page contents, passwords or AI chats. On by default.' }));
  const control = el('input', 'toggle', { id: 'usage-enabled', type: 'checkbox', disabled: '' });

  const group = el('div', 'setting-group');
  group.append(row(browserLabel, browser), row(usageLabel, control));
  const policy = el('p', 'section-note', { text: 'GitHub separately counts installer downloads. ' });
  policy.append(el('a', '', { href: 'https://breezer-browser.vercel.app/privacy-policy', target: '_blank', rel: 'noreferrer', text: 'Read the privacy policy' }));
  const details = el('details', 'setting-details');
  details.append(el('summary', '', { text: 'About usage statistics' }),
    el('p', '', { text: 'A random identifier changes each month. Time counts only while a regular Breezer window is focused and your computer is active. Turning this off stops future reporting and clears the local counter. Reports already received expire within 63 days.' }),
    policy);
  const section = el('section', 'settings-section', { 'aria-labelledby': 'usage-heading' });
  section.append(el('h2', 'sr-only', { id: 'usage-heading', text: 'Privacy' }), group, details, status);
  container.append(section);

  await mountStoredToggle(control, {
    api, key: USAGE_ENABLED,
    report: (message) => { status.textContent = message; },
    loadError: 'Could not read your privacy setting. Reopen Settings to try again.',
    saveError: 'Could not save your choice. Please try again.',
    savedText: (enabled) => (enabled ? 'Basic usage reporting is on.' : 'Usage reporting is off. No further reports will be sent.'),
  });
}
