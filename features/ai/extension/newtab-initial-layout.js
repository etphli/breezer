// Apply the last saved layout before the stylesheet can paint the New Tab.
try {
  const cached = JSON.parse(localStorage.getItem('breezer.newtab.experiments'));
  if (cached?.composer === false) delete document.documentElement.dataset.composer;
} catch { /* Missing or unreadable storage uses the compact layout. */ }
