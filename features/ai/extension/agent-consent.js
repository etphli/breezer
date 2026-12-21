const request = new URLSearchParams(location.search).get('request');
const buttons = document.querySelectorAll('button');
const scheme = matchMedia('(prefers-color-scheme: dark)');
function applyScheme() {
  document.documentElement.dataset.scheme = scheme.matches ? 'dark' : 'light';
}
applyScheme();
scheme.addEventListener('change', applyScheme);

function detail(name, value) {
  const term = document.createElement('dt');
  const description = document.createElement('dd');
  term.textContent = name;
  if (name === 'Executable') {
    for (const part of value.split(/(?<=\/)/)) description.append(part, document.createElement('wbr'));
  } else description.textContent = value;
  document.querySelector('dl').append(term, description);
}

async function showConsent() {
  if (!request || window.top !== window) return window.close();
  const data = await chrome.runtime.sendMessage({ type: 'agent.consent.get', request });
  if (!data) return window.close();
  const { program, peer, label, expiresAt, handoff, choices } = data;
  let picker;
  if (choices) {
    document.querySelector('h1').textContent = 'Share a tab with ' + program.name + '?';
    document.querySelector('p').textContent = choices.length
      ? 'The program can read and interact with the selected tab, including signed-in pages. It joins the program’s group until you stop control.'
      : 'There are no unpinned, ungrouped web pages available in this window.';
    picker = document.createElement('select');
    picker.setAttribute('aria-label', 'Tab to share');
    picker.add(new Option('Choose a tab', ''));
    for (const tab of choices) {
      picker.add(new Option(new URL(tab.url).origin + ' · ' + (tab.title || 'Untitled'), tab.id));
    }
    const address = document.createElement('p');
    address.dir = 'ltr';
    picker.onchange = () => {
      address.textContent = choices.find(tab => String(tab.id) === picker.value)?.url || '';
      buttons[1].disabled = !picker.value || buttons[0].disabled;
    };
    document.querySelector('dl').replaceWith(picker, address);
    document.querySelector('#reason').hidden = true;
    buttons[1].textContent = 'Share selected tab';
    buttons[2].hidden = buttons[3].hidden = true;
  } else if (handoff) {
    document.querySelector('h1').textContent = 'Browser control paused';
    document.querySelector('p').textContent = 'Finish the step in the browser tab. Return here and choose Resume when you are ready to share the tab again. Cancel ends this session.';
    detail('Program', program.name);
    detail('Site at pause', handoff.origin);
    detail('Request from program', handoff.reason);
    if (handoff.message) detail('Message from program', handoff.message);
    document.querySelector('#reason').hidden = true;
    buttons[0].textContent = 'Cancel';
    buttons[1].value = 'resume';
    buttons[1].textContent = 'Resume';
    buttons[2].hidden = buttons[3].hidden = true;
  } else {
    document.querySelector('#program').textContent = program.name;
    detail('Signer', peer.verified && peer.signingId
      ? [peer.signingId, peer.teamId].filter(Boolean).join(' · ') : 'Not verified');
    detail('Executable', peer.executable || 'Unknown');
    if (peer.ancestry?.length) detail('Parents', peer.ancestry.map(parent => parent.name || parent.path).join(' ← '));
    if (label) detail('Label (unverified)', label);
    document.querySelector('[value="always"]').hidden = program.kind !== 'signed';
    document.querySelector('#reason').hidden = program.kind === 'signed';
  }
  document.title = document.querySelector('h1').textContent;
  document.querySelector('main').hidden = false;

  let settled = false;
  let unlock;
  function lock() {
    clearTimeout(unlock);
    for (const button of buttons) button.disabled = true;
  }
  function delayChoices() {
    lock();
    if (settled || document.hidden || !document.hasFocus()) return;
    unlock = setTimeout(() => {
      for (const button of buttons) button.disabled = button.hidden;
      if (picker) buttons[1].disabled = !picker.value;
      buttons[0].focus();
    }, 800);
  }
  async function reply(decision) {
    if (settled) return;
    settled = true;
    lock();
    clearInterval(clock);
    if (!(expiresAt > Date.now())) decision = 'deny';
    try {
      await chrome.runtime.sendMessage({ type: 'agent.consent.reply', request, decision });
    } finally {
      window.close();
    }
  }
  function tick() {
    const seconds = Math.ceil((expiresAt - Date.now()) / 1000);
    if (!(seconds > 0)) return reply('deny');
    document.querySelector('[role="timer"]').textContent = handoff ? `Session ends in ${seconds}s` : `Automatically denied in ${seconds}s`;
  }
  for (const button of buttons) button.onclick = () => {
    if (!button.disabled && !button.hidden && document.hasFocus() && !document.hidden)
      reply(picker && button === buttons[1] ? { tab: Number(picker.value) } : button.value);
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') reply('deny');
  });
  window.addEventListener('blur', lock);
  window.addEventListener('focus', delayChoices);
  document.addEventListener('visibilitychange', delayChoices);
  const clock = setInterval(tick, 250);
  tick();
  delayChoices();
}

showConsent().catch(() => window.close());
