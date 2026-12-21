import test from 'node:test'
import assert from 'node:assert/strict'
import { drivers } from './index.mjs'
import { summary } from '../summary.mjs'
function replay(driver, events) {
  const errors = [],
    calls = [],
    results = [],
    state = {},
    r = { model: 'example', errors }
  const context = {
    state,
    r,
    a: {},
    call: (...args) => calls.push(args),
    result: (...args) => results.push(args),
    fail: (e) => errors.push(e),
  }
  for (const event of events) drivers[driver].event(event, context)
  return { r, calls, results, state, errors }
}
const init = {
  subtype: 'init',
  model: 'example',
  tools: ['mcp__browser__navigate'],
  mcp_servers: [{ name: 'browser', status: 'connected' }],
  skills: [],
  plugins: [],
  slash_commands: [],
}
test('Claude rejects external plugins, unrelated tools, skills and missing server', () => {
  for (const patch of [
    { plugins: [{ path: '/other' }] },
    { tools: ['WebSearch'] },
    { skills: ['custom'] },
    { mcp_servers: [] },
  ])
    assert.deepEqual(replay('claude', [{ ...init, ...patch }]).errors, ['unexpected init'])
})
test('Claude keeps assistant/tool pairs and terminal usage', () => {
  const { r, calls, results, state, errors } = replay('claude', [
    init,
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'x', name: 'mcp__browser__navigate' }] },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } },
    {
      type: 'result',
      result: 'done',
      subtype: 'success',
      usage: { input_tokens: 3, output_tokens: 4 },
      total_cost_usd: 0.1,
      num_turns: 2,
    },
  ])
  assert.deepEqual(errors, [])
  assert.equal(calls[0][0], results[0][0])
  assert.equal(r.cost, 0.1)
  assert.equal(r.turns, 2)
  assert.equal(state.answer, 'done')
  assert.ok(state.done)
})
test('Codex counts one call across started and completed and splits cached input', () => {
  const item = { type: 'mcp_tool_call', server: 'browser', tool: 'browser_cli', id: '1' }
  const { r, calls, results, state } = replay('codex', [
    { type: 'item.started', item },
    { type: 'item.completed', item: { ...item, result: { content: 'ok' } } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 70, output_tokens: 7 } },
  ])
  assert.equal(calls.length, 1)
  assert.equal(results.length, 1)
  assert.equal(r.input, 30)
  assert.equal(r.cost, null)
  assert.equal(state.answer, 'done')
  assert.ok(state.done)
})
test('summary groups by driver and shows unavailable cost', () => {
  const md = summary(
    [1, 2, 12].map((calls) => ({
      driver: 'codex',
      model: 'test',
      adapter: 'demo',
      task: 'test',
      calls,
      cost: null,
      success: calls === 1,
    })),
  )
  assert.match(md, /codex test/)
  assert.match(md, /1\/3\|33%\|2.0 \/ 5.0\|—\|—/)
})
