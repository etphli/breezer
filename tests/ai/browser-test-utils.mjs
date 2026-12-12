import { after, afterEach } from 'node:test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Shared Playwright setup for the *-browser tests: one Chromium, one static
// server for the shipped extension files, and optional evidence captures.
export const extensionRoot = fileURLToPath(new URL('../../features/ai/extension', import.meta.url));
export const executablePath = process.env.BREEZER_TEST_BROWSER
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
export let chromium = null;
try { ({ chromium } = await import(process.env.BREEZER_PLAYWRIGHT_MODULE || 'playwright')); } catch { /* reported by skip */ }
export const skip = !chromium ? 'playwright is not installed'
  : executablePath && !existsSync(executablePath) ? `no browser at ${executablePath}` : false;
export const launch = (options) => chromium.launch({ executablePath, headless: true, ...options });

export function evidenceDir(fallback = '/tmp/breezer-ai-evidence') {
  const dir = process.env.BREEZER_AI_EVIDENCE || fallback;
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Evidence captures and recordings are optional; pixel assertions call
// screenshot directly. `settle` waits for entrance animations, only when the
// capture is taken.
export const evidenceEnabled = process.env.BREEZER_TEST_EVIDENCE === '1';
export async function captureScreenshot(target, { settle, ...options } = {}) {
  if (!evidenceEnabled) return;
  if (settle) await (target.page?.() ?? target).waitForTimeout(settle);
  return target.screenshot(options);
}

export function collectErrors(page, errors = [], { console: logged = false } = {}) {
  page.on('pageerror', error => errors.push(error.message));
  if (logged) page.on('console', message => {
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) errors.push(`${message.text()} ${message.location().url}`);
  });
  return errors;
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.mjs': 'application/javascript', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
export const contentType = path => TYPES[extname(path)] || 'application/octet-stream';

// Serves `root` on a free port. `handle(url, response, request)` answers
// fixture-only paths first by returning true; `htmlHeaders` apply to HTML files.
export async function serve({ root = extensionRoot, handle, htmlHeaders } = {}) {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (await handle?.(url, response, request)) return;
      if (url.pathname === '/favicon.ico') return void response.writeHead(204).end();
      const path = resolve(root, `.${url.pathname}`);
      if (!path.startsWith(`${root}${sep}`)) throw new Error('Outside fixture root');
      const body = await readFile(path);
      const type = contentType(path);
      response.writeHead(200, { 'Content-Type': type, ...(type === 'text/html' ? htmlHeaders : {}) }).end(body);
    } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const close = () => { server.closeAllConnections(); return new Promise(done => server.close(done)); };
  return { server, base: `http://127.0.0.1:${server.address().port}`, close };
}

// One browser and one server per test file, started on first use. Contexts
// close after each top-level test so cookies, storage and routes never leak.
// Not for files whose subtests share a page: afterEach also runs for subtests.
export function browserSuite({ launchOptions, ...serveOptions } = {}, hooks = { after, afterEach, launch }) {
  let browser, site;
  hooks.afterEach(async () => { if (browser) await Promise.all(browser.contexts().map(context => context.close())); });
  hooks.after(async () => {
    try { await browser?.close(); } finally { await site?.close(); }
  });
  return {
    browser: async () => browser ??= await hooks.launch(launchOptions),
    base: async () => (site ??= await serve(serveOptions)).base,
  };
}

// Favicon fixture: a colored tile with the host's initial, stable per host.
const COLORS = ['#1a73e8', '#c2410c', '#0f766e', '#7c3aed', '#be123c', '#15803d', '#b45309', '#334155', '#0e7490'];
export function faviconSvg(pageUrl, colors = COLORS) {
  const host = new URL(pageUrl).hostname;
  const color = colors[[...host].reduce((sum, c) => sum + c.charCodeAt(0), 0) % colors.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22" font-family="Helvetica" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">${host[0]?.toUpperCase() || '?'}</text></svg>`;
}
export function serveFavicons(url, response) {
  if (url.pathname !== '/_favicon/') return false;
  response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(faviconSvg(url.searchParams.get('pageUrl')));
  return true;
}
