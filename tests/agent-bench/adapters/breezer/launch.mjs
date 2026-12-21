// Launch disposable Chromium with the Breezer AI extension unpacked, the native
// host registered inside the temporary profile, and external control switched on.
// A simulated person answers the real consent window. Nothing touches an
// installed Breezer app or a real profile.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const root = new URL('../../../../', import.meta.url).pathname
const cache = root + 'tests/agent-bench/.cache'
const ID = 'namgcidocfgliiedlkdafcmifpdfiakj'
const HOST = 'io.github.etphli.breezer.ai'

export async function launchBreezer(dir, { headless = true, decision = 'Allow for 30 minutes' } = {}) {
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= cache + '/browsers'
  const { chromium } = await import(cache + '/node_modules/playwright-core/index.mjs')
  const profile = dir + '/profile',
    hosts = profile + '/NativeMessagingHosts'
  // Unix socket paths are limited to 104 bytes on macOS, so keep this one short.
  const socketDir = fs.mkdtempSync('/tmp/bzs-'),
    socket = socketDir + '/agent.sock'
  fs.mkdirSync(hosts, { recursive: true })
  fs.writeFileSync(
    dir + '/host.sh',
    `#!/bin/sh\nunset NODE_OPTIONS NODE_PATH\nexec "${process.execPath}" "${root}features/ai/host/main.mjs" "$@" 2>>"${dir}/host.log"\n`,
    { mode: 0o700 },
  )
  fs.writeFileSync(
    hosts + '/' + HOST + '.json',
    JSON.stringify({
      name: HOST,
      description: 'Breezer AI (benchmark)',
      type: 'stdio',
      path: dir + '/host.sh',
      allowed_origins: ['chrome-extension://' + ID + '/'],
    }),
  )
  const extension = root + 'features/ai/extension'
  const args = [
    '--user-data-dir=' + profile,
    '--disable-extensions-except=' + extension,
    '--load-extension=' + extension,
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--window-size=1280,800',
    ...(headless ? ['--headless=new'] : []),
    'about:blank',
  ]
  const browser = spawn(chromium.executablePath(), args, {
    stdio: 'ignore',
    env: { ...process.env, BREEZER_AGENT_SOCKET: socket },
  })
  let port, person, poll, launchError
  browser.on('error', (error) => {
    launchError = error
  })
  async function close() {
    clearInterval(poll)
    await person?.close().catch(() => {})
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      const exit = once(browser, 'exit')
      browser.kill()
      await exit
    }
    fs.rmSync(socketDir, { recursive: true, force: true })
  }
  try {
    for (let i = 0; i < 200 && !port; i++) {
      if (launchError) throw launchError
      try {
        port = fs.readFileSync(profile + '/DevToolsActivePort', 'utf8').split('\n')[0]
      } catch {
        await sleep(50)
      }
    }
    if (!port) throw Error('Chromium did not start')
    // The "person" is a separate CDP client; the agent never receives it.
    person = await chromium.connectOverCDP('http://127.0.0.1:' + port)
    const context = person.contexts()[0]
    // Let Breezer handle native dialogs. Playwright auto-dismisses them otherwise.
    context.on('dialog', () => {})
    let worker = context.serviceWorkers().find((w) => w.url().includes(ID))
    worker ??= await context.waitForEvent('serviceworker', {
      predicate: (w) => w.url().includes(ID),
      timeout: 15000,
    })
    await worker.evaluate(() => chrome.storage.local.set({ breezerAgentControlEnabled: true }))
    const answered = []
    const answer = async (page) => {
      if (!page.url().startsWith('chrome-extension://' + ID + '/agent-consent.html?request=')) return
      try {
        const button = page.getByRole('button', { name: decision })
        await button.waitFor({ state: 'visible', timeout: 10000 })
        await sleep(900) // The window ignores clicks during its first 800 ms.
        await button.click({ timeout: 10000 })
        answered.push(Date.now())
      } catch {
        /* The window may already have closed. */
      }
    }
    // Poll as well as listen: a window that opens during startup can be missed by the event.
    const seen = new WeakSet()
    const scan = () => {
      for (const page of context.pages()) {
        if (
          seen.has(page) ||
          !page.url().startsWith('chrome-extension://' + ID + '/agent-consent.html?request=')
        )
          continue
        seen.add(page)
        void answer(page)
      }
    }
    context.on('page', (page) => {
      page
        .waitForLoadState('domcontentloaded')
        .then(scan)
        .catch(() => {})
    })
    poll = setInterval(scan, 250)
    for (let i = 0; i < 300 && !fs.existsSync(socket); i++) await sleep(50)
    if (!fs.existsSync(socket)) {
      const log = fs.existsSync(dir + '/host.log') ? fs.readFileSync(dir + '/host.log', 'utf8') : ''
      throw Error('Breezer agent socket did not appear. ' + log.slice(-2000))
    }
    return { socket, port, answered, context, close }
  } catch (error) {
    await close()
    throw error
  }
}
