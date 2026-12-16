// Breezer website motion. An opening gust, headlines that tumble in letter by
// letter, pictures blown in on scroll, a product window that lands, tilts and
// wipes between screens, a colour picker whose change ripples out from the
// swatch, drifting giant words pushed by scroll speed, a pointer light, and a
// field of moving air that gusts, swirls round the pointer and bursts on click.
// With reduced motion, content appears at once and none of this runs.

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const fine = matchMedia('(pointer: fine)');
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const root = document.documentElement;
const calm = () => reduce.matches;

// ------------------------------------------------------------ opening gust

// Plays once per visit; the CSS hides it after 4 s even if this never runs.
const intro = document.querySelector('.intro');
let introDelay = 0;
if (intro) {
  let seen = false;
  try { seen = sessionStorage.getItem('breezer.intro') === '1'; sessionStorage.setItem('breezer.intro', '1'); } catch {}
  if (seen || calm()) intro.remove();
  else {
    introDelay = 1150;
    setTimeout(() => { intro.classList.add('out'); air.gust(1.6); }, 1050);
    setTimeout(() => intro.remove(), 2200);
  }
}

// ---------------------------------------------------------------- reveals

for (const heading of document.querySelectorAll('.split')) {
  let i = 0, ci = 0;
  const chars = heading.hasAttribute('data-chars');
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
          if (chars) {
            for (const letter of part) {
              const c = document.createElement('span');
              c.className = 'ch';
              c.style.setProperty('--ci', ci++);
              c.style.setProperty('--r', Math.random().toFixed(3));
              c.textContent = letter;
              w.append(c);
            }
          } else {
            w.textContent = part;
          }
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

// Pictures blow in; definition rows rise one after another.
for (const el of document.querySelectorAll('.frame, .wave, .install-step .plate')) el.classList.add('blow');
document.querySelectorAll('.facts > div, .specs-row > div, .ticks li').forEach((el) => {
  el.classList.add('rise');
  el.style.setProperty('--d', `${[...el.parentElement.children].filter((c) => c.classList.contains('rise')).indexOf(el) * 110}ms`);
});
document.querySelectorAll('.duo .frame').forEach((el, n) => el.style.setProperty('--d', `${n * 180}ms`));

// The hero's parts arrive one after another, after the opening gust and its headline.
for (const group of document.querySelectorAll('.hero, .get-copy, .install-steps')) {
  const base = group.classList.contains('hero') ? introDelay + 700 : 0;
  [...group.querySelectorAll('.reveal')].forEach((el, n) => el.style.setProperty('--d', `${base + n * 130}ms`));
}
document.querySelector('.hero .title')?.style.setProperty('--d', `${introDelay}ms`);

const io = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add('in');
    io.unobserve(entry.target);
    if (entry.target.matches('.specs-row > div') && !calm()) scramble(entry.target.querySelector('dd'));
  }
}, { rootMargin: '0px 0px -8% 0px' });
for (const el of document.querySelectorAll('.split, .reveal, .blow, .rise')) io.observe(el);

// Letters flicker through random characters before settling on the real text.
function scramble(el) {
  if (!el) return;
  const text = el.textContent;
  const glyphs = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let frame = 0;
  el.setAttribute('aria-label', text);
  const tick = () => {
    frame++;
    el.textContent = [...text].map((c, n) => (c === ' ' || n < frame / 2 ? c : glyphs[(Math.random() * glyphs.length) | 0])).join('');
    if (frame / 2 < text.length) requestAnimationFrame(tick);
    else { el.textContent = text; el.removeAttribute('aria-label'); }
  };
  setTimeout(tick, 250);
}

// ---------------------------------------- scroll: landing, drift, progress

const app = document.querySelector('.app');
const drifts = [...document.querySelectorAll('[data-drift]')];
let lastY = scrollY;
let velocity = 0;
let driftX = 0;
function frame() {
  velocity = velocity * 0.88 + (scrollY - lastY) * 0.12;
  lastY = scrollY;
  if (!calm()) {
    if (app) {
      const top = app.getBoundingClientRect().top;
      app.style.setProperty('--p', clamp((innerHeight - top) / (innerHeight * 0.75)).toFixed(4));
    }
    if (drifts.length) {
      driftX += 0.5 + Math.abs(velocity) * 0.6;
      for (const row of drifts) {
        const half = row.scrollWidth / 2;
        const dir = Number(row.dataset.drift);
        const x = dir > 0 ? -(driftX % half) : -half + (driftX % half);
        row.style.setProperty('--x', `${x.toFixed(1)}px`);
        row.style.setProperty('--k', `${clamp(velocity * -0.6, -18, 18).toFixed(2)}deg`);
      }
    }
    const max = root.scrollHeight - innerHeight;
    root.style.setProperty('--sp', max > 0 ? (scrollY / max).toFixed(4) : '0');
  } else if (app) {
    app.style.setProperty('--p', '1');
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// --------------------------------------------------- the window's controls

if (app) {
  const url = document.getElementById('app-url');
  const buttons = [...document.querySelectorAll('[data-view]')];
  const gust = app.querySelector('.gust');
  for (const button of buttons) {
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      const next = app.querySelector(`[data-view-img="${button.dataset.view}"]`);
      for (const img of app.querySelectorAll('[data-view-img]')) {
        if (img === next) img.removeAttribute('aria-hidden');
        else img.setAttribute('aria-hidden', 'true');
        img.classList.remove('entering', 'leaving');
        if (img.classList.contains('on') && img !== next) { img.classList.remove('on'); if (!calm()) img.classList.add('leaving'); }
      }
      next.classList.add('on');
      if (!calm()) {
        next.classList.add('entering');
        gust.classList.remove('go'); void gust.offsetWidth; gust.classList.add('go');
        setTimeout(() => app.querySelectorAll('.entering, .leaving').forEach((img) => img.classList.remove('entering', 'leaving')), 950);
      }
      url.textContent = button.dataset.title;
    });
  }
  const ai = app.querySelector('[data-ai]');
  ai.addEventListener('click', () => {
    const open = !app.classList.contains('ai-open');
    app.classList.toggle('ai-open', open);
    ai.setAttribute('aria-expanded', String(open));
    document.getElementById('app-ai').setAttribute('aria-hidden', String(!open));
  });
  // Tilt toward the pointer, with a glare where it points.
  app.addEventListener('pointermove', (e) => {
    if (calm() || !fine.matches) return;
    const r = app.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    app.style.setProperty('--rx', `${((x - 0.5) * 7).toFixed(2)}deg`);
    app.style.setProperty('--ry', `${((0.5 - y) * 5).toFixed(2)}deg`);
    app.style.setProperty('--gx', `${(x * 100).toFixed(1)}%`);
    app.style.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
  });
  app.addEventListener('pointerleave', () => { app.style.setProperty('--rx', '0deg'); app.style.setProperty('--ry', '0deg'); });
}

// ------------------------------------------------------------ colour picker

const swatches = [...document.querySelectorAll('.swatch[role="radio"]')];
const swatchName = document.getElementById('swatch-name');
function setAccent({ hue, chroma, light }, name, chosen, origin) {
  const apply = () => {
    root.style.setProperty('--h', hue);
    root.style.setProperty('--c', chroma);
    root.style.setProperty('--al', light);
    for (const swatch of swatches) swatch.setAttribute('aria-checked', String(swatch === chosen));
    if (swatchName) swatchName.querySelector('b').textContent = name;
    air.refresh();
  };
  // The new colour spreads out in a circle from the swatch.
  if (!calm() && origin && document.startViewTransition) {
    const r = origin.getBoundingClientRect();
    root.style.setProperty('--vx', `${r.left + r.width / 2}px`);
    root.style.setProperty('--vy', `${r.top + r.height / 2}px`);
    document.startViewTransition(apply);
    air.burst(r.left + r.width / 2, r.top + r.height / 2, 70);
  } else {
    apply();
  }
}
for (const swatch of swatches) {
  swatch.addEventListener('click', () => setAccent({ hue: swatch.dataset.hue, chroma: swatch.dataset.chroma, light: swatch.dataset.light }, swatch.getAttribute('aria-label'), swatch, swatch));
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
  setAccent({ hue: H.toFixed(1), chroma: Math.min(C, 0.14).toFixed(3), light: `${Math.round(clamp(L, 0.76, 0.9) * 100)}%` }, `your colour ${custom.value}`, null, null);
});

// ------------------------------------------------- pointer light and magnets

const cursor = document.querySelector('.cursor');
const hotSelector = 'a, button, label, input, [role="radio"]';
if (cursor) {
  let cx = -100, cy = -100, tx = -100, ty = -100;
  addEventListener('pointermove', (e) => { tx = e.clientX; ty = e.clientY; cursor.classList.toggle('hot', !!e.target.closest?.(hotSelector)); }, { passive: true });
  addEventListener('pointerdown', () => cursor.classList.add('press'));
  addEventListener('pointerup', () => cursor.classList.remove('press'));
  const follow = () => {
    cx += (tx - cx) * 0.2; cy += (ty - cy) * 0.2;
    cursor.style.setProperty('--cx', `${cx.toFixed(1)}px`);
    cursor.style.setProperty('--cy', `${cy.toFixed(1)}px`);
    requestAnimationFrame(follow);
  };
  if (!calm() && fine.matches) requestAnimationFrame(follow);
}

for (const el of document.querySelectorAll('.magnetic')) {
  el.addEventListener('pointermove', (e) => {
    if (calm() || !fine.matches) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${((e.clientX - r.left - r.width / 2) * 0.3).toFixed(1)}px`);
    el.style.setProperty('--my', `${((e.clientY - r.top - r.height / 2) * 0.45).toFixed(1)}px`);
  });
  el.addEventListener('pointerleave', () => { el.style.setProperty('--mx', '0px'); el.style.setProperty('--my', '0px'); });
}

// Pressing anything sends a puff of air out from the pointer.
addEventListener('pointerdown', (e) => { if (e.target.closest?.(hotSelector)) air.burst(e.clientX, e.clientY, 40); }, { passive: true });

// -------------------------------------------------------------- the air

// Fine streaks drift left to right through a slow flow field, swirl around the
// pointer, surge in occasional gusts, and take the page's accent colour.
const canvas = document.querySelector('.wind');
const pointer = { x: -1e4, y: -1e4 };
addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });
const air = { refresh() {}, burst() {}, gust() {} };

if (canvas && !calm()) {
  const ctx = canvas.getContext('2d');
  const colorSample = document.createElement('canvas');
  colorSample.width = colorSample.height = 1;
  const sample = colorSample.getContext('2d', { willReadFrequently: true });
  let w = 0, h = 0, particles = [], sparks = [], tint = '236, 232, 220', surge = 0;
  air.refresh = () => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--accent)';
    document.body.append(probe);
    const rgb = getComputedStyle(probe).color;
    probe.remove();
    // Reading the pixel converts OKLCH to the sRGB channels used by the particles.
    sample.fillStyle = rgb;
    sample.fillRect(0, 0, 1, 1);
    tint = sample.getImageData(0, 0, 1, 1).data.slice(0, 3).join(', ');
  };
  air.gust = (strength = 1) => { surge = Math.max(surge, strength); };
  air.burst = (x, y, count = 40) => {
    for (let n = 0; n < count; n++) {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 7;
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: 35 + Math.random() * 40, width: 0.8 + Math.random() * 1.6 });
    }
    if (sparks.length > 400) sparks.splice(0, sparks.length - 400);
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
    const count = Math.round(Math.min(200, (w * h) / 7500));
    particles = Array.from({ length: count }, () => { const p = spawn(); p.life = Math.random() * p.max; return p; });
  };
  resize();
  air.refresh();
  addEventListener('resize', resize);
  // Every so often a gust rolls through.
  setInterval(() => { if (!document.hidden) air.gust(0.8 + Math.random() * 0.8); }, 7000);

  const field = (x, y, t) =>
    Math.sin(x * 0.0021 + t * 0.00021) * 0.9 +
    Math.cos(y * 0.0034 - t * 0.00017) * 0.7 +
    Math.sin((x + y) * 0.0012 + t * 0.0003) * 0.5;

  let running = true;
  document.addEventListener('visibilitychange', () => { running = !document.hidden; if (running) requestAnimationFrame(draw); });

  function draw(t) {
    if (!running) return;
    surge *= 0.975;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${(0.085 - surge * 0.015).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const drift = velocity * 0.1;
    const speed = 1 + surge * 3.5;
    for (const p of particles) {
      const a = field(p.x, p.y, t) * 0.55;
      let vx = (Math.cos(a) * 1.4 + 0.9) * speed;
      let vy = Math.sin(a) * 1.1 - drift;
      const dx = p.x - pointer.x, dy = p.y - pointer.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 36000) {
        const f = (1 - d2 / 36000) * 4;
        const d = Math.sqrt(d2) || 1;
        vx += (-dy / d) * f + (dx / d) * f * 0.35;
        vy += (dx / d) * f + (dy / d) * f * 0.35;
      }
      const alpha = Math.sin(Math.PI * (p.life / p.max)) * (p.bright ? 0.26 : 0.09) * (1 + surge * 1.4);
      ctx.strokeStyle = `rgba(${tint}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = p.width;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      p.x += vx; p.y += vy;
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      if (++p.life > p.max || p.x > w + 40 || p.y < -40 || p.y > h + 40) spawn(p);
    }
    for (let n = sparks.length - 1; n >= 0; n--) {
      const s = sparks[n];
      const alpha = (1 - s.life / s.max) * 0.7;
      ctx.strokeStyle = `rgba(${tint}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = s.width;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      s.vx = s.vx * 0.94 + 0.12; s.vy *= 0.94;
      s.x += s.vx; s.y += s.vy;
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      if (++s.life > s.max) sparks.splice(n, 1);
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

// Remove this hold after verifying the published 1.4.1 artifacts and updating the static fallback.
const pendingTag = 'v1.4.1';
const validRelease = release => !release?.draft && !release?.prerelease && release?.tag_name !== pendingTag &&
  /^v\d+\.\d+\.\d+$/.test(release?.tag_name) &&
  Array.isArray(release.assets) && release.assets.every(asset => typeof asset?.name === 'string');
const releaseSummary = ({ tag_name, assets }) =>
  ({ tag_name, assets: assets.map(({ name, digest, state, size }) => ({ name, digest, state, size })) });

// Cache each GitHub answer for the session; `null` records that no release qualified.
async function cachedRelease(key, load) {
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (cached && Date.now() - cached.at < 10 * 60_000 && (cached.release === null || validRelease(cached.release))) {
      return cached.release;
    }
  } catch {}
  const release = await load();
  try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), release })); } catch {}
  return release;
}

async function github(path) {
  const response = await fetch(`https://api.github.com/repos/etphli/breezer/${path}`, {
    credentials: 'omit', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.json();
}

// All platforms share one fallback request, including during an upload hold.
let releaseList;
function eligibleReleases() {
  return releaseList ??= github('releases?per_page=20').then(releases => {
    if (!Array.isArray(releases)) throw new Error('Invalid release list');
    return releases.filter(validRelease).map(releaseSummary);
  });
}

function latestRelease() {
  return cachedRelease('breezer.latest-release', async () => {
    const release = await github('releases/latest');
    if (release?.tag_name === pendingTag) return (await eligibleReleases())[0] ?? null;
    if (!validRelease(release)) throw new Error('GitHub returned invalid release metadata');
    return releaseSummary(release);
  });
}

// A Mac-only release keeps offering the newest published Windows build.
function windowsDownloads(release) {
  return WINDOWS_FILES.map(name => verifiedDownload(release, name)).filter(Boolean);
}

function linuxDownload(release) {
  return verifiedDownload(release, `Breezer-${release.tag_name}-linux-amd64.deb`);
}

async function platformRelease(latest, platform, supported) {
  if (supported(latest)) return latest;
  return cachedRelease(`breezer.${platform}-release`, async () =>
    (await eligibleReleases()).find(supported) ?? null);
}

const windowsPanel = document.getElementById('windows');
const homeDownload = document.getElementById('home-download');
if (windowsPanel || homeDownload) {
  const onLinux = /Linux x86_64/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
  const onWindows = navigator.userAgentData?.platform === 'Windows' || /Windows NT/.test(navigator.userAgent);
  // When GitHub can't be reached, don't claim that no Windows build exists.
  const showUnavailable = (known) => {
    if (!onWindows || !windowsPanel) return;
    const note = document.getElementById('windows-unavailable');
    note.querySelector('[data-reason]').hidden = !known;
    note.hidden = false;
  };
  const support = {};
  function showSupport(platform, available) {
    support[platform] = available;
    const { Windows: windows, Linux: linux } = support;
    if (windowsPanel) {
      const missing = ['Windows', 'Linux'].filter(name => support[name] === false);
      const systems = ['Intel Macs', ...missing];
      document.getElementById('platform-support').textContent =
        new Intl.ListFormat('en-GB').format(systems) + " aren't supported yet.";
    }
    if (!windows && !linux) return;
    if (homeDownload) {
      const systems = windows && linux ? 'Apple Silicon Macs, Windows x64 and Linux x86-64'
        : windows ? 'Apple Silicon Macs and Windows x64' : 'Apple Silicon Macs and Linux x86-64';
      document.getElementById('home-platforms').textContent = `Free for ${systems}. Built on Chromium 156.`;
      document.getElementById('home-download-platforms').textContent = `Available for ${systems}.`;
    }
  }

  // A slow or failed lookup cannot establish that a platform is unsupported.
  if (windowsPanel) document.getElementById('platform-support').textContent = "Intel Macs aren't supported yet.";
  latestRelease().then(release => {
    if (!release) { showUnavailable(true); return; }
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
    platformRelease(release, 'windows', candidate => windowsDownloads(candidate).length)
      .then(showWindows, () => showUnavailable(false));
    platformRelease(release, 'linux', linuxDownload).then(showLinux, () => {});
  }).catch(() => showUnavailable(false));

  function showLinux(linuxRelease) {
    showSupport('Linux', Boolean(linuxRelease));
    if (!linuxRelease) return;
    const linux = linuxDownload(linuxRelease);
    const linuxVersion = linuxRelease.tag_name.slice(1);
    if (windowsPanel) {
      const panel = document.getElementById('linux');
      document.getElementById('linux-primary').href = linux.url;
      document.getElementById('linux-version').textContent = `Version ${linuxVersion} for Debian and Ubuntu (x86-64)`;
      document.getElementById('linux-sha').textContent = linux.sha;
      if (onLinux) {
        const mac = document.querySelector('.get-copy .actions');
        mac.before(panel);
        mac.querySelector('[data-download]').textContent = 'Download for Mac';
        document.getElementById('get-platform').textContent = 'for Linux';
        document.getElementById('get-version').textContent = `Version ${linuxVersion}`;
      }
      panel.hidden = false;
    }
    if (homeDownload && onLinux) {
      homeDownload.textContent = 'Download for Linux';
      document.getElementById('home-version').textContent = `Breezer ${linuxVersion} for Linux`;
    }
  }

  function showWindows(release) {
    showSupport('Windows', Boolean(release));
    if (!release) { showUnavailable(true); return; }
    const version = release.tag_name.slice(1);
    const notesURL = `${RELEASES_URL}/tag/${release.tag_name}`;
    const files = windowsDownloads(release);
    if (homeDownload) {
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
  }
}
