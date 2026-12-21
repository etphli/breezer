import { readyAssistant } from './assistant-component.js';

if (await readyAssistant(chrome)) {
  document.body.hidden = false;
  await import('./panel.js');
} else {
  document.title = 'Assistant settings';
  const link = document.createElement('a');
  link.href = 'workspace.html#/settings/assistant';
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Open Assistant settings';
  document.body.replaceChildren(link);
  document.body.hidden = false;
}
