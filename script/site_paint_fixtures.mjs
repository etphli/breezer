// Shared loopback pages for the Playwright and native desktop runners.
import { readFile } from 'node:fs/promises';

export const fixtures = {
  article: '<article><h1>Field notes</h1>' + '<p>On the last ferry the sky turned amber and the harbour fell quiet.</p>'.repeat(100) + '</article>',
  gallery: '<main style="display:grid;grid-template-columns:repeat(4,1fr)">' +
    Array.from({length: 12}, (_, i) => `<img width="240" height="150" src="/photo/${i}">`).join('') + '</main>',
  table: '<table>' + Array.from({length: 1000}, (_, i) =>
    `<tr><td>Order ${i}</td><td>In transit</td><td>${i * 17}</td><td>December</td></tr>`).join('') + '</table>',
  list: `<main></main><script>
    const entries = Array.from({length: 500}, (_, i) => (i * 133) % 503);
    document.querySelector('main').innerHTML = entries.sort((a,b) => a-b)
      .map(n => '<section><b>Record ' + n + '</b> · Ready for review</section>').join('');
  </script>`,
};
export async function sitePaintHandler() {
  const photos = await Promise.all(['coast', 'fjord', 'amber'].map(name =>
    readFile(new URL('../site/shots/' + name + '.webp', import.meta.url))));
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const [, kind, index] = req.url.split('/');
    if (kind === 'photo') {
      res.setHeader('Content-Type', 'image/webp');
      res.end(photos[Number(index) % photos.length]);
      return true;
    }
    if (Object.hasOwn(fixtures, kind)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Page fixture</title>' + fixtures[kind]);
      return true;
    }
    return false;
  };
}
