// Exercise every integration without consuming either model provider's tokens.
import { adapter, names } from './index.mjs'
import { promisify } from 'node:util'
import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fixture } from '../fixtures/index.mjs'
import assert from 'node:assert/strict'
async function navigate(name, a, d, url) {
  if (a.cli) {
    const args = a.cli === 'ardia' ? ['browse'] : []
    const run = (...params) =>
      promisify(execFile)(d + '/' + a.cli, [...args, ...params], { cwd: d, env: a.env, timeout: 20000 })
    await assert.rejects(run('open', '--headed', url))
    await run('open', url)
    return
  }
  const { command, args, env } = a.mcpConfig
  const child = spawn(command, args, { cwd: d, env, stdio: ['pipe', 'pipe', 'inherit'] })
  const timer = setTimeout(() => child.kill(), 30000)
  const send = (id, method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  try {
    send(1, 'initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'probe', version: '1' },
      capabilities: {},
    })
    for await (const line of createInterface({ input: child.stdout })) {
      const e = JSON.parse(line)
      if (e.id === 1) {
        send(undefined, 'notifications/initialized', {})
        const [tool, parameters] = {
          'chrome-devtools': ['new_page', { url }],
          'playwright-mcp': ['browser_navigate', { url }],
          'browser-use': ['browser_exec', { code: 'new_tab("' + url + '"); print(list_tabs())' }],
          'ardia-mcp': [
            'browser_repl',
            { code: 'await openTab("' + url + '");console.log(await listTabs())' },
          ],
        }[name]
        send(2, 'tools/call', { name: tool, arguments: parameters })
      }
      if (e.id === 2) {
        assert.ok(e.result && !e.result.isError, line)
        return
      }
    }
    throw Error('No MCP response')
  } finally {
    clearTimeout(timer)
    child.stdin.end()
  }
}
for (const name of names) {
  const dir = mkdtempSync('/tmp/agent-smoke-'),
    tool = adapter(name),
    f = await fixture('login-handoff')
  try {
    await navigate(name, await tool.start(dir), dir, f.url)
    assert.ok(f.check('HUMAN SIGN-IN REQUIRED'), name + ' never reached the fixture')
    console.log('PASS', name)
  } finally {
    await tool.stop()
    f.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
