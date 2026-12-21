import { sandbox } from './guard.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import breezer from './breezer/index.mjs'
const run = promisify(execFile)
const cache = import.meta.dirname + '/../.cache'
export const names = [
  'playwright-mcp',
  'playwright-cli',
  'agent-browser',
  'chrome-devtools',
  'browser-use',
  'ardia-cli',
  'ardia-mcp',
]
export function adapter(name) {
  if (name === 'breezer' || name === 'breezer-mcp') return breezer(name === 'breezer-mcp')
  let context, cleanup
  return {
    async start(dir) {
      const bin = cache + '/node_modules/.bin/'
      const id = 'b' + randomUUID().slice(0, 8)
      const env = {
        HOME: dir,
        TMPDIR: dir,
        PATH: dir + ':' + process.env.PATH,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || cache + '/browsers',
      }
      process.env.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH
      const { chromium } = await import(cache + '/node_modules/playwright/index.mjs')
      const exe = chromium.executablePath()
      const skill = name === 'ardia-mcp' ? 'ardia-cli' : name
      let systemPromptAppend =
        name === 'playwright-mcp'
          ? 'Use the browser MCP tool descriptions.'
          : readFileSync(import.meta.dirname + '/' + skill + '/SKILL.md', 'utf8')
      let cli,
        command,
        args = []
      if (name.startsWith('ardia') || name === 'browser-use') {
        context = await chromium.launchPersistentContext(dir + '/profile', {
          channel: 'chromium',
          env,
          args: ['--remote-debugging-port=0'],
        })
        const port = readFileSync(dir + '/profile/DevToolsActivePort', 'utf8').split('\n')[0]
        if (name === 'browser-use') {
          command = cache + '/venv/bin/browser-use'
          args = ['--mcp']
          Object.assign(env, {
            BU_NAME: id,
            BU_CDP_URL: 'http://127.0.0.1:' + port,
            BH_IDLE_TIMEOUT: '90',
            BROWSER_USE_NO_UPDATE_CHECK: '1',
            ANONYMIZED_TELEMETRY: 'false',
          })
          systemPromptAppend +=
            '\nUse browser_exec with the supplied local session only. Never use cloud, login, feedback or AI helpers.'
        } else {
          command = cache + '/dist/ardia'
          args = ['--data-dir', dir, '--port', port, '--session', id]
          if (name === 'ardia-cli') {
            cli = 'ardia'
            args.push('browse')
          } else args.push('mcp')
        }
        if (name === 'browser-use') ({ command, args } = sandbox(dir, command, args))
      } else if (name === 'playwright-mcp') {
        command = bin + name
        args = ['--headless', '--isolated', '--executable-path', exe]
      } else if (name === 'chrome-devtools') {
        command = bin + 'chrome-devtools-mcp'
        args = [
          '--headless',
          '--isolated',
          '--executablePath',
          exe,
          '--no-usage-statistics',
          '--no-performance-crux',
        ]
      } else if (name === 'agent-browser') {
        cli = name
        command = bin + name
        Object.assign(env, {
          AGENT_BROWSER_EXECUTABLE_PATH: exe,
          AGENT_BROWSER_SESSION: id,
          AGENT_BROWSER_SOCKET_DIR: dir,
          AGENT_BROWSER_DISABLE_TELEMETRY: '1',
        })
      } else if (name === 'playwright-cli') {
        cli = name
        command = bin + name
        env.PLAYWRIGHT_CLI_SESSION = id
        mkdirSync(dir + '/.playwright')
        writeFileSync(
          dir + '/.playwright/cli.config.json',
          JSON.stringify({
            browser: { browserName: 'chromium', launchOptions: { headless: true, executablePath: exe } },
            outputMode: 'stdout',
          }),
        )
      } else throw Error(name)
      if (cli) {
        // A private wrapper pins daemon configuration even in a login shell.
        const prefix = cli === 'ardia' ? '[ "$1" = browse ] || exit 2; shift' : ''
        const file = dir + '/' + cli
        const guard = `for arg in "$@"; do
 case "$arg" in
 --profile*|--user-data-dir*|--cdp*|--headed*|--auto-connect*|--config*|--port*|--ws*|--data-dir*|--session*|--executable-path*|--extension*|--provider*|--browser*|-s=*|connect|attach|install|kill-all|close-all|run-code*|repl|script|batch|daemon|open-extension) echo 'Unsupported benchmark command' >&2; exit 2;;
 esac
done`
        const clean =
          '/usr/bin/env -i ' +
          Object.entries(env)
            .map(([k, v]) => k + '=' + quote(v))
            .join(' ')
        const pinned = [command, ...args].map(quote).join(' ')
        let batch = ''
        if (cli === 'agent-browser' || cli === 'ardia') {
          const helper = [
            process.execPath,
            import.meta.dirname + '/batch-guard.mjs',
            cli,
            String(args.length),
          ]
            .map(quote)
            .join(' ')
          batch = `if [ "$1" = batch ] || { [ "$1" = --json ] && [ "$2" = batch ]; }; then
  exec ${clean} ${helper} ${pinned} "$@"
fi`
          systemPromptAppend +=
            '\nOptional batch syntax for page actions: ' +
            (cli === 'ardia' ? 'ardia browse' : cli) +
            ' batch --bail "snapshot -i" "get title" (one command per argument). No file operations or session options in batches.'
        }
        writeFileSync(file, `#!/bin/sh\n${prefix}\n${batch}\n${guard}\nexec ${clean} ${pinned} "$@"\n`, {
          mode: 0o700,
        })
        cleanup = () =>
          run(file, cli === 'ardia' ? ['browse', 'close'] : ['close'], {
            cwd: dir,
            env,
            timeout: 5000,
          }).catch(() => {})
        return { env, cli, allowedTools: ['Bash(' + cli + ':*)'], systemPromptAppend }
      }
      const disabledTools =
        {
          'playwright-mcp': ['browser_run_code_unsafe'],
          'browser-use': ['browser_feedback', 'browser_login'],
        }[name] ?? []
      // Explicitly discard credentials inherited from either driver.
      return {
        env,
        disabledTools,
        allowedTools: ['mcp__browser'],
        systemPromptAppend,
        mcpConfig: {
          command: '/usr/bin/env',
          args: ['-i', ...Object.entries(env).map(([key, value]) => key + '=' + value), command, ...args],
          env,
        },
      }
    },
    async stop() {
      await cleanup?.()
      await context?.close()
    },
  }
}
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
