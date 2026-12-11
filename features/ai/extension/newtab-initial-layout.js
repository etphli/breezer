// Apply the last saved layout before the stylesheet can paint the New Tab.
try {
  const cached = JSON.parse(localStorage.getItem('breezer.newtab.experiments'));
  if (cached?.clock) document.documentElement.dataset.clock = 'on';
  if (cached?.composer === false) {
    if (cached.version === 2) delete document.documentElement.dataset.composer;
    // Older tabs cached the old default and an explicit opt-out identically.
    else document.documentElement.dataset.layoutPending = 'true';
  }
} catch { /* Missing or unreadable storage uses the compact layout. */ }
