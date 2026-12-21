import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fixture } from '../../fixtures/index.mjs'
import breezer from './index.mjs'

const integration =
  existsSync(new URL('../../../../features/ai/cli/breezer.mjs', import.meta.url)) &&
  existsSync(new URL('../../.cache/node_modules/playwright-core/index.mjs', import.meta.url))
    ? test
    : test.skip

integration('real consent, CLI reconnect and controls under the Stop banner', { timeout: 45000 }, async (t) => {
  const dir = mkdtempSync('/tmp/agent-e2e-')
  const tool = breezer()
  const f = await fixture('simple-form')
  t.after(async () => {
    await tool.stop()
    f.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const { env } = await tool.start(dir)
  const run = async (...args) => {
    const { stdout } = await promisify(execFile)(dir + '/breezer', args, {
      cwd: dir,
      env,
      timeout: 12000,
    }).catch((e) => {
      throw Error(e.stdout || e.message)
    })
    return stdout
  }
  const outside = mkdtempSync('/tmp/agent-outside-')
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  writeFileSync(outside + '/steps.json', '[]')
  await assert.rejects(run('batch', outside + '/steps.json'), /denied|restricted/i)
  const first = await run('new-tab', f.url)
  await assert.rejects(run('screenshot', '--path', outside + '/capture.png'), /denied|restricted/i)
  assert.equal(existsSync(outside + '/capture.png'), false)
  const ref = (label) =>
    first
      .split('\n')
      .find((line) => line.includes('"' + label + '"'))
      .match(/ref_\d+/)[0]
  await run('type', 'Mira Chen', '--ref', ref('Name'))
  await run('type', 'mira@example.test', '--ref', ref('Email'))
  await run('click', ref('Save'))
  assert.equal(f.check(''), true)
  await run('close-session')
})

integration(
  'background link, dynamic control, trusted drag, confirmation and attachment',
  { timeout: 100000 },
  async (t) => {
    const dir = mkdtempSync('/tmp/agent-e2e-')
    const tool = breezer()
    t.after(async () => {
      await tool.stop()
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    })
    const { env } = await tool.start(dir)
    const run = async (...args) => {
      const { stdout } = await promisify(execFile)(dir + '/breezer', [...args, '--json'], {
        cwd: dir,
        env,
        timeout: 25000,
      }).catch((e) => {
        if (!e.stdout) throw e
        return e
      })
      return JSON.parse(stdout)
    }
    for (const task of ['tabs', 'stale-list', 'drag', 'confirm', 'download']) {
      const f = await fixture(task, 42)
      try {
        const page = await run('new-tab', f.url)
        assert.ok(page.ok, JSON.stringify(page))
        const ref = (label) =>
          page.text
            .split('\n')
            .find((line) => line.includes('"' + label + '"'))
            .match(/ref_\d+/)[0]
        let answer = ''
        if (task === 'tabs') {
          await run('click', ref('Dispatch note'))
          const tabs = await run('tabs')
          assert.equal(tabs.data.tabs.length, 2)
          const child = tabs.data.tabs.find((item) => item.tab_id !== page.tab_id)
          const note = await run('get-page-text', '--tab', child.tab_id)
          const code = note.text.match(/Code (R\d+)/)[1]
          assert.ok((await run('type', code, '--ref', ref('Code'))).ok)
          assert.ok((await run('click', ref('Save'))).ok)
          assert.ok((await run('close-tab', child.tab_id)).ok)
        }
        if (task === 'stale-list') assert.ok((await run('click', '--name', 'Approve Juniper')).ok)
        if (task === 'drag') assert.ok((await run('drag', ref('Cedar'), ref('Ash'))).ok)
        if (task === 'confirm') {
          const interrupted = await run('click', ref('Archive draft 42'))
          assert.equal(interrupted.error.code, 'dialog_open')
          assert.ok((await run('dialog', 'accept')).ok)
        }
        if (task === 'download') {
          const file = await run('download-text', ref('Download report'))
          answer = file.text.match(/Reference: (R\d+)/)[1]
        }
        await run('tabs')
        assert.ok(f.check(answer), task)
      } finally {
        f.close()
      }
    }
    await run('close-session')
  },
)

integration(
  'the person can share one tab, pause and resume without surrendering other tabs',
  { timeout: 90000 },
  async (t) => {
    const { launchBreezer } = await import('./launch.mjs')
    const { run } = await import('../../../../features/ai/cli/breezer.mjs')
    const dir = mkdtempSync('/tmp/agent-share-')
    const f = await fixture('simple-form')
    let browser
    t.after(async () => {
      await browser?.close()
      f.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    })
    browser = await launchBreezer(dir)
    const { context, socket } = browser
    const call = (name, params = {}) => run({ name, params }, socket)
    const first = await context.newPage()
    await first.goto(f.url)
    const other = await context.newPage()
    await other.goto(f.url + '?other')
    assert.ok((await call('status')).ok)
    const nextPrompt = () =>
      context.waitForEvent('page', {
        predicate: (page) => page.url().includes('/agent-consent.html?request='),
      })
    const picker = nextPrompt()
    const sharing = call('claim-tab')
    const prompt = await picker
    const select = prompt.getByRole('combobox')
    await select.waitFor()
    assert.ok(await prompt.getByRole('button', { name: 'Share selected tab' }).isDisabled())
    await select.selectOption({ index: 1 })
    await prompt.getByRole('button', { name: 'Share selected tab' }).click()
    assert.ok((await sharing).ok)
    const inventory = await call('tabs')
    assert.equal(inventory.data.tabs.length, 1)
    assert.equal(inventory.data.tabs[0].url, f.url)
    const paused = nextPrompt()
    const waiting = call('handoff', { reason: 'login' })
    const card = await paused
    await card.getByText('Browser control paused').waitFor()
    assert.equal((await call('get-page-text')).error.code, 'needs_human')
    await card.getByRole('button', { name: 'Resume' }).click()
    assert.ok((await waiting).ok)
    assert.ok((await call('get-page-text')).ok)
    assert.equal(
      (await call('close-tab', { tab: inventory.data.tabs[0].tab_id })).error.code,
      'policy_refused',
    )
    assert.ok((await call('close-session')).ok)
    assert.ok(!first.isClosed() && !other.isClosed())
  },
)
