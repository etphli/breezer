// Tabs expose addresses, not request methods. Only accept known public reading
// routes, never arbitrary endpoints with apparent "safe" names.
const routes = new Map([
  ['en.wikipedia.org', /^\/wiki\/[A-Za-z][A-Za-z0-9_()-]*$/],
  ['developer.mozilla.org', /^\/en-US\/docs\/(?:Web|Learn_web_development)(?:\/[A-Za-z0-9_-]+)*\/?$/],
  ['docs.python.org', /^\/3\/(?:library|tutorial|reference|howto)\/(?:[a-z0-9_-]+\.html)?$/],
  ['web.dev', /^\/(?:learn|articles|blog)(?:\/[a-z0-9-]+)*\/?$/],
]);
const sensitive = /password|secret|token|session|credential|api[_-]?key|oauth|reset|verify|sign[_-]?(in|out|up)|log[_-]?(in|out)|checkout|payment|purchase|billing|subscribe|delete|confirm|transfer/i;

export function readingAddress(value) {
  if (typeof value !== 'string' || value.length > 240 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (value !== 'https://' + url.hostname + url.pathname || !routes.get(url.hostname)?.test(url.pathname)) return null;
  if (sensitive.test(url.pathname) || /[a-zA-Z0-9]{24}|\d{7}/.test(url.pathname)) return null;
  return value;
}

export function workflowCsv(steps) {
  const rows = steps.map((address, index) => {
    if (!readingAddress(address)) throw new Error('Unsupported address');
    return [index + 1, address];
  });
  return [['Step', 'Address'], ...rows].map(row => row.join(',') + '\r\n').join('');
}
