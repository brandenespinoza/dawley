// Turns on "Keep this community available" in the real app, closes the window, and checks that the
// app goes on passing messages to others.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom, person, texts, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-available-'))
const mac = process.platform === 'darwin'

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const peers = new Set()
  let app = null
  const open = async (name) => {
    const p = await person(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    peers.add(p)
    await p.open()
    return p
  }
  const stop = (p) => (peers.delete(p), p.close())
  const ready = (p) => until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, 'ready')
  const launch = (...more) => {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap, ...more]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    return _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
  }
  const watch = (page) => {
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    return page
  }
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  // What opens the window again: the Dock on a Mac, and starting the app again elsewhere.
  const reopen = async () => {
    const shown = app.waitForEvent('window')
    await app.evaluate(({ app }, name) => void app.emit(name), mac ? 'activate' : 'second-instance')
    return watch(await shown)
  }
  const settings = async (page) => {
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    return page.getByRole('switch', { name: 'Keep this community available' })
  }

  try {
    app = await launch()
    let page = watch(await app.firstWindow())
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Branden')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: /member/ }).click()
    const invite = await inviteFrom(app, page, 'Neighbors')
    await page.getByRole('button', { name: 'New room' }).click()
    await page.locator('dialog').getByLabel('Name').fill('General')
    await page.locator('dialog').getByRole('button', { name: 'Create' }).click()
    let ana = await open('ana')
    await ana.join({ invite, name: 'Ana' })
    await ready(ana)

    let toggle = await settings(page)
    assert.equal(await toggle.isChecked(), false)
    await toggle.click()
    await shot('1-turn-on')
    await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await toggle.isChecked(), false, 'nothing changed')
    await toggle.click()
    await page.locator('dialog').getByRole('button', { name: 'Keep available' }).click()
    await page.locator('#available:checked').waitFor()
    await shot('2-on')
    const status = await page.evaluate(() => window.bridge.availableStatus())
    assert.equal(status.result.login, false, 'a copy with its own storage never opens at login')

    // Without a window, a message still gets from one person to another who is never online with them.
    await page.close()
    await until(async () => (await windows()) === 0, 'no window')
    const room = (await until(async () => (await ana.state()).rooms.find((r) => r.name === 'General'), 'the room')).id
    await ana.send({ room, text: 'while the window is closed' })
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await stop(ana)
    const ben = await open('ben')
    await ben.join({ invite, name: 'Ben' })
    await ready(ben)
    await until(async () => (await texts(ben, room)).includes('while the window is closed'), 'Ben gets it')

    page = await reopen()
    await page.getByText('while the window is closed').first().waitFor()

    // As at login: no window until somebody asks for it.
    await app.close()
    app = await launch('--background')
    await new Promise((resolve) => setTimeout(resolve, 3000))
    assert.equal(await windows(), 0, 'it starts without a window')
    await until(async () => (await ben.state()).peers > 0, 'the app is connected')
    await ben.send({ room, text: 'after a restart' })
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await stop(ben)
    ana = await open('ana')
    await until(async () => (await texts(ana, room)).includes('after a restart'), 'Ana gets it')
    page = await reopen()
    toggle = await settings(page)
    assert.equal(await toggle.isChecked(), true)

    // Once it is off, closing the window ends the app again, except on a Mac.
    await toggle.click()
    await page.locator('#available:not(:checked)').waitFor()
    if (!mac) {
      const ended = app.waitForEvent('close')
      await page.close()
      await ended
    } else await app.close()
    app = await launch('--background')
    page = watch(await app.firstWindow())
    await page.locator('.community-name').waitFor()
    assert.deepEqual(problems, [])
    console.log('ok')
  } finally {
    if (app) await app.close().catch(() => {})
    for (const p of peers) await p.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
