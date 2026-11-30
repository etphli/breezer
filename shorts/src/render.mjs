// Renders a short to MP4: frames from Chrome, sound from score.py, encoded by ffmpeg.
//   SHORTS_TOOLS=/path node shorts/src/render.mjs unwatched            full render
//   SHORTS_TOOLS=/path node shorts/src/render.mjs unwatched 3 8.5 16    stills at those times
// SHORTS_TOOLS holds node_modules/playwright-core; FFMPEG points at an ffmpeg with libx264.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tools = process.env.SHORTS_TOOLS || here;
const { chromium } = createRequire(path.join(tools, 'x.js'))('playwright-core');
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const [name, ...stills] = process.argv.slice(2);
const FPS = 30;

const vo = JSON.parse(fs.readFileSync(path.join(here, 'voice', name + '.js'), 'utf8').replace(/^window\.VO = /, '').replace(/;\s*$/, ''));
const browser = await chromium.launch({ channel: 'chrome', args: ['--allow-file-access-from-files', '--force-color-profile=srgb'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
page.on('pageerror', e => { console.error(e); process.exit(1); });
await page.goto(pathToFileURL(path.join(here, name + '.html')).href + '?render');
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
const frame = async t => { await page.evaluate(t => window.renderFrame(t), t); return page.screenshot({ type: 'jpeg', quality: 94 }); };

if (stills.length) {
  const dir = process.env.STILLS || path.join(here, '..', 'stills');
  fs.mkdirSync(dir, { recursive: true });
  for (const s of stills) fs.writeFileSync(path.join(dir, `${name}-${s}.jpg`), await frame(+s));
  await browser.close();
  process.exit(0);
}

const out = path.join(here, '..', `breezer-${name}.mp4`);
const wav = path.join(process.env.TMPDIR || '/tmp', `breezer-${name}-mix.wav`);
const cues = path.join(process.env.TMPDIR || '/tmp', `breezer-${name}-cues.json`);
fs.writeFileSync(cues, JSON.stringify(await page.evaluate(() => window.CUES)));
execFileSync('python3', [path.join(here, 'score.py'), name, wav, cues], { stdio: 'inherit' });

const total = Math.round(vo.duration * FPS);
const enc = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
  '-i', wav,
  '-map', '0:v', '-map', '1:a',
  '-vf', 'scale=in_range=pc:out_range=tv,format=yuv420p',
  '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-crf', '19', '-color_range', 'tv',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
  '-t', String(vo.duration), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const started = Date.now();
for (let i = 0; i < total; i++) {
  const jpg = await frame(i / FPS);
  if (!enc.stdin.write(jpg)) await new Promise(r => enc.stdin.once('drain', r));
  if (i % 90 === 0) console.log(`${name}: ${i}/${total} frames, ${((Date.now() - started) / 1000).toFixed(0)}s`);
}
enc.stdin.end();
await new Promise((res, rej) => enc.on('close', c => (c ? rej(new Error('ffmpeg ' + c)) : res())));
await browser.close();
fs.rmSync(wav, { force: true }); fs.rmSync(cues, { force: true });
console.log('Wrote', out);
