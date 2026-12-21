const menu = 'breezer-page-capture';
const modes = new Map([
  ['visible', 'Visible page'],
  ['region', 'Select region…'],
  ['element', 'Select element…'],
  ['full', 'Full page'],
]);

// Runs in the isolated world, before opening a debugger session. No image
// bytes enter the page, even on origins without a secure clipboard context.
export async function selectCapture(mode) {
  if (document.hidden || !document.hasFocus()) return null;
  const metrics = () => ({ ratio: devicePixelRatio, width: innerWidth, height: innerHeight, outerHeight,
    x: scrollX, y: scrollY, zoom: visualViewport.scale });
  if (mode === 'visible' || mode === 'full') return metrics();

  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important;touch-action:none!important';
  const shadow = host.attachShadow({ mode: 'closed' });
  const box = document.createElement('div');
  box.style.cssText = 'position:absolute;pointer-events:none;outline:2px solid #fff;box-shadow:0 0 0 4px #365e8c,0 0 0 150vmax #101c3070';
  const hint = document.createElement('div');
  hint.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:9px;background:#17293e;color:white;font:500 14px system-ui;pointer-events:none;text-align:center';
  hint.setAttribute('role', 'status');
  hint.textContent = (mode === 'element' ? 'Click an element' : 'Drag to select') + ' · Esc to cancel';
  shadow.append(box, hint);
  document.documentElement.append(host);

  const result = await new Promise(resolve => {
    const controller = new AbortController();
    const listen = (name, fn) => window.addEventListener(name, fn, { capture: true, signal: controller.signal });
    const timeout = setTimeout(() => finish(null), 30000);
    let start;
    function finish(rect) {
      clearTimeout(timeout);
      controller.abort();
      host.remove();
      resolve(rect && { ...metrics(), rect });
    }
    function selection(event) {
      const { clientX: x, clientY: y } = event;
      if (mode === 'element') {
        host.style.setProperty('pointer-events', 'none', 'important');
        const node = document.elementFromPoint(x, y);
        host.style.removeProperty('pointer-events');
        if (!node) return null;
        const { left, top, width, height } = node.getBoundingClientRect();
        return { left, top, width, height };
      }
      if (!start) return null;
      const endX = Math.max(0, Math.min(innerWidth, x));
      const endY = Math.max(0, Math.min(innerHeight, y));
      return { left: Math.min(start.x, endX), top: Math.min(start.y, endY),
        width: Math.abs(start.x - endX), height: Math.abs(start.y - endY) };
    }
    for (const name of ['blur', 'resize', 'pagehide', 'pointercancel', 'scroll']) listen(name, () => finish(null));
    listen('keydown', event => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        finish(null);
      }
    });
    listen('pointerdown', event => {
      if (!event.isTrusted || event.target !== host || event.button !== 0) return;
      event.preventDefault();
      host.setPointerCapture(event.pointerId);
      start = { x: event.clientX, y: event.clientY };
    });
    listen('pointermove', event => {
      const rect = selection(event);
      if (!rect) return;
      for (const [key, value] of Object.entries(rect)) box.style[key] = value + 'px';
      hint.style.top = event.clientY < 72 ? 'auto' : '18px';
      hint.style.bottom = event.clientY < 72 ? '18px' : 'auto';
    });
    // Keep the shield through click so the page underneath isn't activated.
    listen('click', event => {
      if (!event.isTrusted || !start || event.target !== host) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const rect = selection(event);
      finish(rect?.width >= 1 && rect.height >= 1 ? rect : null);
    });
  });
  if (result) await new Promise(resolve => {
    const timeout = setTimeout(resolve, 250);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve();
    }));
  });
  return result;
}

function eligible(tab) {
  return Number.isInteger(tab?.id) && tab.id >= 0 && tab.active && !tab.incognito &&
    !tab.pendingUrl && /^https?:\/\//i.test(tab.url);
}

async function capture(api, tab, mode) {
  const tabId = tab.id;
  const [selection] = await api.scripting.executeScript({ target: { tabId }, func: selectCapture, args: [mode] });
  const view = selection?.result;
  if (!view) return null;
  const target = { tabId, documentIds: [selection.documentId] };
  async function check(attached = false) {
    const current = await api.tabs.get(tabId);
    if (!eligible(current) || current.url !== tab.url || current.windowId !== tab.windowId) throw new Error();
    // Chromium's debugger notice can shrink the viewport while attached.
    // Keep the original clip, and still reject window resizes and scrolling.
    const [frame] = await api.scripting.executeScript({ target, args: [view, attached], func: (expected, attached) =>
      document.hasFocus() && !document.hidden && devicePixelRatio === expected.ratio &&
      innerWidth === expected.width && outerHeight === expected.outerHeight &&
      (innerHeight === expected.height || (attached && innerHeight < expected.height)) &&
      scrollX === expected.x && scrollY === expected.y && visualViewport.scale === expected.zoom });
    if (!frame?.result) throw new Error();
  }
  await check();
  const debuggee = { tabId };
  await api.debugger.attach(debuggee, '1.3');
  try {
    await check(true);
    const { cssContentSize } = await api.debugger.sendCommand(debuggee, 'Page.getLayoutMetrics');
    const rect = view.rect;
    const bounds = mode === 'full' ? cssContentSize : rect ?
      { x: rect.left + view.x, y: rect.top + view.y, width: rect.width, height: rect.height } :
      { x: view.x, y: view.y, width: view.width, height: view.height };
    const { x, y, width, height } = bounds;
    if (![x, y, width, height, view.ratio].every(Number.isFinite) || width <= 0 || height <= 0 ||
        view.ratio <= 0 || view.zoom !== 1) throw new Error();
    // Cap both axes and total decoded memory before asking Chromium to rasterize.
    const scale = Math.min(1, 16000 / Math.max(width, height) / view.ratio,
      Math.sqrt(12000000 / (width * height)) / view.ratio);
    if (scale < 0.1 || Math.min(width, height) * scale * view.ratio < 1) {
      return { error: 'This capture is too large or narrow. Try a smaller region.' };
    }
    const { data } = await api.debugger.sendCommand(debuggee, 'Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x, y, width, height, scale },
    });
    await check(true);
    if (!data || data.length > 48 * 1024 * 1024) return { error: 'Image too large. Try a smaller region.' };
    return { data };
  } finally {
    await api.debugger.detach(debuggee).catch(() => {});
  }
}

export function registerPageCapture(api) {
  if (!api.contextMenus?.onClicked) return;
  api.runtime.onInstalled?.addListener(() => {
    api.contextMenus.remove(menu, () => {
      void api.runtime.lastError;
      const options = { contexts: ['page', 'selection', 'link', 'image', 'video', 'audio', 'editable'],
        documentUrlPatterns: ['https://*/*', 'http://*/*'] };
      api.contextMenus.create({ ...options, id: menu, title: 'Take screenshot' });
      for (const [mode, title] of modes) api.contextMenus.create({ ...options, parentId: menu, id: menu + '-' + mode, title });
    });
  });
  let busy = false;
  let pending;
  api.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== menu || !pending || sender.id !== api.runtime.id ||
        sender.url !== pending.url || sender.frameId !== 0 || !sender.tab || sender.tab.incognito) return;
    const { result, timer } = pending;
    clearTimeout(timer);
    pending = undefined;
    reply(result);
  });
  api.contextMenus.onClicked.addListener(async (info, tab) => {
    const mode = [...modes.keys()].find(key => info.menuItemId === menu + '-' + key);
    if (!mode || busy || !eligible(tab) || info.frameId > 0 || info.pageUrl !== tab.url) return;
    busy = true;
    try {
      const result = await capture(api, tab, mode).catch(() =>
        ({ error: 'Couldn’t capture this page. Keep the tab focused, close DevTools and try again.' }));
      if (!result) return;
      const url = api.runtime.getURL('page-capture.html') + '?' + crypto.randomUUID();
      const timer = setTimeout(() => { if (pending?.url === url) pending = undefined; }, 15000);
      pending = { url, result, timer };
      await api.windows.create({ url, type: 'popup', width: 540, height: 450 });
    } catch {
      clearTimeout(pending?.timer);
      pending = undefined;
    } finally {
      busy = false;
    }
  });
}
