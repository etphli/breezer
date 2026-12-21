import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import Module from 'node:module';

// Only the application-owned archive supplies code. No profile paths, module
// specifiers or source supplied by a client are passed to Node's loader.
function bundled() {
  const archive = JSON.parse(readFileSync(new URL('assistant.json', import.meta.url), 'utf8'));
  const bytes = inflateSync(Buffer.from(archive.data, 'base64'), { maxOutputLength: 256 * 1024 });
  if (bytes.length !== archive.bytes || createHash('sha256').update(bytes).digest('hex') !== archive.sha256) {
    throw new Error('Invalid assistant archive.');
  }
  return bytes.toString('utf8');
}

export function component() {
  const payload = bundled();
  return { type: 'assistant-package', payload };
}

export function activate(installed) {
  const payload = bundled();
  if (installed !== payload) throw new Error('Assistant package mismatch.');
  const modules = new Map(Object.entries(JSON.parse(payload)).map(([name, source]) =>
    [new URL(name, import.meta.url).href, source]));
  Module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('./') && context.parentURL) {
        const url = new URL(specifier, context.parentURL).href;
        if (modules.has(url)) return { shortCircuit: true, url };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (modules.has(url)) return { shortCircuit: true, format: 'module', source: modules.get(url) };
      return next(url, context);
    },
  });
}
