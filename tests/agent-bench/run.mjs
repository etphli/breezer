import { summary } from './summary.mjs'
import { parseArgs } from 'node:util'
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, writeFileSync } from 'node:fs'
import { fixture, tasks } from './fixtures/index.mjs'
import { adapter, names } from './adapters/index.mjs'
import { drive, models } from './drivers/index.mjs'
const { values: o } = parseArgs({
  options: {
    ...Object.fromEntries(
      'drivers model adapters tasks reps concurrency seed max-turns timeout suite'
        .split(' ')
        .map((k) => [k, { type: 'string' }]),
    ),
    'dry-run': { type: 'boolean' },
  },
})
const num = (key, d) => {
  const n = Number(o[key] ?? d)
  if (!Number.isSafeInteger(n) || n < 1) throw Error(key)
  return n
}
const suite = o.suite ?? 'local'
if (!['local', 'ardia'].includes(suite)) throw Error(suite)
const app = suite === 'ardia' ? await import('./fixtures/ardia.mjs') : { fixture, tasks }
const queue = [],
  rows = []
function list(key, defaults, valid = defaults) {
  const values = o[key]?.split(',') ?? defaults
  for (const v of values) if (!valid.includes(v)) throw Error(key + ' ' + v)
  return values
}
for (let rep = 1; rep <= num('reps', 1); rep++)
  for (const task of list('tasks', app.tasks))
    for (const name of list('adapters', names, [...names, 'breezer', 'breezer-mcp']))
      for (const driver of list('drivers', ['codex'], Object.keys(models)))
        queue.push({
          driver,
          model: o.model ?? models[driver],
          adapter: name,
          suite,
          task,
          rep,
          seed: num('seed', 42) + rep - 1,
        })
const turns = num('max-turns', 20),
  timeout = num('timeout', suite === 'local' ? 120 : 600),
  workers = num('concurrency', 2)
if (o['dry-run']) {
  console.table(queue)
  process.exit()
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    queue.length = 0
    process.exitCode = 130
  })
const out = import.meta.dirname + '/results/' + new Date().toISOString().replaceAll(':', '-')
mkdirSync(out, { recursive: true })
console.log(out)
async function worker() {
  while (queue.length) {
    const r = queue.shift(),
      dir = mkdtempSync('/tmp/agent-bench-'),
      tool = adapter(r.adapter)
    Object.assign(r, {
      success: false,
      errors: [],
      calls: 0,
      snapshots: 0,
      bytes: 0,
      results: [],
      turnCap: turns,
      timeout,
    })
    let f
    try {
      mkdirSync(dir + '/work', { mode: 0o700 })
      f = await app.fixture(r.task, r.seed)
      r.timeout = Math.min(timeout, f.deadline ?? timeout)
      const a = await tool.start(dir + '/work')
      const answer = await drive(
        r,
        a,
        'Open ' + f.url + ' and complete this task. ' + f.instruction,
        dir,
        turns,
        r.timeout,
      )
      r.success = !!(await f.check(answer)) && r.completed
      if (!r.success && r.completed) r.errors.push('checker failed')
    } catch (e) {
      r.errors.push(e.message)
    } finally {
      await tool.stop().catch((e) => r.errors.push(e.message))
      try {
        await f?.close()
      } catch (e) {
        r.errors.push(e.message)
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      } catch (e) {
        r.errors.push('Cleanup failed: ' + e.message)
        process.exitCode = 1
      }
    }
    if (r.input != null) r.tokens = r.input + r.output + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0)
    rows.push(r)
    appendFileSync(out + '/runs.jsonl', JSON.stringify(r) + '\n')
    console.log(r.driver, r.adapter, r.task, r.success, r.calls, r.errors.at(-1)?.slice(0, 220))
    writeFileSync(out + '/summary.md', summary(rows))
  }
}
await Promise.all(Array.from({ length: workers }, worker))
