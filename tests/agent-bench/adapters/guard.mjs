import { dirname } from 'node:path'
import { realpathSync } from 'node:fs'
// browser-use executes Python. It attaches over
// loopback to Chromium already launched by the runner outside this sandbox.
export function sandbox(dir, command, args) {
  if (process.platform !== 'darwin') throw Error('browser-use requires the macOS helper sandbox')
  const policy = `(version 1)
 (allow default)
 (deny file-write*)
 (allow file-write* (subpath "${realpathSync(dir)}") (literal "/dev/null"))
 (deny file-read* (subpath "${dirname(realpathSync(dir))}/codex")
 ${['.codex', '.claude', 'Library', '.ssh', '.aws', '.config'].map((p) => '(subpath ' + JSON.stringify(process.env.HOME + '/' + p) + ')').join('\n')})
 (deny network-outbound (remote ip "*:*"))
 (allow network-outbound (remote ip "localhost:*"))`
  return { command: '/usr/bin/sandbox-exec', args: ['-p', policy, command, ...args] }
}
