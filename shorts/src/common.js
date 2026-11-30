// Shared timeline helpers for the Breezer shorts.
// Every visual is a pure function of time t (seconds), so a frame renders the
// same way in the browser preview and in render.mjs.

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;
const prog = (t, a, b) => clamp((t - a) / (b - a));
const ease = k => (k = clamp(k), k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const easeOut = k => (k = clamp(k), 1 - Math.pow(1 - k, 4));
const easeIn = k => (k = clamp(k), k * k * k);
const expoOut = k => (k = clamp(k), k === 1 ? 1 : 1 - Math.pow(2, -10 * k));
// Damped spring from 0 to 1: overshoots once, settles.
const spring = (k, bounce = 1) => (k = Math.max(0, k), 1 - Math.exp(-6 * k) * Math.cos(k * (7 + 4 * bounce)));
const win = (t, a, b, fi = .3, fo = .3) => Math.min(easeOut(prog(t, a, a + fi)), 1 - ease(prog(t, b - fo, b)));

function rng(seed) {
  return () => (seed = (seed * 16807) % 2147483647, (seed - 1) / 2147483646);
}

// Voice timing: VO.words is [[word, start, end], ...] relative to the take.
const VO = window.VO;
const norm = w => w.toLowerCase().replace(/[^a-z']/g, '');
const WORDS = VO.words.map(([w, s, e]) => ({ w, s: s + VO.offset, e: e + VO.offset, n: norm(w) }));
// Start (or end) time of the nth occurrence of a word.
function T(word, n = 1, end = false) {
  const hits = WORDS.filter(x => x.n === norm(word));
  const hit = hits[n - 1];
  if (!hit) throw new Error('No word ' + word + ' #' + n);
  return end ? hit.e : hit.s;
}
const TE = (word, n = 1) => T(word, n, true);

// Captions: short chunks, broken at punctuation or after four words.
const CHUNKS = [];
{
  let cur = [];
  WORDS.forEach((w, i) => {
    cur.push(w);
    const punct = /[.,?!…]|\.\.\.$/.test(w.w);
    if (punct || cur.length === 4 || i === WORDS.length - 1) { CHUNKS.push(cur); cur = []; }
  });
}
let capEl;
function captions(t, hideAfter = Infinity) {
  if (!capEl) {
    capEl = document.createElement('div');
    capEl.className = 'cap';
    document.body.append(capEl);
  }
  let idx = -1;
  CHUNKS.forEach((c, i) => { if (t >= c[0].s - .06) idx = i; });
  const c = CHUNKS[idx];
  const next = CHUNKS[idx + 1];
  const endT = c ? Math.min(c.at(-1).e + .55, next ? next[0].s - .06 : Infinity) : 0;
  if (!c || t > endT || t >= hideAfter) { capEl.style.opacity = 0; return; }
  const key = idx + '';
  if (capEl.dataset.k !== key) {
    capEl.dataset.k = key;
    capEl.innerHTML = c.map(w => `<span>${w.w.replace(/["“”]/g, '').replace(/\.\.\.$/, '…')}</span>`).join(' ');
  }
  const k = prog(t, c[0].s - .06, c[0].s + .22);
  capEl.style.opacity = Math.min(easeOut(k), 1 - prog(t, endT - .12, endT));
  capEl.style.transform = `translate(-50%, ${(1 - easeOut(k)) * 18}px) scale(${lerp(.94, 1, spring(k * 1.4, .4))})`;
  [...capEl.children].forEach((s, i) => {
    const w = c[i];
    s.className = t >= w.s - .03 ? (t < w.e + .08 ? 'on' : 'past') : '';
  });
}

// Static film grain, shifted each frame.
function grain(el, alpha = .07) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d'), d = g.createImageData(256, 256), r = rng(7);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = r() * 255;
    d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  el.style.backgroundImage = `url(${c.toDataURL()})`;
  el.style.opacity = alpha;
  return t => { const f = Math.floor(t * 24); el.style.backgroundPosition = `${(f * 97) % 256}px ${(f * 53) % 256}px`; };
}

// Playback: ?t=12.5 holds a frame; otherwise loop in real time.
window.renderFrame = t => { window.scene(t); };
window.addEventListener('load', async () => {
  await document.fonts.ready;
  const q = new URLSearchParams(location.search);
  if (q.has('t')) { window.renderFrame(+q.get('t')); return; }
  if (q.has('render')) return;
  const t0 = performance.now();
  const tick = () => { window.renderFrame(((performance.now() - t0) / 1000) % VO.duration); requestAnimationFrame(tick); };
  tick();
});
