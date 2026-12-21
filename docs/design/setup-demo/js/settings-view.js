import { LOOKS, LOOK_ORDER } from './data.js';
import { store, startAiInstall, cancelAiInstall, uninstallAi, restartBreezer, runSetupAgain } from './store.js';

// Categories and line icons follow the preferences window in the extension.
const categories = {
  general: ['General', 'M2 5h7m3 0h2M2 11h2m3 0h7M12 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0M7 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0'],
  appearance: ['Appearance', 'M8 2.5a5.5 5.5 0 1 0 0 11c.9 0 1.3-.6 1.1-1.3-.3-.9.3-1.7 1.2-1.7h1.4a1.8 1.8 0 0 0 1.8-1.8A6 6 0 0 0 8 2.5ZM5 7h.4M7 5.3h.4M10 6h.4'],
  layout: ['Layout', 'M4 3h8q2 0 2 2v6q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM6 3v10'],
  assistant: ['Assistant', 'M7 2.5 8.2 6 11.5 7.2 8.2 8.4 7 12 5.8 8.4 2.5 7.2 5.8 6 7 2.5ZM12 10.5l.6 1.4 1.4.6-1.4.6L12 14.5l-.6-1.4-1.4-.6 1.4-.6.6-1.4Z', 'Breezer AI'],
  newtab: ['New tab', 'M4 3h8q2 0 2 2v6q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM8 5.5v5M5.5 8h5', 'Browser'],
  experiments: ['Experiments', 'M6.5 2.5h3M7 2.5v4L3.6 12a1 1 0 0 0 .9 1.5h7a1 1 0 0 0 .9-1.5L9 6.5v-4M5 10h6'],
};

function navigation() {
  return Object.entries(categories).map(([id, [name, path, group]]) => `
    <li>${group ? `<h2>${group}</h2>` : ''}
      <button data-section="${id}">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>${name}
      </button>
    </li>`).join('');
}

function row(title, detail, control, tag = '') {
  return `<div class="setting-row">
    <div class="setting-label"><strong>${title}</strong><small>${detail}</small>
      ${tag ? `<span class="demo-tag">${tag}</span>` : ''}
    </div>${control}
  </div>`;
}

function segmented(key, label, detail, options) {
  return row(label, detail, `<div class="seg" role="radiogroup" aria-label="${label}" data-key="${key}">
    ${Object.entries(options).map(([value, name]) =>
      `<button role="radio" value="${value}">${name}</button>`).join('')}
  </div>`);
}

function toggle(title, detail, key, group = 'experiments') {
  return row(title, detail, `<button class="switch" role="switch" aria-label="${title}" aria-description="${detail}" aria-checked="false"
    ${key ? `data-toggle="${key}" data-group="${group}"` : 'disabled'}></button>`, key ? '' : 'Not in demo');
}

function lookCard(id) {
  const { art, name, description, light, dark, seed } = LOOKS[id];
  const scene = art ? `url(${art})` : `linear-gradient(160deg, ${light.air}, ${seed} 65%, ${dark.air})`;
  return `<button role="radio" value="${id}" aria-label="${name}">
    <span class="sv-scene" style="background-image:${scene}"><i></i></span>
    <strong>${name}</strong><small>${description}</small>
  </button>`;
}

const pages = {
  general: () => `
    <h2>Tabs</h2>
    <div class="setting-group">
      ${toggle('Floating bar for New Tab', 'Search or type an address over the current page. A tab opens only when you choose a destination. Press Esc to cancel.', 'floatingBar', 'prefs')}
    </div>
    <h2>Setup and restart</h2>
    <div class="setting-group">
      ${row('Setup guide', 'Review your choices from the beginning.', '<button class="btn" data-action="setup">Run setup again</button>')}
      ${row('Restart', 'Your tabs and choices come back after the restart.', '<button class="btn" data-action="restart">Restart Breezer</button>', 'Simulated restart')}
    </div>
    <div class="setting-group">
      ${row('Start fresh', 'Clear the choices and tabs saved by this demo.', '<button class="btn danger" data-action="reset">Reset demo</button>')}
    </div>`,
  appearance: () => `
    <div class="setting-group">
      ${segmented('mode', 'Color mode', 'System follows your device.', { system: 'System', light: 'Light', dark: 'Dark' })}
    </div>
    <h2>Theme</h2>
    <div class="sv-looks" role="radiogroup" aria-label="Theme" data-key="look">${LOOK_ORDER.map(lookCard).join('')}</div>`,
  layout: () => `
    <div class="setting-group">
      ${segmented('tabs', 'Tabs', 'Choose where your tabs appear.', { sidebar: 'Sidebar', top: 'Across the top' })}
      ${segmented('side', 'Sidebar side', 'Place the sidebar on either edge of the window.', { left: 'Left', right: 'Right' })}
      ${segmented('address', 'Address bar', 'In the sidebar moves address search into the sidebar. Hover at the top edge to show the toolbar.', { top: 'At the top', sidebar: 'In the sidebar' })}
    </div>`,
  assistant: () => `
    <div class="setting-group">
      <div class="sv-assistant">
        <strong aria-live="polite" data-stage></strong>
        <div data-status="none">
          <p>Ask questions from New Tab or the sidebar. Connect your own Codex or Claude account when you’re ready.</p>
          <p>A small pack from this copy of Breezer. No models or apps are downloaded.</p>
          <div class="sv-install-actions">
            <button class="btn primary" data-action="install">Install Breezer AI</button>
            <span class="demo-tag">Simulated install</span>
          </div>
        </div>
        <div data-status="installing">
          <div class="progress-bar" role="progressbar" aria-label="Installation progress"><i></i></div>
          <span data-percent></span>
          <div class="sv-install-actions">
            <button class="btn" data-action="cancel">Cancel installation</button>
            <span class="demo-tag">Simulated install</span>
          </div>
        </div>
      </div>
      <div data-status="installed">
        <label class="setting-row"><strong>What should Breezer AI call you?</strong>
          <input type="text" maxlength="80" autocomplete="off" placeholder="Optional">
        </label>
        ${row('Remove assistant', 'You can install it again here.', '<button class="btn danger" data-action="remove">Remove Breezer AI</button>')}
      </div>
    </div>`,
  newtab: () => `
    <div class="setting-group">
      ${toggle('Clock', 'Show the time on New Tab.', 'clock')}
    </div>`,
  experiments: () => `
    <p>Try features that are still changing. They may change or go away.</p>
    <div class="setting-group">
      ${toggle('Organato tasks on New Tab', 'Show upcoming Organato deadlines under the search box. Needs an Organato account.', 'organato')}
      ${toggle('Address search in the sidebar', 'Type a search or web address above your tabs.')}
      ${toggle('Space dock', 'Keep a row of spaces at the bottom of the sidebar.')}
    </div>`,
};

function updateAssistant(panel, ai, prev) {
  if (ai.status !== prev?.status) {
    const moveFocus = panel.contains(document.activeElement);
    for (const group of panel.querySelectorAll('[data-status]')) group.hidden = group.dataset.status !== ai.status;
    if (moveFocus) panel.querySelector('[data-status]:not([hidden]) :is(button, input)').focus();
  }
  if (ai.stage !== prev?.stage || ai.status !== prev?.status) {
    const idle = prev?.status === 'installing' ? 'Installation cancelled.' : 'Breezer AI is not installed.';
    panel.querySelector('[data-stage]').textContent = ai.status === 'none' ? idle
      : ai.status === 'installed' ? 'Breezer AI is installed.' : ai.stage;
  }
  if (ai.status === 'installing' && (ai.status !== prev?.status || ai.progress !== prev?.progress)) {
    const bar = panel.querySelector('.progress-bar');
    const percent = Math.floor(ai.progress * 100);
    bar.style.setProperty('--p', ai.progress);
    bar.setAttribute('aria-valuenow', percent);
    panel.querySelector('[data-percent]').textContent = percent + '%';
  }
  const input = panel.querySelector('input');
  if (input.value !== ai.name) input.value = ai.name;
}

function moveSelection(event, items) {
  const current = items.indexOf(event.target);
  const keys = { ArrowUp: current - 1, ArrowLeft: current - 1, ArrowDown: current + 1,
    ArrowRight: current + 1, Home: 0, End: items.length - 1 };
  if (current < 0 || !Object.hasOwn(keys, event.key)) return;
  event.preventDefault();
  const next = items[(keys[event.key] + items.length) % items.length];
  next.focus();
  next.click();
}

export function mountSettings(container, { section = 'general', onSectionChange } = {}) {
  const view = document.createElement('div');
  view.className = 'sv';
  view.innerHTML = `
    <nav aria-label="Settings"><ul>${navigation()}</ul></nav>
    <section>
      <header><div>Settings<h1></h1></div></header>
      <div class="sv-scroll"><div class="sv-panel"></div></div>
    </section>`;
  container.replaceChildren(view);
  const nav = [...view.querySelectorAll('[data-section]')];
  const panel = view.querySelector('.sv-panel');
  let active;

  function update(state, prev = {}) {
    if (active === 'assistant' && state.ai !== prev.ai) updateAssistant(panel, state.ai, prev.ai);
    if (active === 'layout' && state.tabs !== prev.tabs) {
      for (const key of ['side', 'address']) panel.querySelector(`[data-key="${key}"]`).closest('.setting-row').hidden = state.tabs !== 'sidebar';
    }
    for (const group of panel.querySelectorAll('[data-key]')) {
      const key = group.dataset.key;
      if (state[key] === prev[key]) continue;
      for (const radio of group.children) {
        const selected = radio.value === state[key];
        radio.setAttribute('aria-checked', selected);
        radio.tabIndex = selected ? 0 : -1;
      }
    }
    for (const button of panel.querySelectorAll('[data-toggle]')) {
      const { group, toggle } = button.dataset;
      if (state[group][toggle] !== prev[group]?.[toggle]) {
        button.setAttribute('aria-checked', state[group][toggle]);
      }
    }
  }

  function setSection(id) {
    if (!Object.hasOwn(pages, id)) id = 'general';
    if (active === id) return;
    active = id;
    for (const button of nav) {
      button.tabIndex = button.dataset.section === id ? 0 : -1;
      if (button.dataset.section === id) {
        button.setAttribute('aria-current', 'page');
        if (panel.contains(document.activeElement)) button.focus();
      } else button.removeAttribute('aria-current');
    }
    view.querySelector('h1').textContent = categories[id][0];
    panel.innerHTML = pages[id]();
    panel.parentElement.scrollTop = 0;
    update(store.get());
    const reset = panel.querySelector('[data-action="reset"]');
    if (reset) {
      let armed = false;
      reset.onclick = () => {
        if (armed) {
          if (store.get().ai.status === 'installing') cancelAiInstall();
          store.reset();
          return;
        }
        armed = true;
        reset.textContent = 'Click again to reset';
      };
      reset.onblur = () => {
        armed = false;
        reset.textContent = 'Reset demo';
      };
    }
  }

  const actions = { setup: runSetupAgain, restart: restartBreezer, install: startAiInstall,
    cancel: cancelAiInstall, remove: uninstallAi };
  view.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { section, action, toggle, group } = button.dataset;
    if (section && active !== section) {
      setSection(section);
      onSectionChange?.(section);
    } else if (button.role === 'radio') {
      store.set({ [button.parentElement.dataset.key]: button.value });
    } else if (toggle) {
      store.set(s => ({ [group]: { ...s[group], [toggle]: !s[group][toggle] } }));
    } else if (action) actions[action]?.();
  });
  view.addEventListener('keydown', event => {
    if (event.target.dataset.section) moveSelection(event, nav);
    if (event.target.role === 'radio') moveSelection(event, [...event.target.parentElement.children]);
  });
  panel.addEventListener('input', event => {
    const name = event.target.value;
    store.set(s => ({ ai: { ...s.ai, name } }));
  });

  setSection(section);
  const unsubscribe = store.subscribe(update);
  return { setSection, destroy() { unsubscribe(); view.remove(); } };
}
