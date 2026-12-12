#!/usr/bin/env node
// Run from the checkout; results and visual evidence stay outside the repository.
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from '../tests/ai/node_modules/playwright/index.mjs';
import { seed, installFixture } from '../tests/ai/workspace-browser-fixture.mjs';
import { installFixture as settingsFixture } from '../tests/ai/settings-browser-fixture.mjs';
const out = process.argv[2];
if (!out) throw new Error('Usage: node script/benchmark_workspace_browser.mjs /tmp/evidence-directory');
await mkdir(out, { recursive: true });
const root = resolve('features/ai/extension');
const server = createServer(async (req, res) => {
  try {
    const file = resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
    if (!file.startsWith(root + '/')) throw new Error('Outside root');
    res.setHeader('Content-Type', ({'.js':'text/javascript','.html':'text/html','.css':'text/css'})[extname(file)] || 'application/octet-stream');
    res.end(await readFile(process.env.WORKSPACE_BENCH_SOURCE && file.endsWith('/workspace.js') ? process.env.WORKSPACE_BENCH_SOURCE : process.env.SETTINGS_BENCH_SOURCE && file.endsWith('/settings-nav.js') ? process.env.SETTINGS_BENCH_SOURCE : file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info'] });
const base = `http://127.0.0.1:${server.address().port}`;
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length / 2)];
const results = [];
const full = process.argv.includes('--full');
const rounds = full ? 5 : 3, events = full ? 20 : 5;
try {
  for (const count of process.env.SETTINGS_ONLY ? [] : [50, 200, 500]) {
    const runs = [];
    for (let rep = 0; rep < rounds; rep++) {
      const page = await browser.newPage({ viewport: { width: 240, height: 820 }, reducedMotion: 'reduce' });
      const data = seed();
      data.tabs = Array.from({length:count}, (_,i)=>({id:i+1,index:i,windowId:7,active:i===0,pinned:false,status:'complete',title:`Document ${i}`,url:`https://example.com/${i}`}));
      data.local['workspace.v1'].spaces.forEach(s=>s.pinned=[]);
      data.local['workspace.v1'].favorites=[];
      data.local['workspace.members.v1'].tabs=Object.fromEntries(data.tabs.map(t=>[t.id,{s:t.id<=count*.8?'space-work':'space-personal',u:t.url,k:'S1'}]));
      await page.addInitScript(installFixture, { seed:data, bridge:true });
      await page.addInitScript(() => {
        window.costs = []; window.writes = 0;
        const frame = window.requestAnimationFrame;
        window.requestAnimationFrame = cb => frame.call(window, t => { const start=performance.now(); cb(t); window.costs.push(performance.now()-start); });
        for (const area of ['local','session']) {
          const set=chrome.storage[area].set;
          chrome.storage[area].set=async values=>{window.writes++; return set(values);};
        }
      });
      await page.goto(base + '/workspace.html#/sidebar?w=7');
      await page.waitForFunction(n => document.querySelectorAll('#today > .row').length===Math.ceil(n*.8), count);
      const load = await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); return performance.now();});
      await page.waitForTimeout(200);
      const metrics = await page.evaluate(async events => {
        const startWrites=window.writes;
        const event = async (name,...args) => {
          window.costs=[];
          const start=performance.now();
          for (const fn of fx.listeners[name]) fn(...args);
          const sync=performance.now()-start;
          if(name==='tabs.onMoved') await new Promise(r=>setTimeout(r,60));
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          return {cpu:sync+window.costs.reduce((a,b)=>a+b,0),paint:performance.now()-start};
        };
        const updates=[], activations=[], moves=[];
        for(let i=0;i<events;i++) {
          const tab=fx.tabs[2]; tab.status=i%2?'complete':'loading';
          updates.push(await event('tabs.onUpdated',tab.id,{status:tab.status},structuredClone(tab)));
          activations.push(await event('tabs.onActivated',{tabId:i%2?1:2,windowId:7}));
          moves.push(await event('tabs.onMoved',3,{windowId:7,fromIndex:2,toIndex:3}));
        }
        return { updates,activations,moves,heap:performance.memory.usedJSHeapSize,writes:window.writes-startWrites };
      }, events);
      runs.push({loadMs:load,heapBytes:metrics.heap,writes:metrics.writes,...Object.fromEntries(['updates','activations','moves'].flatMap(k=>[['CpuMs','cpu'],['PaintMs','paint']].map(([label,key])=>[k+label,median(metrics[k].map(v=>v[key]))])))});
      await page.close();
    }
    results.push({tabs:count,rounds,events,...Object.fromEntries(Object.keys(runs[0]).map(key=>[key,median(runs.map(r=>r[key]))]))});
  }
  for(const mode of ['light','dark']) {
    const page=await browser.newPage({viewport:{width:240,height:820},colorScheme:mode,reducedMotion:'reduce'});
    await page.addInitScript(installFixture,{seed:seed(),bridge:true});
    await page.goto(base+'/workspace.html#/sidebar?w=7');
    await page.locator('#today > .row').first().waitFor(); await page.evaluate(() => document.fonts.ready);
    await page.screenshot({animations:'disabled',path:resolve(out,`sidebar-${mode}.png`)});
    await page.close();
    const settings=await browser.newPage({viewport:{width:1280,height:900},colorScheme:mode,reducedMotion:'reduce'});
    await settings.addInitScript(settingsFixture,{colorMode:mode,theme:'mint',browserPreferences:true});
    await settings.goto(base+'/workspace.html#/settings/general');
    await settings.locator('#settings-search').waitFor(); await settings.evaluate(() => document.fonts.ready);
    await settings.screenshot({animations:'disabled',path:resolve(out,`settings-${mode}.png`)});
    const search=await settings.evaluate(()=>{
      const input=document.querySelector('#settings-search'), costs=[];
      for(let i=0;i<100;i++) { input.value=i%2?'tab':'theme'; const start=performance.now(); input.dispatchEvent(new Event('input',{bubbles:true})); costs.push(performance.now()-start); }
      return costs.sort((a,b)=>a-b)[50];
    });
    results.push({settings:mode,searchCpuMs:search});
    await settings.close();
  }
  await writeFile(resolve(out,'metrics.json'),JSON.stringify(results,null,2)+'\n');
  console.log(JSON.stringify(results,null,2));
} finally { await browser.close(); await new Promise(r=>server.close(r)); }
