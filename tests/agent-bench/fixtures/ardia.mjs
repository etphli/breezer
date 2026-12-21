import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { randomInt } from 'node:crypto'
const cwd = import.meta.dirname + '/../.cache/ardia/plugins/cli/bench'
export const tasks = ['calendar', 'research', 'booking', 'shop', 'multitab', 'news', 'triage', 'compare']
export async function fixture(id) {
  const task = JSON.parse(readFileSync(cwd + '/tasks.json')).tasks.find((t) => t.id === id)
  if (!tasks.includes(id)) throw Error(id)
  const offset = randomInt(1000, 37000)
  const url = (s) => s.replace(/127\.0\.0\.1:(\d+)/g, (_, p) => '127.0.0.1:' + (Number(p) + offset))
  const child = spawn('python3', ['-I', 'tasks/' + id + '/server.py'], {
    cwd,
    env: { ...process.env, BENCH_PORT_OFFSET: String(offset) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exit = once(child, 'exit')
  const close = async () => {
    child.kill()
    await exit
  }
  try {
    await Promise.race([
      once(child.stdout, 'data'),
      exit.then(() => {
        throw Error('Ardia server exited')
      }),
    ])
    const state = async () => (await fetch(url(task.check.url))).json()
    const baseline = await state()
    const check = async () => {
      const final = await state()
      return final.pass === true && final.reset_at_ms === baseline.reset_at_ms
    }
    if (baseline.pass) throw Error('Dirty Ardia fixture')
    return {
      offset,
      deadline: task.deadline_s,
      url: url(task.start_url),
      instruction: url(task.prompt) + ' Other available pages: ' + task.extra_urls.map(url).join(' '),
      check,
      close,
    }
  } catch (e) {
    await close()
    throw e
  }
}
