// Minimal stdio MCP transport. Never interpret the argument vector as shell text.
import { createInterface } from 'node:readline'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const cli = process.argv[2]
const tool = {
  name: 'browser_cli',
  description: 'Run ' + cli + ' with separate arguments, excluding the executable.',
  inputSchema: {
    type: 'object',
    properties: { args: { type: 'array', items: { type: 'string' } } },
    required: ['args'],
  },
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id == null) continue
  let result = {}
  if (method === 'initialize')
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: cli, version: '1' },
    }
  else if (method === 'tools/list') result = { tools: [tool] }
  else if (method === 'tools/call') {
    try {
      const args = params.arguments.args
      if (!Array.isArray(args) || !args.every((a) => typeof a === 'string'))
        throw Error('Unsupported command or profile override')
      const { stdout, stderr } = await promisify(execFile)(process.env.HOME + '/' + cli, args, {
        timeout: 30000,
        maxBuffer: 4e6,
      })
      result = { content: [{ type: 'text', text: stdout + stderr }] }
    } catch (e) {
      // execFile's message drops stdout and repeats the full command line.
      const text = (e.stdout || '') + (e.stderr || '') || (e.code ? 'CLI failed: ' + e.code : e.message)
      result = { isError: true, content: [{ type: 'text', text }] }
    }
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
