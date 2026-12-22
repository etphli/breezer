import { createDemoWindow } from './demo-window.js';

const demo = document.getElementById('demo');
const sample = createDemoWindow(demo.querySelector('.demo-stage'));
const modes = document.querySelector('.tour-switch');
const gallery = document.getElementById('gallery');
function showDemo(live) {
  demo.hidden = !live;
  gallery.hidden = live;
  for (const button of modes.children) {
    button.setAttribute('aria-pressed', button.getAttribute('aria-controls') === (live ? 'demo' : 'gallery'));
  }
}
modes.hidden = false;
for (const button of modes.children) {
  button.onclick = () => showDemo(button.getAttribute('aria-controls') === 'demo');
}
showDemo(true);
const tryDemo = document.getElementById('try-demo');
tryDemo.textContent = 'Try the demo';
tryDemo.onclick = () => showDemo(true);
document.getElementById('block-link').hidden = false;

function demonstrate(action) {
  showDemo(true);
  const result = sample[action]();
  const stage = demo.querySelector('.demo-stage');
  const viewport = document.documentElement;
  const topInset = parseFloat(getComputedStyle(viewport).scrollPaddingTop) || 0;
  (stage.offsetHeight > viewport.clientHeight - topInset ? result : stage).scrollIntoView({ block: 'center' });
}
for (const guide of demo.querySelectorAll('[data-try]')) guide.onclick = () => demonstrate(guide.dataset.try);
document.getElementById('block-link').onclick = event => {
  event.preventDefault();
  demonstrate('block');
};

const choices = document.querySelector('.bench-choices');
choices.hidden = false;
function compare(selectedButton) {
  for (const button of choices.children) {
    const current = button === selectedButton;
    button.setAttribute('aria-pressed', current);
    document.getElementById(button.getAttribute('aria-controls')).hidden = !current;
  }
}
for (const button of choices.children) button.onclick = () => compare(button);
compare(choices.firstElementChild);

// Keep all three measured times visible when the comparison baseline changes.
const reference = document.getElementById('reference-browser');
reference.disabled = false;
function updateComparison() {
  for (const chart of document.querySelectorAll('#workloads figure')) {
    const times = Array.from(chart.querySelectorAll('strong'), node => parseFloat(node.textContent));
    const difference = 100 * (times[0] / times[reference.value] - 1);
    const percent = Math.round(Math.abs(difference));
    chart.querySelector('small').textContent = 'Breezer vs ' + reference.selectedOptions[0].textContent;
    chart.querySelector('b').textContent = percent === 0 ? 'Within 1%' :
      `${percent}% ${difference < 0 ? 'less' : 'more'} time`;
  }
}
reference.addEventListener('change', updateComparison);
updateComparison();
