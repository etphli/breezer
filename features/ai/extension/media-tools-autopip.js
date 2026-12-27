// Automatic picture-in-picture for sites the user approved from the page menu.
// The worker registers this script only for approved sites whose host access
// the user granted. It reads the page's video elements and nothing else, and
// stores nothing. While Media controls are open, the panel owns floating.
(() => {
  if (globalThis.breezerAutoPip || window.top !== window || !/^https?:$/.test(location.protocol)) return;
  const key = 'breezer.media.autoPip:' + location.protocol + '//' + location.hostname;
  const pipKey = 'breezer.media.pip';
  let enabled = false;
  let automatic = null; // The video this script floated.
  let exiting = false;
  let reported = false;
  let sessionHandler = false;
  const panelOpen = () => typeof globalThis.breezerCloseMediaTools === 'function';

  function report(force) {
    const active = !!automatic && document.pictureInPictureElement === automatic;
    if (active === reported && !force) return;
    reported = active;
    chrome.runtime.sendMessage({ type: pipKey, active }).catch(() => {});
  }

  // The largest audible video that is playing. Muted previews and background
  // loops stay in the page.
  function candidate() {
    let best = null;
    let area = 0;
    for (const video of document.querySelectorAll('video')) {
      if (video.paused || video.ended || video.muted || !video.volume || !video.videoWidth ||
          video.disablePictureInPicture || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) continue;
      const rect = video.getBoundingClientRect();
      if (rect.width * rect.height > area) {
        best = video;
        area = rect.width * rect.height;
      }
    }
    return best;
  }

  function exit() {
    exiting = true;
    document.exitPictureInPicture().catch(() => { exiting = false; });
  }

  async function float(session) {
    if (!enabled || document.pictureInPictureElement || document.fullscreenElement || !document.pictureInPictureEnabled) return;
    if (panelOpen()) {
      if (session) globalThis.breezerMediaToolsAuto?.();
      return;
    }
    const video = candidate();
    if (!video) return;
    try {
      await video.requestPictureInPicture();
    } catch {
      return; // Chrome allows an automatic float only when it offers one.
    }
    automatic = video;
    pausedAt = -Infinity;
    resumeDeadlines.delete(video);
    report();
    if (!enabled || (!session && !document.hidden)) exit();
  }

  // Chrome calls this handler when it offers an automatic float on a tab
  // switch. Only approved sites register it.
  function mediaSession(on) {
    if (on === sessionHandler) return;
    try {
      navigator.mediaSession.setActionHandler('enterpictureinpicture', on ? () => float(true) : null);
      sessionHandler = on;
    } catch { sessionHandler = false; }
  }

  // Chrome pauses a video whose floating window is closed. Closing the window
  // only dismisses it; a pause the user made earlier is kept.
  const resumeWindow = 500;
  let pausedAt = -Infinity;
  // A player can disappear before its pause event arrives.
  const resumeDeadlines = new WeakMap();
  document.addEventListener('pause', event => {
    if (event.target === automatic) {
      pausedAt = performance.now();
      return;
    }
    const until = resumeDeadlines.get(event.target);
    if (until === undefined) return;
    resumeDeadlines.delete(event.target);
    if (performance.now() < until) event.target.play().catch(() => {});
  }, true);
  document.addEventListener('leavepictureinpicture', event => {
    if (event.target !== automatic) return;
    const video = automatic;
    const ours = exiting;
    automatic = null;
    exiting = false;
    report();
    if (ours || video.ended) return;
    if (video.paused) {
      if (performance.now() - pausedAt < resumeWindow) video.play().catch(() => {});
    } else {
      resumeDeadlines.set(video, performance.now() + resumeWindow);
    }
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!panelOpen()) float(false);
    } else if (automatic && document.pictureInPictureElement === automatic) exit();
  });

  function apply(value) {
    enabled = value === true;
    mediaSession(enabled);
    if (!enabled && automatic && document.pictureInPictureElement === automatic) exit();
  }
  chrome.storage.local.onChanged.addListener(changes => { if (changes[key]) apply(changes[key].newValue); });
  chrome.storage.local.get(key).then(saved => apply(saved[key]), () => {});

  globalThis.breezerAutoPip = {
    // The panel closed: resume this site's report and media session handler.
    sync() {
      report(true);
      sessionHandler = false;
      mediaSession(enabled);
    },
  };
})();
