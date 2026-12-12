// A single public cache key. Neither the installed commit nor any user data
// is needed to serve recent ancestors of the latest stable tag.
export async function releaseSnapshot(fetcher = fetch) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Breezer-Updater' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const signal = AbortSignal.timeout(8000);
  async function read(path) {
    const response = await fetcher(`https://api.github.com/repos/etphli/breezer/${path}`, {
      headers, signal, redirect: 'error',
    });
    if (!response.ok) throw Error('GitHub unavailable');
    return response.json();
  }
  const { tag_name, draft, prerelease, assets } = await read('releases/latest');
  if (draft || prerelease || !/^v\d+\.\d+\.\d+$/.test(tag_name)) throw Error('No stable release');
  const name = `Breezer-${tag_name}-arm64.dmg`;
  const asset = assets.find(item => item.name === name && item.state === 'uploaded');
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error('Incomplete release');
  const history = await read(`commits?sha=${tag_name}&per_page=100`);
  const { size, digest, browser_download_url } = asset;
  return { tag_name, assets: [{ name, size, digest, browser_download_url }], commits: history.map(item => item.sha) };
}

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') return response.status(405).end();
  if (request.url.includes('?')) return response.status(400).end();
  try {
    const snapshot = await releaseSnapshot();
    response.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=300');
    response.status(200).json(snapshot);
  } catch {
    response.status(503).end();
  }
}
