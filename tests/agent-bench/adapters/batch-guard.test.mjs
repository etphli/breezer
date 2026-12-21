import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { test } from 'node:test'
import { prepareBatch } from './batch-guard.mjs'
import { adapter } from './index.mjs'

for (const cli of ['agent-browser', 'ardia']) {
  const ardia = cli === 'ardia'
  const encode = (rows) => (ardia ? rows.map((row) => JSON.stringify(row)).join('\n') : JSON.stringify(rows))
  test(cli + ' validates all steps before dispatch', () => {
    for (const row of [
      ['batch', 'snapshot'],
      ['script', 'x'],
      ['connect'],
      ['run-code'],
      ['daemon'],
      ['open', '--profile=other'],
      ['tab', 'new', '--session', 'other'],
      ['open', '-s=other'],
      ['open', '--cdp', '9222'],
      ['open', 'file:///etc/passwd'],
      ['read', '--out', '../escape'],
      ['snapshot', '--filename=escape'],
      ['upload', '@e1', '/etc/passwd'],
      ['screenshot', 'escape'],
      ['eval', '--stdin'],
      ['click', null],
      ['snapshot\nscript'],
      [],
      'script',
    ]) {
      assert.throws(() => prepareBatch(cli, ['batch'], () => encode([['snapshot'], row])))
      assert.throws(() => prepareBatch(cli, ['batch', 'snapshot', JSON.stringify(row)]))
    }
    for (const arg of [
      '--session=x',
      'open "--profile" abc',
      'batch "script x"',
      'fill "unclosed',
      '--out',
      'snapshot\nscript x',
      'open " --profile=x"',
    ]) {
      assert.throws(() => prepareBatch(cli, ['batch', arg]))
    }
    for (const input of ['', '[]', '{']) assert.throws(() => prepareBatch(cli, ['batch'], () => input))
  })

  test(cli + ' preserves quoted arguments', () => {
    const rows = [
      ['fill', '#name', 'one two'],
      ['snapshot', '-i'],
    ]
    assert.deepEqual(
      prepareBatch(cli, ['batch', 'fill #name "one two"', 'snapshot -i']),
      prepareBatch(cli, ['batch'], () => encode(rows)),
    )
  })

  test(cli + ' runs native batches in one disposable session', async () => {
    const dir = mkdtempSync('/tmp/bench-batch-')
    const tool = adapter(ardia ? 'ardia-cli' : cli)
    try {
      const { env } = await tool.start(dir)
      const run = (args, input = '') =>
        spawnSync(dir + '/' + cli, [...(ardia ? ['browse'] : []), ...args], {
          cwd: dir,
          env,
          encoding: 'utf8',
          input,
          timeout: 20000,
        })
      assert.equal(run(['--profile=other', 'batch', 'snapshot']).status, 2)
      assert.equal(run(['batch', '--out', '../escape', 'snapshot']).status, 2)
      assert.equal(run(['batch', 'snapshot', 'batch click']).status, 2)
      const first = run([
        'batch',
        '--bail',
        'open about:blank',
        'eval \'document.title = "batch-ok"\'',
        'get title',
      ])
      assert.equal(first.status, 0, first.stdout + first.stderr)
      const denied = run(['batch', 'eval \'document.title = "changed"\'', 'open --profile=other'])
      assert.equal(denied.status, 2)
      assert.equal(run(['--json', 'batch'], encode([['script', 'x']])).status, 2)
      const second = run(
        ['batch'],
        encode([
          ['get', 'title'],
          ['snapshot', '-i'],
        ]),
      )
      assert.equal(second.status, 0, second.stdout + second.stderr)
      assert.match(second.stdout, /batch-ok/)
    } finally {
      await tool.stop()
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}
