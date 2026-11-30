// Breezer website motion and interaction: word-by-word heading reveals, a
// scroll-linked landing for the product window, the window's view switcher and
// assistant toggle, an on-page colour picker, and a field of moving air behind
// the page. With reduced motion, content appears at once and the air is still.

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const root = document.documentElement;

// ---------------------------------------------------------------- reveals

for (const heading of document.querySelectorAll('.split')) {
  let i = 0;
  const words = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        const frag = document.createDocumentFragment();
        for (const part of child.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.append(part); continue; }
          const w = document.createElement('span');
          w.className = 'w';
          w.style.setProperty('--i', i++);
          w.textContent = part;
          frag.append(w);
        }
        child.replaceWith(frag);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        words(child);
      }
    }
  };
  heading.setAttribute('aria-label', heading.textContent.replace(/\s+/g, ' ').trim());
  words(heading);
  for (const w of heading.querySelectorAll('.w')) w.setAttribute('aria-hidden', 'true');
}

// The hero's parts arrive one after another, after its headline.
for (const group of document.querySelectorAll('.hero, .get-copy, .install-steps')) {
  [...group.querySelectorAll('.reveal')].forEach((el, n) => el.style.setProperty('--d', `${(group.classList.contains('hero') ? 450 : 0) + n * 120}ms`));
}

const io = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) { entry.target.classList.add('in'); io.unobserve(entry.target); }
  }
}, { rootMargin: '0px 0px -8% 0px' });
for (const el of document.querySelectorAll('.split, .reveal')) io.observe(el);

// ------------------------------------------------ the window lands on scroll

const app = document.querySelector('.app');
let lastY = scrollY;
let velocity = 0;
function frame() {
  velocity = velocity * 0.9 + (scrollY - lastY) * 0.1;
  lastY = scrollY;
  if (app) {
    const top = app.getBoundingClientRect().top;
    const p = reduce.matches ? 1 : clamp((innerHeight - top) / (innerHeight * 0.75));
    app.style.setProperty('--p', p.toFixed(4));
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// --------------------------------------------------- the window's controls

if (app) {
  const url = document.getElementById('app-url');
  const buttons = [...document.querySelectorAll('[data-view]')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      for (const img of app.querySelectorAll('[data-view-img]')) img.classList.toggle('on', img.dataset.viewImg === button.dataset.view);
      url.textContent = button.dataset.title;
    });
  }
  const ai = app.querySelector('[data-ai]');
  ai.addEventListener('click', () => {
    const open = !app.classList.contains('ai-open');
    app.classList.toggle('ai-open', open);
    ai.setAttribute('aria-expanded', String(open));
  });
}

// ------------------------------------------------------------ colour picker

const swatches = [...document.querySelectorAll('.swatch[role="radio"]')];
const swatchName = document.getElementById('swatch-name');
function setAccent({ hue, chroma, light }, name, chosen) {
  root.style.setProperty('--h', hue);
  root.style.setProperty('--c', chroma);
  root.style.setProperty('--al', light);
  for (const swatch of swatches) swatch.setAttribute('aria-checked', String(swatch === chosen));
  if (swatchName) swatchName.querySelector('b').textContent = name;
  air.refresh();
}
for (const swatch of swatches) {
  swatch.addEventListener('click', () => setAccent({ hue: swatch.dataset.hue, chroma: swatch.dataset.chroma, light: swatch.dataset.light }, swatch.getAttribute('aria-label'), swatch));
  // Arrow keys move between colours, as in any radio group.
  swatch.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = swatches[(swatches.indexOf(swatch) + step + swatches.length) % swatches.length];
    next.focus(); next.click();
  });
}

// A picked hex colour becomes an OKLCH hue and chroma; lightness stays high so
// dark text on the accent remains readable.
function hexToOklch(hex) {
  const lin = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { L, C: Math.hypot(A, B), H: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}
const custom = document.querySelector('[data-custom]');
custom?.addEventListener('input', () => {
  const { L, C, H } = hexToOklch(custom.value);
  setAccent({ hue: H.toFixed(1), chroma: Math.min(C, 0.14).toFixed(3), light: `${Math.round(clamp(L, 0.76, 0.9) * 100)}%` }, `your colour ${custom.value}`, null);
});

// -------------------------------------------------------------- the air

// Fine streaks drift left to right through a slow flow field, swirl around the
// pointer, and take the page's accent colour.
const canvas = document.querySelector('.wind');
const pointer = { x: -1e4, y: -1e4 };
addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });
const air = { refresh() {} };

if (canvas && !reduce.matches) {
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, particles = [], tint = '236, 232, 220';
  air.refresh = () => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--accent)';
    document.body.append(probe);
    const rgb = getComputedStyle(probe).color;
    probe.remove();
    // Convert whatever colour syntax the browser reports to r, g, b via the canvas.
    ctx.fillStyle = '#000'; ctx.fillStyle = rgb;
    const hex = ctx.fillStyle;
    if (/^#[0-9a-f]{6}$/i.test(hex)) tint = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');
  };
  const spawn = (p = {}) => Object.assign(p, {
    x: Math.random() * w - w * 0.1, y: Math.random() * h, life: 0,
    max: 160 + Math.random() * 260, width: 0.5 + Math.random() * 1.3, bright: Math.random() < 0.18,
  });
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.round(Math.min(180, (w * h) / 8500));
    particles = Array.from({ length: count }, () => { const p = spawn(); p.life = Math.random() * p.max; return p; });
  };
  resize();
  air.refresh();
  addEventListener('resize', resize);

  const field = (x, y, t) =>
    Math.sin(x * 0.0021 + t * 0.00021) * 0.9 +
    Math.cos(y * 0.0034 - t * 0.00017) * 0.7 +
    Math.sin((x + y) * 0.0012 + t * 0.0003) * 0.5;

  let running = true;
  document.addEventListener('visibilitychange', () => { running = !document.hidden; if (running) requestAnimationFrame(draw); });

  function draw(t) {
    if (!running) return;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const drift = velocity * 0.08;
    for (const p of particles) {
      const a = field(p.x, p.y, t) * 0.55;
      let vx = Math.cos(a) * 1.4 + 0.9;
      let vy = Math.sin(a) * 1.1 - drift;
      const dx = p.x - pointer.x, dy = p.y - pointer.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 32000) {
        const f = (1 - d2 / 32000) * 3.2;
        const d = Math.sqrt(d2) || 1;
        vx += (-dy / d) * f + (dx / d) * f * 0.35;
        vy += (dx / d) * f + (dy / d) * f * 0.35;
      }
      const alpha = Math.sin(Math.PI * (p.life / p.max)) * (p.bright ? 0.26 : 0.09);
      ctx.strokeStyle = `rgba(${tint}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = p.width;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      p.x += vx; p.y += vy;
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      if (++p.life > p.max || p.x > w + 40 || p.y < -40 || p.y > h + 40) spawn(p);
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

// ---------------------------------------------------------- download page

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const text = document.getElementById(button.dataset.copy)?.textContent.trim();
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(document.getElementById(button.dataset.copy));
      button.textContent = 'Selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  });
}

for (const link of document.querySelectorAll('[data-download]')) {
  link.addEventListener('click', () => {
    const status = document.querySelector('.download-started');
    if (status) status.hidden = false;
    document.querySelector('.install')?.scrollIntoView({ behavior: reduce.matches ? 'auto' : 'smooth', block: 'start' });
  });
}

// Only offer a published asset with an uploaded checksum and a SHA-256 digest.
const WINDOWS_FILES = ['Breezer-Windows-x64-Setup.exe', 'Breezer-Windows-x64.zip'];
const RELEASES_URL = 'https://github.com/etphli/breezer/releases';

function verifiedDownload(release, name) {
  const uploaded = asset => asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0;
  const asset = release.assets.find(asset => asset.name === name && uploaded(asset));
  const sha = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest || '')?.[1];
  if (!sha || !release.assets.some(asset => asset.name === `${name}.sha256` && uploaded(asset))) return null;
  return { name, sha, url: `${RELEASES_URL}/download/${release.tag_name}/${name}` };
}

async function latestRelease() {
  const key = 'breezer.latest-release';
  const valid = release => /^v\d+\.\d+\.\d+$/.test(release?.tag_name) &&
    Array.isArray(release.assets) && release.assets.every(asset => typeof asset?.name === 'string');
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (cached && Date.now() - cached.at < 10 * 60_000 && valid(cached.release)) return cached.release;
  } catch {}
  const response = await fetch('https://api.github.com/repos/etphli/breezer/releases/latest', {
    credentials: 'omit', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  const { tag_name, assets } = await response.json();
  if (!valid({ tag_name, assets })) throw new Error('GitHub returned invalid release metadata');
  const release = { tag_name, assets: assets.map(({ name, digest, state, size }) => ({ name, digest, state, size })) };
  try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), release })); } catch {}
  return release;
}

const windowsPanel = document.getElementById('windows');
const homeDownload = document.getElementById('home-download');
if (windowsPanel || homeDownload) {
  const onWindows = navigator.userAgentData?.platform === 'Windows' || /Windows NT/.test(navigator.userAgent);
  // When GitHub can't be reached, don't claim that no Windows build exists.
  const showUnavailable = (known) => {
    if (!onWindows || !windowsPanel) return;
    const note = document.getElementById('windows-unavailable');
    note.querySelector('[data-reason]').hidden = !known;
    note.hidden = false;
  };
  latestRelease().then((release) => {
    const version = release.tag_name.slice(1);
    const notesURL = `${RELEASES_URL}/tag/${release.tag_name}`;
    const macDownload = verifiedDownload(release, `Breezer-${release.tag_name}-arm64.dmg`);
    if (macDownload) {
      for (const label of document.querySelectorAll('[data-mac-version]')) label.textContent = version;
      if (windowsPanel) {
        document.querySelector('[data-download]').href = macDownload.url;
        document.querySelector('[data-mac-release-notes]').href = notesURL;
        document.getElementById('sha').textContent = macDownload.sha;
      }
    }
    const files = WINDOWS_FILES.map(name => verifiedDownload(release, name)).filter(Boolean);
    if (!files.length) { showUnavailable(true); return; }
    if (homeDownload) {
      document.getElementById('home-platforms').textContent = 'Free for Apple Silicon Macs and Windows x64. Built on Chromium 156.';
      document.getElementById('home-download-platforms').textContent = 'Available for Apple Silicon Macs and Windows x64.';
      if (onWindows) {
        homeDownload.textContent = 'Download for Windows';
        document.getElementById('home-version').textContent = `Breezer ${version} for Windows`;
      }
      return;
    }
    const [primary, zip] = files;
    const button = document.getElementById('windows-primary');
    button.href = primary.url;
    if (primary.name.endsWith('.zip')) button.textContent = 'Download zip for Windows';
    document.getElementById('windows-sha-name').textContent = primary.name;
    document.getElementById('windows-sha').textContent = primary.sha;
    if (zip) {
      Object.assign(document.getElementById('windows-zip'), { href: zip.url, hidden: false });
      document.getElementById('windows-zip-sha').textContent = zip.sha;
      document.getElementById('windows-zip-row').hidden = false;
    }
    document.getElementById('windows-version').textContent = `Version ${version}`;
    document.getElementById('windows-release-notes').href = notesURL;
    document.getElementById('platform-support').textContent = "Intel Macs and Linux aren't supported yet.";
    // Windows visitors see their download first; everyone else sees it below the Mac one.
    if (onWindows) {
      document.getElementById('get-platform').textContent = 'for Windows';
      document.getElementById('get-title').setAttribute('aria-label', 'Breezer for Windows');
      document.getElementById('get-version').textContent = `Version ${version}`;
      const mac = document.querySelector('.get-copy .actions');
      mac?.before(windowsPanel);
      const macButton = mac?.querySelector('[data-download]');
      if (macButton) { macButton.className = 'button secondary'; macButton.textContent = 'Download for Mac'; }
    }
    windowsPanel.classList.toggle('first', onWindows);
    windowsPanel.hidden = false;
  }).catch(() => showUnavailable(false));
}
