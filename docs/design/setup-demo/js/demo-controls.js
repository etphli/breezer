// Demo controls: a small panel that is plainly not part of Breezer. It offers
// quick ways to try each choice, a simulated restart and a reset.

import { store, startAiInstall, uninstallAi, restartBreezer, runSetupAgain, cancelAiInstall } from './store.js';
import { LOOKS, LOOK_ORDER, MODE_NAMES } from './data.js';
import { icon } from './icons.js';

export function mountDemoControls(parent, { finish, transition }) {
  const el = document.createElement('div');
  el.className = 'demo-controls';
  el.innerHTML = `
    <button type="button" class="demo-pill" aria-expanded="false" aria-controls="demo-panel">
      <span class="demo-pill-dot" aria-hidden="true"></span>Demo controls
    </button>
    <section id="demo-panel" class="demo-panel" aria-labelledby="demo-title" hidden>
      <header>
        <h2 id="demo-title">Demo controls</h2>
        <button type="button" class="demo-close" data-act="close" aria-label="Close demo controls">${icon('x', { size: 14 })}</button>
      </header>
      <p class="demo-lede">A local demo. Nothing here changes your browser, your profile or your apps.</p>

      <div class="demo-group" data-when="browser">
        <div class="demo-row"><span id="dc-tabs">Tabs</span>
          <div class="seg" role="radiogroup" aria-labelledby="dc-tabs" data-field="tabs">
            <button type="button" role="radio" data-value="sidebar">Sidebar</button><button type="button" role="radio" data-value="top">Top</button>
          </div></div>
        <div class="demo-row" data-only="sidebar"><span id="dc-side">Sidebar side</span>
          <div class="seg" role="radiogroup" aria-labelledby="dc-side" data-field="side">
            <button type="button" role="radio" data-value="left">Left</button><button type="button" role="radio" data-value="right">Right</button>
          </div></div>
        <div class="demo-row" data-only="sidebar"><span id="dc-address">Address bar</span>
          <div class="seg" role="radiogroup" aria-labelledby="dc-address" data-field="address">
            <button type="button" role="radio" data-value="top">Top</button><button type="button" role="radio" data-value="sidebar">Sidebar</button>
          </div></div>
        <div class="demo-row"><label for="dc-look">Look</label>
          <select id="dc-look" data-field="look">${LOOK_ORDER.map(id => `<option value="${id}">${LOOKS[id].name}</option>`).join('')}</select></div>
        <div class="demo-row"><span id="dc-mode">Appearance</span>
          <div class="seg" role="radiogroup" aria-labelledby="dc-mode" data-field="mode">
            ${Object.entries(MODE_NAMES).map(([id, name]) => `<button type="button" role="radio" data-value="${id}">${id === 'system' ? 'System' : name}</button>`).join('')}
          </div></div>
        <div class="demo-row"><span id="dc-float">Floating bar for New Tab<small>Then press New tab to try it</small></span>
          <button type="button" class="switch" role="switch" aria-labelledby="dc-float" data-act="float"></button></div>
        <div class="demo-row"><span>Breezer AI<small data-ai-text></small></span>
          <button type="button" class="btn" data-act="ai"></button></div>
      </div>

      <div class="demo-group">
        <div class="demo-row"><span id="dc-motion">Reduce motion<small>As if it were turned on in macOS</small></span>
          <button type="button" class="switch" role="switch" aria-labelledby="dc-motion" data-act="motion"></button></div>
      </div>

      <div class="demo-actions">
        <button type="button" class="btn" data-act="restart" data-when="browser">${icon('restart', { size: 14 })}Restart Breezer</button>
        <button type="button" class="btn" data-act="setup-again" data-when="browser">Run setup again</button>
        <button type="button" class="btn" data-act="skip" data-when="setup">Skip to Breezer</button>
        <button type="button" class="btn subtle danger" data-act="reset">Reset demo</button>
      </div>
    </section>`;
  parent.append(el);
  const pill = el.querySelector('.demo-pill');
  const panel = el.querySelector('.demo-panel');
  let resetArmed = false;

  function setOpen(open, { focus = true } = {}) {
    panel.hidden = !open;
    pill.setAttribute('aria-expanded', String(open));
    if (open && focus) panel.querySelector('button:not([hidden]):not(:disabled), select')?.focus();
    if (!open && focus) pill.focus();
    if (!open) disarm();
  }
  function disarm() {
    resetArmed = false;
    const reset = el.querySelector('[data-act="reset"]');
    reset.textContent = 'Reset demo';
  }

  pill.addEventListener('click', () => setOpen(panel.hidden));
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) { event.stopPropagation(); setOpen(false); }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !el.contains(event.target)) setOpen(false, { focus: false });
  });

  // The shell animates these: a look ripples out from the control, layout morphs.
  const setField = (field, value) => store.set({ [field]: value });

  for (const group of el.querySelectorAll('.seg[data-field]')) {
    group.addEventListener('click', (event) => {
      const radio = event.target.closest('[role="radio"]');
      if (radio && !radio.disabled) setField(group.dataset.field, radio.dataset.value);
    });
    group.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const radios = [...group.querySelectorAll('[role="radio"]')];
      const at = radios.indexOf(document.activeElement);
      if (at < 0) return;
      event.preventDefault();
      const to = radios[(at + (event.key === 'ArrowRight' ? 1 : -1) + radios.length) % radios.length];
      to.focus();
      setField(group.dataset.field, to.dataset.value);
    });
  }
  el.querySelector('#dc-look').addEventListener('change', (event) => setField('look', event.target.value));

  el.addEventListener('click', (event) => {
    const target = event.target.closest('[data-act]');
    if (!target) return;
    const act = target.dataset.act;
    const state = store.get();
    if (act === 'close') setOpen(false);
    else if (act === 'ai') {
      if (state.ai.status === 'installed') uninstallAi();
      else if (state.ai.status === 'installing') cancelAiInstall({ choice: 'skip' });
      else startAiInstall();
    } else if (act === 'float') store.set(s => ({ prefs: { ...s.prefs, floatingBar: !s.prefs.floatingBar } }));
    else if (act === 'motion') store.set(s => ({ demo: { ...s.demo, reduceMotion: !s.demo.reduceMotion } }));
    else if (act === 'restart') { setOpen(false, { focus: false }); restartBreezer(); }
    else if (act === 'setup-again') { setOpen(false, { focus: false }); runSetupAgain(); }
    else if (act === 'skip') { setOpen(false, { focus: false }); finish(); }
    else if (act === 'reset') {
      if (!resetArmed) { resetArmed = true; target.textContent = 'Click again to reset'; return; }
      setOpen(false, { focus: false });
      store.reset();
    }
  });

  function sync(state) {
    for (const node of el.querySelectorAll('[data-when]')) node.hidden = node.dataset.when !== (state.phase === 'setup' ? 'setup' : 'browser');
    el.hidden = state.phase === 'restarting';
    for (const group of el.querySelectorAll('.seg[data-field]')) {
      for (const radio of group.querySelectorAll('[role="radio"]')) {
        const on = radio.dataset.value === state[group.dataset.field];
        radio.setAttribute('aria-checked', String(on));
        radio.tabIndex = on ? 0 : -1;
      }
    }
    for (const row of el.querySelectorAll('[data-only="sidebar"]')) row.hidden = state.tabs !== 'sidebar';
    el.querySelector('#dc-look').value = state.look;
    const ai = el.querySelector('[data-act="ai"]');
    const aiText = el.querySelector('[data-ai-text]');
    const label = state.ai.status === 'installed' ? 'Remove' : state.ai.status === 'installing' ? 'Cancel' : 'Install';
    if (ai.textContent !== label) ai.textContent = label;
    aiText.textContent = state.ai.status === 'installed' ? 'Installed' : state.ai.status === 'installing' ? `Simulated install, ${Math.round(state.ai.progress * 100)}%` : 'Not installed';
    el.querySelector('[data-act="motion"]').setAttribute('aria-checked', String(state.demo.reduceMotion));
    el.querySelector('[data-act="float"]').setAttribute('aria-checked', String(state.prefs.floatingBar));
  }

  store.subscribe((state) => sync(state));
  sync(store.get());
}
