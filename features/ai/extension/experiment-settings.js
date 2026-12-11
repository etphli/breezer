import { el, setRadioValue, wireRadioGroup } from './settings-controls.js';
import { PERSONALITIES, applyGlassMaterial, applyPersonalityLook, glassSupport, readExperiments, watchExperiments, wireClearChats, writeExperiments } from './experiments.js';
import { HAS_NATIVE_HELPER } from './platform.js';

const LOOK_MESSAGES = {
  applied: () => 'Browser colors changed to match. Choose Standard to put yours back.',
  restored: () => 'Your previous browser colors are back.',
  kept: (reason) => `Browser colors stayed the same. ${reason || ''}`.trim(),
  unavailable: () => 'This build can’t change browser colors, so only Breezer pages change.',
  unchanged: () => '',
};

const ROWS = [
  {
    group: 'Look',
    rows: [
      { flag: 'glass', label: 'Glossy glass', terms: 'glass translucent blur transparency vibrancy window material',
        description: (support) => (support.native
          ? 'Translucent window and New Tab surfaces. Fullscreen and Reduce transparency stay solid.'
          : 'Translucent New Tab surfaces. This build keeps the window frame solid, as do fullscreen and Reduce transparency.') },
      { flag: 'sidebarSearch', label: 'Address search in the sidebar', terms: 'address bar url search omnibox sidebar location',
        description: () => 'Moves address search and editing into the sidebar and hides the top bar.' },
      { flag: 'spaceDock', label: 'Space dock', terms: 'spaces dock switcher bottom sidebar icons',
        description: () => 'Shows your spaces as a row of icons at the foot of the sidebar.' },
    ],
  },
  {
    group: 'New tab',
    rows: [
      { flag: 'newTabComposer', label: 'Search and ask box', terms: 'new tab composer search ask ai minimal',
        description: () => 'Adds Ask Breezer to search and uses a compact New Tab layout.' },
      { flag: 'newTabRecentChats', label: 'Recent conversations', parent: 'newTabComposer', terms: 'chats conversations history assistant recent',
        description: () => 'Lists your chats under the box. They stay on this device for seven days after the last message.' },
      { flag: 'newTabShortcuts', label: 'Site shortcuts', parent: 'newTabComposer', terms: 'shortcuts sites favorites icons frequent',
        description: () => 'Shows your frequent sites as small icons under the box.' },
    ],
  },
];

function clearChatsRow(api) {
  const row = el('div', 'setting-row', { 'data-search-terms': 'clear delete saved chats conversations history', 'data-experiment-row': 'savedChats' });
  const text = el('span', 'setting-label');
  const name = el('span', '', { text: 'Saved chats' });
  const help = el('small', '', { role: 'status', text: 'Clears saved chats and any that are open.' });
  text.append(name, help);
  const button = el('button', 'button', { type: 'button', id: 'clear-saved-chats', text: 'Clear' });
  wireClearChats(button, api, {
    onCleared: () => { help.textContent = 'Chats cleared.'; },
    onError: () => { help.textContent = 'Couldn’t clear your chats. Try again.'; },
  });
  row.append(text, button);
  return row;
}

export async function mountExperimentSettings({ container, api, appearanceReady }) {
  const supportReady = appearanceReady ? appearanceReady.then(({ nativeGlass }) => ({ native: nativeGlass })) : glassSupport(api);
  const [support, initial] = await Promise.all([supportReady, readExperiments(api)]);
  let value = initial;
  const section = el('section', 'settings-section experiments', { 'aria-labelledby': 'experiments-heading', 'data-search-terms': 'experiments labs beta preview features' });
  const heading = el('h2', 'sr-only', { id: 'experiments-heading', text: 'Experiments' });
  const note = el('p', 'section-note', { text: 'Features still taking shape. Each one starts off and turning it off brings back the usual Breezer.' });
  section.append(heading, note);
  const inputs = new Map();
  const error = el('p', 'field-error', { id: 'experiments-error', role: 'alert' });
  error.hidden = true;
  const opacityRow = el('div', 'setting-row experiment-child', { 'data-search-terms': 'glass opacity transparency translucent' });
  const opacityLabel = el('label', 'setting-label', { for: 'experiment-glass-opacity', text: 'Glass opacity' });
  const opacityHelp = el('small', '', { id: 'glass-opacity-help', text: 'Adjusts glossy surfaces on New Tab and the sidebar.' });
  opacityLabel.append(opacityHelp);
  const opacityControls = el('span', 'range-control');
  const opacity = el('input', '', { id: 'experiment-glass-opacity', type: 'range', min: '0', max: '100', 'aria-describedby': opacityHelp.id });
  const opacityValue = el('output', '', { for: opacity.id });
  opacityControls.append(opacity, opacityValue);
  opacityRow.append(opacityLabel, opacityControls);

  for (const { group, rows } of ROWS) {
    const label = el('h3', 'experiment-group-title', { text: group });
    const list = el('div', 'setting-group experiment-group');
    for (const row of rows) {
      const id = `experiment-${row.flag}`;
      const node = el('div', `setting-row${row.parent ? ' experiment-child' : ''}`, { 'data-search-terms': row.terms, 'data-experiment-row': row.flag });
      const text = el('label', 'setting-label', { for: id });
      const small = el('small', '', { text: row.description(support) });
      const name = el('span', '', { text: row.label });
      text.append(name, small);
      const input = el('input', 'toggle', { id, type: 'checkbox' });
      input.dataset.experiment = row.flag;
      if (row.parent) input.dataset.parent = row.parent;
      inputs.set(row.flag, input);
      node.append(text, input);
      list.append(node);
      if (row.flag === 'newTabShortcuts') list.append(clearChatsRow(api));
      if (row.flag === 'glass') list.append(opacityRow);
    }
    section.append(label, list);
  }

  const personalityTitle = el('h3', 'experiment-group-title', { text: 'Personality' });
  const personalityGroup = el('div', 'setting-group experiment-group');
  const personalityRow = el('div', 'setting-row experiment-personality', { 'data-search-terms': 'personality reply style tone voice theme look colors concise brief warm tutor direct assistant command k' });
  const personalityLabel = el('span', 'setting-label', { id: 'experiment-personality-label' });
  const personalityHelp = el('small', '', { id: 'experiment-personality-help' });
  const personalityName = el('span', '', { text: 'Style' });
  personalityLabel.append(personalityName, personalityHelp);
  const choices = el('div', 'segmented experiment-segmented', { role: 'radiogroup', 'aria-labelledby': 'experiment-personality-label', 'aria-describedby': 'experiment-personality-help' });
  for (const [id, preset] of Object.entries(PERSONALITIES)) {
    const choice = el('button', '', { type: 'button', role: 'radio', 'aria-checked': 'false' });
    choice.dataset.value = id;
    choice.textContent = preset.label;
    choices.append(choice);
  }
  personalityRow.append(personalityLabel, choices);
  const personalityNote = el('p', 'experiment-note', { text: 'Applies to the sidebar and New Tab. Choose Standard to return to your previous look.' });
  const lookStatus = el('p', 'experiment-note experiment-look-status', { role: 'status', 'aria-live': 'polite' });
  lookStatus.hidden = true;
  personalityGroup.append(personalityRow, personalityNote, lookStatus);
  section.append(personalityTitle, personalityGroup, error);
  container.replaceChildren(section);

  const render = () => {
    opacity.value = value.glassOpacity;
    opacityValue.textContent = `${value.glassOpacity}%`;
    opacity.disabled = !value.glass || opacity.dataset.saving === 'true';
    opacityRow.classList.toggle('muted-row', !value.glass);
    for (const [flag, input] of inputs) {
      input.checked = value[flag];
      const parent = input.dataset.parent;
      const muted = parent && !value[parent];
      input.disabled = Boolean(muted) || input.dataset.saving === 'true';
      input.closest('.setting-row').classList.toggle('muted-row', Boolean(muted));
    }
    const shown = wantedPersonality ?? value.personality;
    setRadioValue(choices, shown);
    personalityHelp.textContent = PERSONALITIES[shown].description;
  };

  // Saves run one at a time, so a slow look or storage write cannot finish after
  // a later choice and leave the older one stored.
  let queue = Promise.resolve();
  const enqueue = (task) => (queue = queue.then(task, task));
  // The personality the person chose last but which is not saved yet.
  let wantedPersonality = null;
  let personalityQueued = false;

  const saveNow = async (patch, input) => {
    error.hidden = true;
    if (input) input.dataset.saving = 'true';
    try {
      // The native material changes first; the experiment is stored only after it succeeds.
      if ('glass' in patch) await applyGlassMaterial(api, patch.glass);
      let look = null;
      if ('personality' in patch) look = await applyPersonalityLook(api, patch.personality);
      value = await writeExperiments(api, patch);
      if (look) {
        lookStatus.textContent = LOOK_MESSAGES[look.colors](look.reason);
        lookStatus.hidden = !lookStatus.textContent;
      }
    } catch (failure) {
      error.textContent = `Couldn’t save that experiment. ${failure?.message || 'Try again.'}`;
      error.hidden = false;
    } finally {
      if (input) delete input.dataset.saving;
      render();
      input?.focus();
    }
  };

  const save = (patch, input) => enqueue(() => saveNow(patch, input));

  for (const [flag, input] of inputs) input.addEventListener('change', () => void save({ [flag]: input.checked }, input));
  opacity.addEventListener('input', () => { opacityValue.textContent = `${opacity.value}%`; });
  opacity.addEventListener('change', () => void save({ glassOpacity: opacity.valueAsNumber }, opacity));
  // Quick choices coalesce: a queued save applies whichever preset is wanted when it runs.
  const choose = (id) => {
    if (id === (wantedPersonality ?? value.personality)) return;
    wantedPersonality = id;
    render();
    if (personalityQueued) return;
    personalityQueued = true;
    void enqueue(async () => {
      while (wantedPersonality !== null) {
        const next = wantedPersonality;
        if (next !== value.personality) await saveNow({ personality: next });
        if (wantedPersonality === next) wantedPersonality = null;
      }
      personalityQueued = false;
      render();
    });
  };
  wireRadioGroup(choices, choose);
  if (!HAS_NATIVE_HELPER) {
    // Builds without the local assistant have nothing for these to change.
    personalityTitle.remove(); personalityGroup.remove();
    for (const row of ['newTabRecentChats', 'savedChats']) section.querySelector(`[data-experiment-row="${row}"]`)?.remove();
    inputs.delete('newTabRecentChats');
  }
  const stop = watchExperiments(api, (next) => { value = next; render(); });
  render();
  return { dispose: stop };
}
