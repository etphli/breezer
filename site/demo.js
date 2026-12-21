// A self-contained preview. All sites, ads and assistant replies are local examples.
const looks = ['coast', 'fjord', 'amber'];
const spaces = [
  { name: 'Travel', pages: [
    ['fieldnotes.example', 'Field Notes', 'The last ferry', 'Catch the 6:40 from the old pier. Sit on the left for a view of the mountains as the sun goes down.', 'Take the 6:40 ferry from the old pier and sit on the left.'],
    ['trails.example', 'Trail guide', 'Above the lake', 'The ridge track starts behind the boathouse. Allow two hours to reach the lookout and one more to get back.', 'The return hike from the boathouse takes three hours.'],
  ] },
  { name: 'Studio', pages: [
    ['studio.example', 'Shoot plan', 'First light', 'Meet by the water at 5:30. We need a wide shot of the valley before the clouds roll in, then portraits at the cabin.', 'Meet at 5:30 for valley shots, then shoot portraits at the cabin.'],
    ['brief.example', 'Client brief', 'A wider frame', 'The cover needs room for a title on the left. Send two landscape options and a square crop by Friday.', 'Deliver two wide covers and one square crop by Friday.'],
  ] },
];

const demo = document.getElementById('demo');
const find = selector => demo.querySelector(selector);
const shield = find('#shield');
const ask = find('#ask');
const split = find('#split');
const other = find('#other-page');
const reply = find('#reply');
const tabs = find('.pages');
const selected = [-1, 0];
const backgrounds = [0, 1];
let active = 0;

function choice(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function paint() {
  const look = looks[backgrounds[active]];
  find('.desk').style.setProperty('--scene', 'url("/shots/' + look + '.webp")');
}

function showPage(index) {
  selected[active] = index;
  const home = index === -1;
  find('#start').hidden = !home;
  find('.story-copy').hidden = home;
  find('#new-tab').setAttribute('aria-pressed', home);
  find('#sponsor').hidden = home || shield.getAttribute('aria-pressed') === 'true';
  find('#matches').replaceChildren();
  find('input').value = '';
  Array.from(tabs.children).forEach((button, i) => button.setAttribute('aria-pressed', i === index));
  if (!other.hidden) {
    const neighbor = spaces[active].pages[(index + 1) % spaces[active].pages.length];
    other.querySelector('span').textContent = neighbor[1];
    other.querySelector('h3').textContent = neighbor[2];
    other.querySelector('p').textContent = neighbor[3];
  }
  if (home) {
    find('#address').textContent = 'New Tab';
    if (!reply.hidden) ask.click();
    return;
  }
  const [address, publication, title, description, summary] = spaces[active].pages[index];
  find('#address').textContent = address;
  find('#publication').textContent = publication;
  find('#headline').textContent = title;
  find('#story-text').textContent = description;
  reply.querySelector('p').textContent = summary;
}

function switchSpace(index) {
  active = index;
  Array.from(find('.spaces').children).forEach((button, i) => button.setAttribute('aria-pressed', i === index));
  tabs.replaceChildren(...spaces[index].pages.map((page, i) => choice(page[1], () => showPage(i))));
  showPage(selected[index]);
  paint();
}

spaces.forEach((space, i) => find('.spaces').append(choice(space.name, () => switchSpace(i))));
split.onclick = () => {
  other.hidden = !other.hidden;
  split.setAttribute('aria-pressed', !other.hidden);
  showPage(selected[active]);
};
find('#next-page').onclick = () => showPage((selected[active] + 1) % spaces[active].pages.length);
find('#next-look').onclick = () => {
  backgrounds[active] = (backgrounds[active] + 1) % looks.length;
  paint();
};
shield.onclick = () => {
  if (selected[active] === -1) showPage(0);
  const ad = find('#sponsor');
  ad.hidden = !ad.hidden;
  shield.setAttribute('aria-pressed', ad.hidden);
};
ask.onclick = () => {
  if (reply.hidden && selected[active] === -1) showPage(0);
  reply.hidden = !reply.hidden;
  ask.setAttribute('aria-expanded', !reply.hidden);
  ask.textContent = reply.hidden ? 'Summarise' : 'Close reply';
};
const search = find('input');
const matches = find('#matches');
const sites = spaces.flatMap((space, i) => space.pages.map((page, j) => ({
  name: page[1], text: page.join(' ').toLowerCase(),
  open() {
    switchSpace(i);
    showPage(j);
    tabs.children[j].focus({ preventScroll: true });
  },
})));
for (const site of sites) find('.favourites').append(choice(site.name, site.open));
find('#new-tab').onclick = () => showPage(-1);
function suggest() {
  const query = search.value.trim().toLowerCase();
  const results = sites.filter(site => site.text.includes(query));
  matches.replaceChildren(...results.map(site => choice(site.name, site.open)));
  if (!results.length) matches.textContent = 'Try “lake” or “studio”.';
}
search.onfocus = search.oninput = suggest;
find('#search-demo').onsubmit = event => {
  event.preventDefault();
  matches.querySelector('button')?.click();
};
matches.onmousedown = event => event.preventDefault();
find('#search-demo').onfocusout = event => {
  if (!event.currentTarget.contains(event.relatedTarget)) matches.replaceChildren();
};
search.onkeydown = event => {
  if (event.key === 'Escape') matches.replaceChildren();
};
function clock() {
  const now = new Date();
  find('#clock').textContent = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  find('#date').textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  setTimeout(clock, 60000 - now.getTime() % 60000);
}
clock();
switchSpace(0);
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
  if (!other.hidden) split.click();
  if (!reply.hidden) ask.click();
  if (shield.getAttribute('aria-pressed') === 'false') shield.click();
  showPage(0);
  const control = {split, block: shield, ask}[action];
  control.click();
  control.focus({preventScroll: true});
  const desk = find('.desk');
  const result = {split: other, ask: reply, block: find('#sponsor')}[action];
  const viewport = document.documentElement;
  const topInset = parseFloat(getComputedStyle(viewport).scrollPaddingTop) || 0;
  const target = desk.offsetHeight > viewport.clientHeight - topInset ? result : desk;
  target.scrollIntoView({block: 'center'});
}
for (const guide of demo.querySelectorAll('[data-try]')) {
  guide.onclick = () => demonstrate(guide.dataset.try);
}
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
