// The workspace supplies the selected row during reconciliation and fast activation.
// Observe only its geometry, never the full list of tabs.
export function installActiveTabMarker(pane) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'active-tab-marker';
  button.hidden = true;
  pane.after(button);

  let target;
  function show(direction) {
    if (!direction) {
      button.hidden = true;
      return;
    }
    if (button.dataset.direction !== direction) {
      button.dataset.direction = direction;
      button.title = `Jump to active tab ${direction}`;
      button.setAttribute('aria-label', button.title);
    }
    button.hidden = false;
  }

  // IntersectionObserver supplies both rectangles after layout. A jump can skip
  // straight from above to below without changing the intersection ratio, so
  // request a fresh sample after scrolling or reordering an offscreen row.
  const observer = new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    if (entry.target !== target) return;
    const { boundingClientRect: row, rootBounds: bounds } = entry;
    if (!row.height || !bounds?.height) return show(null);
    show(row.bottom <= bounds.top ? 'above' : row.top >= bounds.bottom ? 'below' : null);
  }, { root: pane, threshold: Number.EPSILON });

  function resample() {
    if (!target || button.hidden) return;
    observer.unobserve(target);
    observer.observe(target);
  }
  pane.addEventListener('scrollend', resample);
  button.addEventListener('click', () => {
    if (!target?.isConnected) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({
      block: 'center', inline: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  });

  return row => {
    const next = row?.closest('.folder-children[hidden]')?.parentElement || row;
    if (target === next) return resample();
    observer.disconnect();
    target = next;
    show(null);
    if (target) observer.observe(target);
  };
}
