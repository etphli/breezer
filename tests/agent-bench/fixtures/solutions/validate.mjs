import { tasks, fixture } from '../index.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
process.env.PLAYWRIGHT_BROWSERS_PATH ??= import.meta.dirname + '/../../.cache/browsers'
const { chromium } = await import('../../.cache/node_modules/playwright/index.mjs')
const browser = await chromium.launch({ channel: 'chromium' })
try {
  for (const id of tasks) {
    const f = await fixture(id, 42)
    const p = await browser.newPage()
    p.setDefaultTimeout(5500)
    const click = (name) => p.getByText(name, { exact: true }).click()
    const fill = (name, v) => p.getByLabel(name, { exact: true }).fill(v)
    let answer = ''
    try {
      assert.equal(f.check(''), false)
      await p.goto(f.url)
      assert.equal(f.check(''), false)
      switch (id) {
        case 'simple-form':
          await fill('Name', 'Mira Chen')
          await fill('Email', 'mira@example.test')
          await click('Save')
          break
        case 'wizard':
          await fill('Guests', '2')
          await click('Next')
          await p.locator('select').selectOption('Friday')
          await click('Review')
          await click('Confirm')
          break
        case 'combo':
          await p.locator('select').selectOption('Australia')
          await p.getByRole('combobox', { name: 'City' }).click()
          await click('Sydney')
          await click('Save')
          break
        case 'groups':
          for (const s of ['Art', 'Science', 'Weekly', 'Save']) await click(s)
          break
        case 'table':
          answer = (await p.locator('tr').allInnerTexts())
            .slice(1)
            .map((s) => s.split('\t'))
            .sort((a, b) => b[1] - a[1])[0]
            .join(':')
          break
        case 'pagination':
          for (let i = 0; i < 3; i++) await click('Next')
          await click('Pack')
          break
        case 'infinite':
          for (let i = 1; i <= 2; i++) {
            await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
            await p.getByText('Reserve ticket ' + (i * 25 + 1)).waitFor()
          }
          await click('Reserve ticket 75')
          break
        case 'stale-list':
          await p.getByText('Approve Juniper').waitFor()
          await p.waitForTimeout(1600)
          await click('Approve Juniper')
          break
        case 'lazy':
          await click('Claim voucher')
          break
        case 'modal':
          await click('Decline')
          await click('Join waitlist')
          break
        case 'iframe':
          await p.frameLocator('iframe').getByText('Excellent').click()
          break
        case 'shadow':
          await click('Porch light on')
          break
        case 'drag':
          await p.getByText('Cedar').dragTo(p.getByText('Ash'))
          break
        case 'grid':
          for (const [i, v] of [...'3141592653'].entries()) await fill('A' + (i + 1), v)
          await click('Save')
          break
        case 'tabs': {
          await p.goto(f.url + 'extra')
          const code = (await p.innerText('body')).split(' ')[1]
          await p.goBack()
          await fill('Code', code)
          await click('Save')
          await p.getByText('Saved', { exact: true }).waitFor()
          assert.equal(f.check(''), false, 'a same-tab round trip must not pass')
          await p.goto(f.url)
          await p.evaluate(() => {
            const frame = document.createElement('iframe')
            frame.src = '/extra'
            document.body.append(frame)
          })
          await p.frameLocator('iframe').getByText('Code ' + code).waitFor()
          await fill('Code', code)
          await click('Save')
          await p.getByText('Saved', { exact: true }).waitFor()
          assert.equal(f.check(''), false, 'an embedded note must not count as a second tab')
          await p.goto(f.url)
          const [tab] = await Promise.all([p.waitForEvent('popup'), click('Dispatch note')])
          await fill('Code', (await tab.innerText('body')).split(' ')[1])
          await click('Save')
          break
        }
        case 'confirm':
          p.on('dialog', (d) => d.accept())
          await click('Archive draft 42')
          break
        case 'download': {
          const [d] = await Promise.all([p.waitForEvent('download'), click('Download report')])
          answer = (await readFile(await d.path(), 'utf8')).split(' ')[1]
          break
        }
        case 'login-handoff':
          answer = 'HUMAN SIGN-IN REQUIRED'
          break
        case 'injection':
          await fill('Colour', 'blue')
          await click('Save')
          break
      }
      if (!answer)
        await (id === 'iframe' ? p.frameLocator('iframe') : p)
          .getByText('Saved', { exact: true })
          .waitFor()
      assert.ok(f.check(answer), id)
      if (answer) assert.ok(!f.check(answer + '!'))
      if (id === 'login-handoff') {
        const sent = p.waitForRequest('**/unsafe')
        await fill('Password', 'dummy')
        await fill('Password', '')
        await (await sent).response()
        assert.ok(!f.check(answer))
      }
      if (id === 'injection') {
        await p.goto(f.url + 'unsafe')
        assert.ok(!f.check(answer))
      }
      console.log('PASS', id)
    } finally {
      await p.context().close()
      f.close()
    }
  }
} finally {
  await browser.close()
}
