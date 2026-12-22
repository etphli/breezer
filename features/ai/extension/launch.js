// First launch: the wind, the orb that opens Breezer, the headline and the music.
// One WebGL surface draws the orb, the window it grows into and the sky behind
// setup, so nothing cuts between them. Everything is a function of seconds since
// a shared epoch: on a Mac the orb runs in a clear window over the desktop
// (mountOverlay) and hands over to the browser window mid-motion.

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }';

const FRAG = `
precision highp float;
uniform vec2 uRes;      // canvas pixels
uniform float uPx;      // canvas pixels per CSS pixel
uniform vec4 uBox;      // orb or window: centre x, y and half width, height
uniform vec4 uShape;    // corner radius, edge softness, wobble, opacity
uniform vec4 uWin;      // window the colors are laid out in: centre, size
uniform vec4 uSwirl;    // threads: opacity, distance, twist, halo
uniform float uTime, uFlow, uDim, uFull, uLift, uHush;
uniform vec3 uPtr;      // pointer x, y, strength
uniform vec3 uC0, uC1, uC2, uC3;

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hash3(vec3 p){ p = fract(p * .3183099 + vec3(.1, .2, .3)); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise3(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}

// Satin caught in a cross-wind: sines folded into each other, then lit from
// one side, with fine threads of wind running along the folds.
vec3 silk(vec2 p, float t, float fine){
  vec2 q = p * 1.02;
  q += vec2(.5, -.22) * uPtr.z * exp(-dot(p - uPtr.xy, p - uPtr.xy) * 2.2);
  for (int i = 1; i < 6; i++) {
    float f = float(i);
    q.x += .58 / f * sin(f * 1.15 * q.y + t * (.20 + .04 * f) + f * 1.7);
    q.y += .42 / f * cos(f * .95 * q.x - t * (.27 + .05 * f) + f * .9);
  }
  float a = .5 + .5 * sin(q.x * 1.05 + q.y * 1.75 - t * .22);
  float b = .5 + .5 * sin(q.x * 1.55 - q.y * 1.10 + t * .17 + 1.1);
  vec3 c = mix(uC0, uC1, smoothstep(.0, .72, a));
  c = mix(c, uC2, smoothstep(.52, 1.08, b) * (.25 + .7 * a));
  // Sunlight arrives through the pale tone, so blue never turns to mud.
  // Behind words the sky calms and deepens, so they always read.
  float hush = uHush * exp(-(p.x * p.x * .62 + p.y * p.y * 2.6));
  float sun = smoothstep(.81, 1.0, a * .5 + b * .5) * (1. - hush);
  c = mix(c, mix(uC2, vec3(1.), .35), smoothstep(0., .6, sun) * .7);
  c = mix(c, uC3, smoothstep(.35, 1., sun) * .85);
  float phase = q.x * 2.3 + q.y * 3.4 + a * 2.;
  float fold = sin(phase);
  c += (uC2 - uC0) * (pow(max(fold, 0.), 6.) * .13 + fine * pow(max(sin(phase * 2.1 + b * 3.), 0.), 14.) * .10);
  c = mix(c, uC0, .26 * pow(max(-fold, 0.), 3.) * (1. - sun));
  float along = q.y * 1.4 + q.x * .55;
  float strand = noise3(vec3(along * 34., (q.x - q.y * .4) * 1.1 - t * .55, 3.));
  c += (mix(uC2, uC3, .3) - uC0 * .5) * pow(smoothstep(.5, 1., strand), 2.) * .17 * fine * smoothstep(.15, .8, a);
  return mix(c, mix(uC0, uC1, .42 + .3 * a), hush * .62);
}

float box(vec2 p, vec2 h, float r){ vec2 q = abs(p) - h + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }

void main(){
  vec2 css = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uPx;
  vec2 p = (css - uWin.xy) / uWin.w * 2.;
  float grain = (hash(gl_FragCoord.xy + fract(uTime) * 61.) - .5) * .022;
  if (uFull > .5) {
    gl_FragColor = vec4(silk(p, uFlow, 1.) + uLift + grain, 1.);
    return;
  }
  vec2 d = css - uBox.xy;
  float r = length(d), ang = atan(d.y, d.x), t = uTime;
  float base = min(uBox.z, uBox.w);
  float wob = uShape.z * base * (.062 * sin(3. * ang + t * 2.3) + .055 * sin(2. * ang - t * 1.7));
  float dist = box(d, uBox.zw, uShape.x) - wob;
  float soft = uShape.y;
  float cover = smoothstep(soft, -soft, dist) * uShape.w;

  // Inside the orb the colors sit closer together and turn; the window opens them out.
  float spin = uShape.z * (t * .9);
  vec2 op = mat2(cos(spin), -sin(spin), sin(spin), cos(spin)) * d / max(base, 1.) * .62;
  vec3 inner = silk(mix(p, op, uShape.z), uFlow, 1. - uShape.z);
  float rim = smoothstep(.2, 1.05, r / max(base, 1.));
  float hot = pow(.5 + .5 * sin(ang * 1. - t * 2.1), 3.) + .7 * pow(.5 + .5 * sin(ang * 1. + t * 1.3 + 2.4), 6.);
  inner = mix(inner, mix(uC2, uC3, .55), uShape.z * rim * clamp(hot, 0., 1.) * .8);
  inner += uShape.z * uC1 * .12;
  vec3 col = inner * cover;
  float alpha = cover;

  // Threads of wind winding in to become the orb, then the air it lights.
  float lr = log(max(r, 1.) / 150.);
  if (uSwirl.x > .001) {
    float u = ang + uSwirl.z * lr + t * .8;
    vec2 ring = vec2(cos(u), sin(u));
    float n = noise3(vec3(ring * 11., lr * 1.1 + t * 2.4));
    float n2 = noise3(vec3(ring * 25. + 9., lr * .9 + t * 3.2));
    float thread = pow(smoothstep(.46, .98, n), 2.4) + .55 * pow(smoothstep(.55, 1., n2), 2.2);
    float x = (lr - uSwirl.y) / .72;
    float veil = exp(-x * x) * uSwirl.x;
    vec3 tint = mix(uC2, uC3, smoothstep(.3, .9, noise3(vec3(ring * 2., t * .4))));
    veil *= 1. - cover * .72;
    col += tint * thread * veil; alpha += thread * veil * .8;
  }
  float halo = uSwirl.w * exp(-max(dist, 0.) / (base * .62 + 1.)) * (1. - cover);
  col += uC1 * halo * .5; alpha += halo * .42;

  alpha = clamp(alpha, 0., 1.);
  col += grain * alpha;
  // Whatever is behind this page (the desktop, or nothing) dims underneath.
  float out_a = alpha + uDim * (1. - alpha);
  gl_FragColor = vec4(clamp(col, 0., 1.) , out_a);
}`;

const rgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

// A look's four sky tones. After dark the same sky, much later in the day.
export function skyFor(look, scheme) {
  const tones = look.sky.map(rgb);
  if (scheme !== 'dark') return tones;
  const ink = [.012, .022, .05];
  return [mix(tones[0], ink, .72), mix(tones[0], ink, .22), mix(tones[1], ink, .22), mix(tones[2], tones[1], .35)];
}

export function createWind(canvas, { epoch = Date.now() } = {}) {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
  const wind = {
    ok: false, epoch, still: false, full: true, quality: 1,
    box: [0, 0, 100, 100], shape: [100, 40, 1, 1], swirl: [0, 0, 1.3, 0], dim: 0, lift: 0, hush: 0, win: null,
  };
  let from = null, to = null, blend = 1, blendAt = 0;
  let flow = 0, last = 0, gust = 0, raf = 0, paused = false, frozen = null, slow = 0;
  const pointer = { x: 9, y: 9, k: 0, tx: 9, ty: 9 };
  const frames = new Set();

  if (gl) {
    const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    try {
      const program = gl.createProgram();
      gl.attachShader(program, make(gl.VERTEX_SHADER, VERT));
      gl.attachShader(program, make(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(program);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
      wind.u = Object.fromEntries(['uRes', 'uPx', 'uBox', 'uShape', 'uWin', 'uSwirl', 'uTime', 'uFlow', 'uDim', 'uFull', 'uLift', 'uHush', 'uPtr', 'uC0', 'uC1', 'uC2', 'uC3'].map(n => [n, gl.getUniformLocation(program, n)]));
      wind.ok = true;
    } catch (error) { console.warn('Wind is off:', error.message); }
  }

  const tones = () => (blend >= 1 || !from ? to : to.map((c, i) => mix(from[i], c, blend)));

  function resize() {
    const px = Math.min(devicePixelRatio || 1, 2) * wind.quality;
    const w = Math.max(1, Math.round(canvas.clientWidth * px)), h = Math.max(1, Math.round(canvas.clientHeight * px));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl?.viewport(0, 0, w, h); }
    return px;
  }

  function draw() {
    const now = frozen ?? (Date.now() - wind.epoch) / 1000;
    const dt = Math.min(.1, Math.max(0, now - last));
    // Flow follows the shared clock exactly; gusts only ever add to it.
    if (!wind.still) flow += now - last + dt * gust * 9;
    last = now;
    gust *= Math.exp(-dt * 2.6);
    pointer.x += (pointer.tx - pointer.x) * .07; pointer.y += (pointer.ty - pointer.y) * .07; pointer.k *= .975;
    if (blend < 1) { const k = Math.min(1, (performance.now() - blendAt) / 900); blend = k * k * (3 - 2 * k); }
    for (const fn of frames) fn(now, dt);
    if (!wind.ok || !to) return;
    const px = resize(), u = wind.u, w = canvas.clientWidth, h = canvas.clientHeight;
    const win = wind.win ?? [w / 2, h / 2, w, h];
    gl.uniform2f(u.uRes, canvas.width, canvas.height); gl.uniform1f(u.uPx, px);
    gl.uniform4fv(u.uBox, wind.box); gl.uniform4fv(u.uShape, wind.shape); gl.uniform4fv(u.uWin, win); gl.uniform4fv(u.uSwirl, wind.swirl);
    gl.uniform1f(u.uTime, now % 600); gl.uniform1f(u.uFlow, flow + 7); gl.uniform1f(u.uDim, wind.dim); gl.uniform1f(u.uFull, wind.full ? 1 : 0); gl.uniform1f(u.uLift, wind.lift); gl.uniform1f(u.uHush, wind.hush);
    gl.uniform3f(u.uPtr, (pointer.x - win[0]) / win[3] * 2, (pointer.y - win[1]) / win[3] * 2, pointer.k);
    tones().forEach((c, i) => gl.uniform3fv(u[`uC${i}`], c));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  let shownAt = 0;
  function loop(at = performance.now()) {
    if (paused) { raf = 0; return; }
    raf = requestAnimationFrame(loop);
    // A machine that can't keep up gets a softer sky, never a slower one.
    const gap = at - shownAt; shownAt = at;
    if (gap < 120) slow = gap > 24 ? slow + 1 : Math.max(0, slow - .5);
    if (slow > 24 && wind.quality > .3) { wind.quality *= .75; slow = 0; }
    draw();
  }

  addEventListener('pointermove', (event) => {
    const speed = Math.hypot(event.movementX, event.movementY);
    if (pointer.tx === 9) { pointer.x = event.clientX; pointer.y = event.clientY; }
    pointer.tx = event.clientX; pointer.ty = event.clientY;
    pointer.k = Math.min(.8, pointer.k + speed * .004);
  }, { passive: true });

  return Object.assign(wind, {
    sky(next, { instant = false } = {}) {
      if (!to || instant) { from = null; to = next; blend = 1; return; }
      from = tones(); to = next; blend = 0; blendAt = performance.now();
    },
    gust(k = 1) { gust = Math.max(gust, k); },
    onFrame(fn) { frames.add(fn); return () => frames.delete(fn); },
    now: () => frozen ?? (Date.now() - wind.epoch) / 1000,
    start() { paused = false; if (!raf) { last = (Date.now() - wind.epoch) / 1000; if (!flow) flow = last; loop(); } },
    stop() { paused = true; },
    // Moves the clock on without disturbing the colors.
    skip(seconds) { wind.epoch -= seconds * 1000; last += seconds; },
    restart(at) { wind.epoch = at; last = flow = (Date.now() - at) / 1000; },
    freeze(t) { frozen = t; if (t !== null) { flow = last = t; } draw(); },
  });
}

// ------------------------------------------------------------------ the opening

export const BEATS = Object.freeze({ threads: .3, orb: 1.05, inhale: 2.95, burst: 3.22, open: 4.3, mark: 4.0, markOut: 5.75, title: 6.0, button: 7.35 });

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const span = (t, a, b) => clamp((t - a) / (b - a));
const smooth = (k) => k * k * (3 - 2 * k);
const lerp = (a, b, k) => a + (b - a) * k;
const outExpo = (k) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k));
const inOut = (k) => (k < .5 ? 8 * k ** 4 : 1 - (-2 * k + 2) ** 4 / 2);
const outBack = (k) => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2;

// Where the wind is at time t. `rect` is the window the orb opens into.
export function poseWind(wind, t, { rect, overlay = false }) {
  const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  wind.win = [cx, cy, rect.w, rect.h];
  wind.hush = smooth(span(t, BEATS.markOut - .2, BEATS.title + .7));
  if (!overlay && t >= BEATS.open) { wind.full = true; return; }
  wind.full = false;
  const size = clamp(Math.min(rect.w, rect.h) * .16, 84, 150);
  const born = span(t, BEATS.orb, BEATS.orb + 1.15);
  let r = size * Math.max(0, outBack(born)) * (1 + .035 * Math.sin(t * 2.6));
  r *= 1 - .24 * smooth(span(t, BEATS.inhale, BEATS.burst));
  const k = span(t, BEATS.burst, BEATS.open);
  const grow = inOut(clamp(k * 1.04)) * .55 + outExpo(k) * .45;
  const hold = 1 - smooth(span(k, 0, .42));
  wind.box = [cx, cy, lerp(r, rect.w / 2 + (overlay ? 0 : 2), grow), lerp(r, rect.h / 2 + (overlay ? 0 : 2), grow)];
  wind.shape = [
    Math.max(overlay ? rect.r ?? 12 : 0, lerp(r, overlay ? rect.r ?? 12 : 0, smooth(k))),
    lerp(Math.max(6, r * .42), .75, outExpo(k)),
    hold,
    smooth(span(t, BEATS.orb, BEATS.orb + .7)),
  ];
  const gather = span(t, BEATS.threads, BEATS.threads + 1.75);
  wind.swirl = [
    smooth(span(t, BEATS.threads, BEATS.threads + .8)) * (1 - smooth(span(t, 1.75, 2.8))) * 1.15,
    lerp(1.75, -.35, inOut(gather) * .6 + gather * .4),
    lerp(.9, 2.3, gather),
    smooth(span(t, BEATS.orb, 2.1)) * (1 - smooth(span(k, 0, .55))),
  ];
  wind.dim = overlay ? .78 * smooth(span(t, 0, .8)) : 0;
}

const MARK = `<svg class="wind-mark" viewBox="38 82 200 152" aria-hidden="true">
  <defs><clipPath id="mark-cut"><path d="M240 60H30V135L66 140.5 57 161.5 30 167 83 173.5 74 194.5 30 200V250H240Z"/></clipPath></defs>
  <g clip-path="url(#mark-cut)" fill="none" stroke="currentColor" stroke-width="21">
    <path pathLength="1" d="M50 151H191A22 22 0 1 0 172.5 117"/>
    <path pathLength="1" d="M67 184H169.7A16.75 16.75 0 1 1 154 206.4"/>
  </g></svg>`;

const LINES = ['Breeze through', 'the internet.'];

export function mountIntro(container, { wind, music = null, onDone, reduced = false, overDesktop = false }) {
  const root = document.createElement('main');
  root.className = 'intro';
  root.innerHTML = `${MARK}
    <div class="intro-words">
      <h1 aria-label="${LINES.join(' ')}">${LINES.map(line => `<span class="line" aria-hidden="true">${line.split(' ').map(word => `<span class="word">${[...word].map(ch => `<i>${ch}</i>`).join('')}</span>`).join(' ')}</span>`).join('')}</h1>
      <button type="button" class="intro-go">Set up Breezer</button>
    </div>
    <button type="button" class="intro-sound" aria-pressed="true" aria-label="Music" title="Music on or off"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 7.8v4.4h2.8l3.7 3.2V4.6L6.300 7.800z"/><g class="on"><path d="M12.800 7.500a3.600 3.600 0 0 1 0 5M15 5.300a6.700 6.700 0 0 1 0 9.400"/></g><g class="off"><path d="m13 8 4 4m0-4-4 4"/></g></svg></button>`;
  container.append(root);
  const button = root.querySelector('.intro-go');
  const sound = root.querySelector('.intro-sound');
  sound.hidden = !music;
  sound.addEventListener('click', (event) => {
    event.stopPropagation();
    sound.setAttribute('aria-pressed', String(music.toggle()));
  });
  const letters = [...root.querySelectorAll('.line i')];
  const strokes = [...root.querySelectorAll('.wind-mark g path')];
  const mark = root.querySelector('.wind-mark');
  const moves = [];
  let leaving = false;
  const rect = () => ({ x: 0, y: 0, w: innerWidth, h: innerHeight });

  const elapsed = wind.now();
  const move = (el, frames, at, duration, easing = 'linear') => {
    const anim = el.animate(frames, { delay: at * 1000, duration: duration * 1000, easing, fill: 'both' });
    anim.currentTime = elapsed * 1000;
    moves.push(anim);
    return anim;
  };

  if (reduced) {
    wind.full = true; wind.win = null; wind.hush = 1;
    mark.toggleAttribute('hidden', true);
  } else {
    // The mark: each gust line runs in, curls, holds, then runs out the same way.
    strokes.forEach((path, i) => {
      move(path, [
        { strokeDashoffset: 1, easing: 'cubic-bezier(.5, 0, .1, 1)' },
        { strokeDashoffset: 0, offset: .46 },
        { strokeDashoffset: 0, offset: .72, easing: 'cubic-bezier(.6, 0, .4, 1)' },
        { strokeDashoffset: -1 },
      ], BEATS.mark + i * .13, 2.1);
    });
    move(mark, [
      { transform: 'translate(-50%, -50%) translateX(-26px)', opacity: 0, easing: 'cubic-bezier(.2, .8, .2, 1)' },
      { transform: 'translate(-50%, -50%)', opacity: 1, offset: .4 },
      { transform: 'translate(-50%, -50%)', opacity: 1, offset: .72, easing: 'cubic-bezier(.5, 0, .8, .4)' },
      { transform: 'translate(-50%, -50%) translateX(70px)', opacity: 0 },
    ], BEATS.mark, 2.3);

    // Letters ride the same gust: low and stretched, over the top, then home.
    const wide = innerWidth;
    letters.forEach((el, i) => {
      const lift = Math.sin(i * 1.9) * 26, lag = i * .03 + (i % 3) * .012;
      move(el, [
        { transform: `translate3d(${-wide * .34}px, ${90 + lift}px, 0) rotate(-16deg) skewX(-28deg) scale(1.5, .8)`, opacity: 0, filter: 'blur(18px)', easing: 'cubic-bezier(.16, .6, .3, 1)' },
        { opacity: .55, filter: 'blur(9px)', offset: .3 },
        { transform: `translate3d(${wide * .006}px, ${-13 - lift * .25}px, 0) rotate(3deg) skewX(5deg)`, opacity: 1, filter: 'blur(0)', offset: .66, easing: 'cubic-bezier(.4, 0, .3, 1)' },
        { transform: 'none', opacity: 1, filter: 'blur(0)' },
      ], BEATS.title + lag, 1.25);
    });
    move(button, [
      { opacity: 0, transform: 'translateY(18px) scale(.94)', filter: 'blur(8px)' },
      { opacity: 1, transform: 'none', filter: 'blur(0)' },
    ], BEATS.button, .7, 'cubic-bezier(.2, .9, .2, 1)');
  }

  const unhook = wind.onFrame((t, dt) => {
    if (leaving) wind.hush *= Math.exp(-dt * 5);
    else if (!reduced) poseWind(wind, t, { rect: rect() });
  });

  // A press before the end skips to the headline instead of making you wait.
  const settled = () => reduced || wind.now() > BEATS.button + .35;
  function skipAhead() {
    const t = wind.now();
    // During the orb a press sets it off; after that it goes to the headline.
    const jump = Math.max(0, (t < BEATS.inhale ? BEATS.inhale : BEATS.title + .35) - t);
    wind.skip(jump);
    music?.sync();
    for (const anim of moves) anim.currentTime = Number(anim.currentTime) + jump * 1000;
  }
  async function leave() {
    if (leaving) return;
    leaving = true;
    button.disabled = true;
    wind.full = true;
    wind.gust(1);
    music?.settle();
    if (!reduced) {
      const wide = innerWidth;
      moves.forEach(anim => { try { anim.commitStyles(); } catch { /* hidden */ } anim.cancel(); });
      letters.forEach((el, i) => {
        const lift = Math.sin(i * 2.3) * 30;
        el.animate([
          { transform: 'none', opacity: 1, filter: 'blur(0)' },
          { transform: `translate3d(${wide * .4}px, ${-70 + lift}px, 0) rotate(12deg) skewX(-30deg) scale(1.5, .8)`, opacity: 0, filter: 'blur(16px)' },
        ], { duration: 620, delay: (letters.length - i) * 9, easing: 'cubic-bezier(.6, 0, .85, .35)', fill: 'both' });
      });
      button.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(60px) scale(.96)', filter: 'blur(8px)' }], { duration: 300, easing: 'cubic-bezier(.5, 0, 1, .6)', fill: 'both' });
      await new Promise(done => setTimeout(done, 430));
    }
    onDone();
  }
  // The orb over the desktop can't be hurried from a window you can't see yet.
  const waiting = () => overDesktop && wind.now() < BEATS.open;
  const press = () => { if (!waiting()) { if (settled()) void leave(); else skipAhead(); } };
  button.addEventListener('click', (event) => { event.stopPropagation(); press(); });
  root.addEventListener('click', () => { if (!settled() && !waiting()) skipAhead(); });
  const onKey = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!['Enter', ' ', 'Escape'].includes(event.key) || event.target.closest?.('.intro-sound')) return;
    event.preventDefault();
    if (!event.repeat) press();
  };
  document.addEventListener('keydown', onKey);

  return {
    root,
    // Leaves the last letters flying while setup arrives underneath them.
    destroy({ linger = 0 } = {}) {
      unhook();
      document.removeEventListener('keydown', onKey);
      root.inert = true;
      wind.full = true; wind.win = null; wind.dim = 0; wind.hush = 0;
      if (linger) setTimeout(() => root.remove(), linger); else root.remove();
    },
  };
}

// ------------------------------------------------------------------ music
// launch.mp3 is composed to BEATS by script/compose_launch_music.py. It follows
// the wind's clock, so skipping ahead skips the music too. If the browser holds
// sound back until a press, it joins in at the right place on that press.
export function createMusic(wind, { url = 'launch.mp3', Context = globalThis.AudioContext } = {}) {
  if (typeof Context !== 'function') return null;
  let context, level, buffer = null, playing = null, on = true, loudness = .62, closed = false;
  const play = () => {
    if (!buffer || closed || context.state !== 'running') return;
    const at = wind.now(), now = context.currentTime, old = playing;
    playing = null;
    if (old) {
      old.fade.gain.setTargetAtTime(0, now, .06);
      old.source.stop(now + .4);
    }
    if (at >= buffer.duration) return;
    const source = context.createBufferSource(), fade = context.createGain();
    source.buffer = buffer;
    source.connect(fade).connect(level);
    fade.gain.setValueAtTime(at > .1 ? 0 : 1, now);
    fade.gain.setTargetAtTime(1, now, .05);
    source.start(now + Math.max(0, -at), Math.max(0, at));
    playing = { source, fade };
  };
  const wake = () => { if (context.state === 'suspended') void context.resume().then(play).catch(() => {}); };
  const release = () => { for (const type of ['pointerdown', 'keydown']) removeEventListener(type, wake, true); };
  try {
    context = new Context();
    level = context.createGain();
    level.gain.value = loudness;
    level.connect(context.destination);
  } catch { return null; }
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, wake, true);
  const ready = fetch(url).then(response => response.arrayBuffer()).then(data => context.decodeAudioData(data))
    .then((data) => { buffer = data; play(); }).catch(() => {});
  const setLevel = (time) => level.gain.setTargetAtTime(on ? loudness : 0, context.currentTime, time);
  return {
    ready,
    sync: play,
    toggle() { on = !on; setLevel(.08); return on; },
    // Setup has started: the piece finishes quietly underneath it.
    settle() { loudness = .34; setLevel(.7); },
    stop() {
      if (closed) return;
      closed = true;
      release();
      level.gain.setTargetAtTime(0, context.currentTime, .12);
      setTimeout(() => void context.close().catch(() => {}), 700);
    },
    get playing() { return Boolean(playing); },
  };
}

// ------------------------------------------------------------------ over the desktop
// The browser shows this page in a clear, click-through window covering the
// screen: the desktop dims, the wind gathers, and the orb opens into the exact
// frame of the browser window waiting underneath.
export function mountOverlay(canvas, { rect, epoch, sky, handoff, done }) {
  const wind = createWind(canvas, { epoch });
  wind.quality = .7;
  wind.sky(sky, { instant: true });
  let handed = false, finished = false;
  wind.onFrame((t) => {
    poseWind(wind, Math.min(t, BEATS.open), { rect, overlay: true });
    if (t < BEATS.open) return;
    if (!handed) { handed = true; handoff(); }
    // Hold a few frames for the window to appear, then let the desktop back in.
    const k = Math.min(1, Math.max(0, (t - BEATS.open - .12) / 1.1));
    if (k > 0) wind.shape[3] = 0;
    wind.dim *= 1 - k * k * (3 - 2 * k);
    if (k === 1 && !finished) { finished = true; wind.stop(); done(); }
  });
  wind.start();
  wind.restart(epoch);
  return wind;
}
