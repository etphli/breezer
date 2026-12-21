import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

test('CLI errors keep stdout and stderr without echoing sensitive arguments', (t) => {
  const dir = mkdtempSync(tmpdir() + '/bridge-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(dir + '/demo', '#!/bin/sh\necho "code=stale_ref"\necho "read again" >&2\nexit 1\n', {
    mode: 0o700,
  })
  const input =
    JSON.stringify({ id: 1, method: 'tools/call', params: { arguments: { args: ['private'] } } }) + '\n'
  const { result } = JSON.parse(
    execFileSync(process.execPath, [import.meta.dirname + '/cli-bridge.mjs', 'demo'], {
      input,
      env: { HOME: dir },
    }),
  )
  assert.equal(result.isError, true)
  assert.equal(result.content[0].text, 'code=stale_ref\nread again\n')
})
