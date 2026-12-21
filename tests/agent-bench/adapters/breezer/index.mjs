// Breezer adapter: disposable Chromium with the unpacked Breezer AI extension,
// the real bridge host and the real `breezer` CLI (see launch.mjs).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBreezer } from './launch.mjs'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'"

export default function breezer(mcp = false) {
  let browser
  return {
    async start(dir) {
      browser = await launchBreezer(dir)
      // Restrict batch files and screenshot destinations even when the driver
      // supplies an absolute path. Keep the browser profile outside the allowlist.
      const captures = dir + '/captures'
      mkdirSync(captures, { mode: 0o700 })
      const sessionDir = dirname(browser.socket)
      const args = [
        process.execPath,
        '--permission',
        '--allow-fs-read=' + root + 'features/ai/cli',
        '--allow-fs-read=' + root + 'features/ai/host/agent-commands.mjs',
        '--allow-fs-read=' + sessionDir,
        '--allow-fs-write=' + sessionDir,
        '--allow-fs-write=' + captures,
        root + 'features/ai/cli/breezer.mjs',
      ]
      const env = {
        HOME: dir,
        TMPDIR: captures,
        PATH: dir + ':' + process.env.PATH,
        BREEZER_AGENT_SOCKET: browser.socket,
      }
      writeFileSync(
        dir + '/breezer',
        `#!/bin/sh\nexec /usr/bin/env -i ${Object.entries(env)
          .map(([k, v]) => k + '=' + quote(v))
          .join(' ')} ${args.map(quote).join(' ')} "$@"\n`,
        { mode: 0o700 },
      )
      if (mcp)
        return {
          env,
          mcpConfig: { command: dir + '/breezer', args: ['mcp'], env },
          allowedTools: ['mcp__browser'],
          systemPromptAppend:
            'Start with new-tab. Use batch for known steps. Each action returns changes. Use get-page-text for static content.',
        }
      const skill = readFileSync(
        root + 'features/ai/cli/skills/control-breezer-browser/SKILL.md',
        'utf8',
      ).replace(/^---[\s\S]*?---\n/, '')
      return { env, cli: 'breezer', allowedTools: ['Bash(breezer:*)'], systemPromptAppend: skill }
    },
    async stop() {
      await browser?.close()
    },
  }
}
