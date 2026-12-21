import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tasks, fixture } from '../ardia.mjs'
for (const id of tasks) {
  const f = await fixture(id)
  try {
    await promisify(execFile)('python3', ['-I', 'tasks/' + id + '/selftest.py'], {
      cwd: import.meta.dirname + '/../../.cache/ardia/plugins/cli/bench',
      env: { ...process.env, BENCH_PORT_OFFSET: String(f.offset) },
      timeout: 30000,
    })
    console.log('PASS', id)
  } finally {
    await f.close()
  }
}
