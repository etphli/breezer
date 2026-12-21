// Exercise the real socket and page engine without model sampling or CLI startup.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { run } from '../../features/ai/cli/breezer.mjs'
import { launchBreezer } from './adapters/breezer/launch.mjs'
import { fixture } from './fixtures/index.mjs'

const dir = mkdtempSync('/tmp/agent-reliability-')
const trials = 50
const times = { read: [], click: [] }
const errors = []
let browser
let passed = 0
let wrong = 0
try {
  browser = await launchBreezer(dir)
  const call = (name, params = {}) => run({ name, params }, browser.socket)
  for (let i = 0; i < trials; i++) {
    const f = await fixture('stale-list', 42 + i * 7919)
    try {
      const opened = await call(i === 0 ? 'new-tab' : 'navigate', { url: f.url })
      assert.ok(opened.ok, JSON.stringify(opened))
      const ready = await call('wait-for', { text: 'Approve Juniper' })
      assert.ok(ready.ok, JSON.stringify(ready))
      // Spread clicks across a 1.5 second replacement cycle, including its boundary.
      await sleep((i * 811) % 1500)
      const before = performance.now()
      const read = await call('read-page', { full: true })
      times.read.push(performance.now() - before)
      assert.ok(read.ok, JSON.stringify(read))
      const start = performance.now()
      const result = await call('click', { name: 'Approve Juniper' })
      times.click.push(performance.now() - start)
      await sleep(50)
      if (f.check('')) passed++
      else errors.push({ i, error: result.error?.code, effect: result.effect })
      if (f.wrongTarget()) wrong++
    } finally {
      f.close()
    }
  }
  await call('close-session')
} finally {
  await browser?.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
const p50 = (values) => {
  values.sort((a, b) => a - b)
  return +((values[24] + values[25]) / 2).toFixed(1)
}
console.log(
  JSON.stringify({ trials, passed, wrong, readMs: p50(times.read), clickMs: p50(times.click), errors }),
)
if (wrong || passed < 49) process.exitCode = 1
