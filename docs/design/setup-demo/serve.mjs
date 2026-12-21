import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

const root = await realpath(import.meta.dirname);
const extension = join(root, '../../../features/ai/extension');
const art = new Map([
  ...['coast', 'night', 'mist', 'amber', 'dusk-sea', 'fjord'].map(id => [id + '.webp', id + '.webp']),
  ['icon.png', 'icon128.png'],
]);
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2',
}));
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function fileFor(url) {
  // Check raw segments before URL normalization can remove '..'.
  const path = decodeURIComponent(url.split('?')[0]);
  if (!path.startsWith('/') || path.includes('\\') || path.includes('\0')) return;
  if (path === '/') return join(root, 'index.html');
  const parts = path.slice(1).split('/');
  if (parts.some(part => !part || part.startsWith('.'))) return;
  if (parts[0] === 'art') {
    if (parts.length === 2 && art.has(parts[1])) return join(extension, art.get(parts[1]));
    return;
  }
  return join(root, ...parts);
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const file = fileFor(req.url);
    // Refuse symlinks, including symlinks in parent directories.
    if (file && await realpath(file) === file) {
      const info = await stat(file);
      if (info.isFile()) {
        const data = req.method === 'GET' ? await readFile(file) : null;
        res.writeHead(200, {
          ...headers,
          'Content-Type': types.get(extname(file)) || 'application/octet-stream',
          'Content-Length': data?.length ?? info.size,
        }).end(data);
        return;
      }
    }
  } catch (error) {
    if (error instanceof URIError) return res.writeHead(400, headers).end();
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'ENAMETOOLONG', 'ELOOP'].includes(error.code)) {
      console.error(error);
      return res.writeHead(500, headers).end();
    }
  }
  res.writeHead(404, headers).end();
});

const port = Number(process.env.PORT ?? 4870);
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Set PORT to another port and try again.`
    : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Breezer setup demo at http://127.0.0.1:${server.address().port}/`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close());
}
