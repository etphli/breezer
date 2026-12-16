import { readBrowserStats } from './browser-stats.js';
import { RELEASE_VERSION } from './release-info.js';
import { PLATFORM } from './platform.js';
import { maskSecrets } from './research-sources.js';

const draftKey = 'breezer.report.draft';
const blockKey = 'breezer.report.blockDiagnostics';
const week = 7 * 24 * 60 * 60 * 1000;
const get = id => document.getElementById(id);
const category = get('category');
const description = get('description');
const include = get('include');
const block = get('block');
const status = get('status');
const preview = get('preview');
const privateWindow = chrome.extension?.inIncognitoContext;
let diagnostics = '';
let sampling = false;
let generation = 0;
const measure = get('measure');
let timer;
let timing = '';

function render() {
  const body = maskSecrets(description.value.trim());
  preview.textContent = ['Breezer · ' + category.value, body, diagnostics, timing].filter(Boolean).join('\n\n');
  get('timing').hidden = !include.checked;
  get('copy').disabled = get('export').disabled = sampling || timer != null || (!body && !diagnostics);
  get('save').disabled = privateWindow || !body;
  status.textContent = sampling ? 'Reading browser statistics…' : '';
}

function renderTiming() {
  measure.textContent = timer != null ? 'Cancel measurement' : timing ? 'Remove measurement' : 'Measure responsiveness';
  get('timingStatus').textContent = timer != null ? 'Measuring…' : timing ? 'Measurement added to preview.' : '';
  render();
}

function forgetTiming() {
  clearTimeout(timer);
  timer = undefined;
  timing = '';
  renderTiming();
}

measure.onclick = event => {
  if (!event.isTrusted || include.disabled || !include.checked || document.hidden) return;
  if (timer != null || timing) return forgetTiming();

  // Keep only aggregate lateness of this page’s own timers.
  const interval = 50;
  const start = performance.now();
  let previous = start;
  let count = 0;
  let total = 0;
  let worst = 0;
  function sample() {
    if (document.hidden || include.disabled || !include.checked) return forgetTiming();
    const now = performance.now();
    const delay = Math.max(0, now - previous - interval);
    previous = now;
    total += delay;
    worst = Math.max(worst, delay);
    count++;
    if (now - start < 2000) {
      timer = setTimeout(sample, interval);
      return;
    }
    timer = undefined;
    timing = [
      'Report page responsiveness',
      count + ' timer samples over ' + Math.round(now - start) + ' ms (target ' + interval + ' ms)',
      'Timer delay: ' + (total / count).toFixed(1) + ' ms average, ' + worst.toFixed(1) + ' ms maximum',
    ].join('\n');
    renderTiming();
  }
  timer = setTimeout(sample, interval);
  renderTiming();
};

function revoke() {
  generation++;
  include.checked = false;
  diagnostics = '';
  sampling = false;
  forgetTiming();
}

function updatePrivacy() {
  let blocked = true;
  try {
    blocked = privateWindow || localStorage.getItem(blockKey) === 'true';
    block.disabled = Boolean(privateWindow);
  } catch {
    block.disabled = true;
    get('privacy').textContent = 'Local preferences unavailable. Diagnostics are blocked.';
  }
  block.checked = include.disabled = blocked;
  if (blocked) revoke();
  setCaptureAccess(blocked);
}

block.onchange = () => {
  revoke();
  try {
    localStorage.setItem(blockKey, String(block.checked));
    updatePrivacy();
  } catch {
    include.disabled = block.checked = true;
    setCaptureAccess(true);
    get('privacy').textContent = 'Could not save this preference. Diagnostics are blocked on this page.';
  }
};
window.addEventListener('storage', event => {
  if (event.key === blockKey || event.key === null) updatePrivacy();
});

const memory = bytes => bytes == null ? 'Unavailable' : Math.round(bytes / 1048576) + ' MiB';
include.onchange = async () => {
  if (!include.checked || include.disabled) return revoke();
  const request = ++generation;
  sampling = true;
  render();
  const lines = [
    'Diagnostics',
    'Breezer ' + RELEASE_VERSION + ' (' + PLATFORM + ')',
    'Keyboard focus: ' + (document.hasFocus() ? 'On report page' : 'Outside report page'),
  ];
  try {
    const current = await chrome.windows.getCurrent();
    if (request !== generation) return;
    lines.push('Window focus: ' + (current.focused == null ? 'Unavailable' : current.focused ? 'Focused' : 'Unfocused'));
    const stats = await readBrowserStats(chrome, current.id);
    // Never serialize raw snapshots. They can contain titles and process IDs.
    lines.push(
      'Regular tabs: ' + (stats.totalTabCount ?? 'Unavailable'),
      'Tabs in this window: ' + (stats.windowTabCount ?? 'Unavailable'),
      'Browser memory: ' + memory(stats.browserMemory.footprintBytes) +
        (stats.browserMemory.footprintBytes && !stats.browserMemory.sampleComplete ? ' (partial)' : ''),
      'Available system memory: ' + memory(stats.systemMemory.availableBytes),
    );
  } catch {
    lines.push('Browser statistics unavailable');
  }
  if (request !== generation) return;
  diagnostics = lines.join('\n');
  sampling = false;
  render();
};

function restoreDraft() {
  try {
    const raw = localStorage.getItem(draftKey);
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (!Number.isSafeInteger(draft?.expires) || draft.expires <= Date.now() ||
        draft.expires > Date.now() + week || typeof draft.description !== 'string' ||
        draft.description.length > description.maxLength ||
        !Array.from(category.options).some(option => option.value === draft.category)) {
      localStorage.removeItem(draftKey);
      return;
    }
    description.value = draft.description;
    category.value = draft.category;
    render();
    status.textContent = 'Local draft restored.';
  } catch {
    status.textContent = 'Could not read the local draft. Clear it to start over.';
  }
}

get('save').onclick = () => {
  try {
    localStorage.setItem(draftKey, JSON.stringify({
      category: category.value, description: maskSecrets(description.value), expires: Date.now() + week,
    }));
    status.textContent = 'Draft saved without diagnostics.';
  } catch {
    status.textContent = 'Could not save this draft. Copy or export the report instead.';
  }
};
get('clear').onclick = () => {
  if (session || clipUrl) discardClip();
  description.value = '';
  category.selectedIndex = 0;
  revoke();
  try {
    if (!privateWindow) localStorage.removeItem(draftKey);
    status.textContent = 'Report cleared.';
  } catch {
    status.textContent = 'Report cleared here. Could not remove the saved draft.';
  }
};
get('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(preview.textContent);
    status.textContent = 'Report copied.';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(preview);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    status.textContent = 'Use your keyboard to copy the selected report.';
  }
};
get('export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([preview.textContent], { type: 'text/plain;charset=utf-8' }));
  link.download = 'breezer-report.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  status.textContent = 'Download requested.';
};
// Keep the clip separate from the draft, diagnostics and text exports.
const record = get('record');
const clip = get('clip');
const captureStatus = get('captureStatus');
const remaining = get('remaining');
const normalTitle = document.title;
let session;
let clipUrl;

function setCaptureAccess(blocked) {
  record.disabled = blocked || !navigator.mediaDevices?.getDisplayMedia ||
    !window.MediaRecorder?.isTypeSupported('video/webm');
  if (record.disabled) {
    discardClip(privateWindow ? 'Recording is disabled in private windows.' :
      blocked ? 'Recording is disabled while diagnostics are blocked.' :
      'Screen recording is unavailable in this browser.');
  } else {
    captureStatus.textContent = '';
  }
}

function releaseCapture(active) {
  clearInterval(active.timer);
  document.title = normalTitle;
  get('stop').hidden = remaining.hidden = true;
  if (active.recorder?.state === 'recording') active.recorder.stop();
  active.stream?.getTracks().forEach(track => track.stop());
}

function discardClip(message = '') {
  // Invalidate pending chooser results and queued recorder events before stopping.
  const active = session;
  session = null;
  if (active) releaseCapture(active);
  if (clipUrl) {
    clip.hidden = true;
    clip.removeAttribute('src');
    clip.load();
    URL.revokeObjectURL(clipUrl);
    clipUrl = null;
  }
  get('play').hidden = get('download').hidden = get('discard').hidden = true;
  record.hidden = false;
  captureStatus.textContent = message;
}

function finishClip() {
  if (session?.recorder?.state !== 'recording') return;
  if (document.hidden || session.track.readyState !== 'live') return cancelCapture();
  session.finishing = true;
  releaseCapture(session);
  captureStatus.textContent = 'Preparing clip…';
}

function cancelCapture() {
  if (session) discardClip('Sharing ended. Recording discarded.');
}

record.onclick = async event => {
  if (!event.isTrusted || record.disabled || session || clipUrl || document.hidden) return;
  const active = session = {};
  record.hidden = true;
  get('discard').hidden = false;
  captureStatus.textContent = 'Waiting for your selection…';
  try {
    // Asking the chooser to focus another tab could immediately hide this page.
    const controller = window.CaptureController ? new CaptureController() : undefined;
    controller?.setFocusBehavior?.('no-focus-change');
    const stream = await navigator.mediaDevices.getDisplayMedia({
      controller,
      video: { frameRate: { ideal: 15 }, width: { ideal: 1280 } }, audio: false,
    });
    if (active !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    active.stream = stream;
    const [track] = stream.getVideoTracks();
    if (document.hidden || track?.readyState !== 'live' || stream.getTracks().length !== 1) {
      return cancelCapture();
    }
    active.track = track;
    const recorder = active.recorder = new MediaRecorder(stream, {
      mimeType: 'video/webm', videoBitsPerSecond: 2500000,
    });
    const chunks = [];
    track.onended = () => { if (session === active) cancelCapture(); };
    recorder.onerror = () => { if (session === active) cancelCapture(); };
    recorder.ondataavailable = event => {
      if (session === active && event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      if (session !== active) return;
      if (!active.finishing || document.hidden) return cancelCapture();
      if (!chunks.length) return discardClip('No video captured. Try recording again.');
      session = null;
      clipUrl = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      get('play').hidden = get('download').hidden = false;
      captureStatus.textContent = 'Clip ready. Download it separately before leaving this page.';
    };
    recorder.start();
    const deadline = performance.now() + 30000;
    function tick() {
      if (session !== active || active.finishing) return;
      const seconds = Math.ceil((deadline - performance.now()) / 1000);
      if (seconds <= 0) return finishClip();
      remaining.textContent = seconds + 's left';
    }
    document.title = '● Recording · ' + normalTitle;
    captureStatus.textContent = 'Recording without audio. Use Stop recording here to keep the clip.';
    get('stop').hidden = remaining.hidden = false;
    tick();
    active.timer = setInterval(tick, 250);
  } catch (error) {
    if (active === session) discardClip(error.name === 'NotAllowedError' ?
      'Screen sharing was canceled or blocked.' : 'Could not record. Check screen sharing permissions and try again.');
  }
};
get('stop').onclick = finishClip;
get('discard').onclick = () => discardClip('Recording discarded.');
get('play').onclick = () => {
  if (!clipUrl) return;
  clip.src = clipUrl;
  clip.hidden = false;
  get('play').hidden = true;
  clip.play().catch(() => {
    if (clip.src === clipUrl) captureStatus.textContent = 'Use the video controls to play the clip.';
  });
};
get('download').onclick = () => {
  if (!clipUrl) return;
  const link = document.createElement('a');
  link.href = clipUrl;
  link.download = 'breezer-report.webm';
  link.click();
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (timer != null || timing) forgetTiming();
  cancelCapture();
});
window.addEventListener('pagehide', () => {
  revoke();
  if (session || clipUrl) discardClip();
});
window.addEventListener('pageshow', event => { if (event.persisted) updatePrivacy(); });

description.oninput = category.onchange = render;
revoke();
updatePrivacy();
if (privateWindow) {
  get('retention').textContent = 'Drafts and diagnostics are disabled in private windows.';
} else {
  restoreDraft();
}
