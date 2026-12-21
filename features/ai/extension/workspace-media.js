// Sidebar helpers for playing tabs: Mute Site entries beside Mute tab, and the
// media card's remaining time at rest. The background worker in
// media-tools-sites.js enforces the muted-site list.
import { MUTED_SITES_KEY, normalizeSites, setSiteMuted, siteOf } from './media-tools-sites.js';

export { siteOf };

// Calls onChange with the current Set of muted hosts, now and after each change.
// Returns a function that stops watching.
export function watchMutedSites(api, onChange) {
  const local = api.storage?.local;
  if (!local?.onChanged) return () => {};
  let stopped = false;
  let seen = false;
  const changed = changes => {
    if (!changes[MUTED_SITES_KEY]) return;
    seen = true;
    onChange(new Set(normalizeSites(changes[MUTED_SITES_KEY].newValue)));
  };
  local.onChanged.addListener(changed);
  local.get(MUTED_SITES_KEY).then(saved => {
    if (!stopped && !seen) onChange(new Set(normalizeSites(saved[MUTED_SITES_KEY])));
  }, () => {});
  return () => {
    stopped = true;
    local.onChanged.removeListener(changed);
  };
}

// Menu entries in the shape the sidebar's soundEntries uses. A website tab
// that is playing, muted, or on a muted site offers Mute or Unmute site.
export function siteSoundEntries(api, tab, mutedSites, onError = () => {}) {
  const site = tab?.incognito === false ? siteOf(tab.url) : '';
  if (!site || !(tab.audible || tab.mutedInfo?.muted || mutedSites?.has(site))) return [];
  const muted = Boolean(mutedSites?.has(site));
  return [{
    label: muted ? 'Unmute site' : 'Mute site',
    icon: muted ? 'sound' : 'muted',
    run: () => setSiteMuted(api.storage.local, tab.url, !muted).catch(onError),
  }];
}

function clock(seconds) {
  const whole = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(whole / 60);
  const tail = String(whole % 60).padStart(2, '0');
  return minutes < 60 ? `${minutes}:${tail}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`;
}

// At rest the card shows time left; while hovered or focused it shows elapsed
// time so the seek bar and label agree. Live or unknown durations show nothing.
export function mediaTimeLabel(elapsed, duration, { active = false } = {}) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(elapsed)) return { text: '', spoken: '' };
  const time = Math.max(0, Math.min(duration, elapsed));
  if (active) return { text: clock(Math.floor(time)), spoken: `${clock(Math.floor(time))} of ${clock(duration)}` };
  const left = clock(duration - time);
  return { text: `−${left}`, spoken: `${left} left` };
}
