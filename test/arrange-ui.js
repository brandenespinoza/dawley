// Putting rooms and channels in order, by dragging with a mouse and with a finger, in the real app.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom, person, until, addRoom } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-arrange-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  let app = null
  let ana = null
  try {
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'dark' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const item = (name) => page.getByRole('menuitem', { name, exact: typeof name === 'string' })
    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    for (const name of ['General', 'Repairs', 'Garden']) await addRoom(page, name)
    await addRoom(page, 'News', 'channel')
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Website')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')

    const row = (name) => page.locator('.room-row', { hasText: name })
    // What it looks like, also while something is dragged.
    const shown = () =>
      page.evaluate(() => {
        const top = (el) => el.getBoundingClientRect().top
        return [...document.querySelectorAll('.sidebar [data-room]')].sort((a, b) => top(a) - top(b)).map((el) => el.querySelector('strong').textContent).join(' ')
      })
    const theirs = async () => (await ana.state()).rooms.sort((a, b) => a.place - b.place).map((r) => r.name).join(' ')
    const looks = (list) => until(async () => (await shown()) === list, 'here: ' + list).catch(async (err) => assert.fail(`${err.message}, not ${await shown()}`))
    const expect = async (list) => {
      await looks(list)
      await until(async () => (await theirs()) === list, 'for Ana: ' + list)
      await page.waitForTimeout(400) // it is drawn once more
      await looks(list)
    }
    // A drawing in between takes the element away while it is measured, then there is no box.
    const box = async (el) => {
      for (;;) {
        const found = await el.boundingBox()
        if (found) return found
      }
    }
    // Takes a row to the middle of another one. `before` runs while it hangs there.
    const drag = async (from, to, before = () => {}) => {
      const [a, b] = [await box(row(from)), await box(row(to))]
      await page.mouse.move(a.x + 40, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(a.x + 45, a.y + a.height / 2 + 8, { steps: 3 })
      await page.locator('.arranging').waitFor()
      await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 5 })
      await before()
      await page.mouse.up()
      await page.locator('.dragged').waitFor({ state: 'detached' })
    }

    await expect('General Repairs Garden News')
    // The list shows the result before one lets go. A message that arrives meanwhile does not end it.
    await drag('News', 'Repairs', async () => {
      await looks('General News Repairs Garden')
      await ana.send({ room: (await ana.state()).rooms.find((r) => r.name === 'Garden').id, text: 'Meanwhile' })
      await page.locator('.rail .unread').first().waitFor()
      await looks('General News Repairs Garden')
      await shot('1-dragging')
    })
    await expect('General News Repairs Garden')
    await row('Garden').locator('.unread').waitFor()
    await drag('General', 'Garden')
    await expect('News Repairs Garden General')
    // Back where it was, nothing changes. Escape also leaves everything as it was.
    await drag('Repairs', 'Repairs')
    await drag('News', 'Garden', () => page.keyboard.press('Escape'))
    await expect('News Repairs Garden General')
    // Beside or below the list, it goes to the nearest place, which is the one that shows.
    await row('News').hover()
    await page.mouse.down()
    await page.mouse.move(700, 600, { steps: 5 })
    await looks('Repairs Garden General News')
    await page.mouse.up()
    await expect('Repairs Garden General News')
    // The menus have nothing about it.
    await row('General').click({ button: 'right' })
    await item('Mute room for 1 hour').waitFor()
    assert.equal(await item(/Move|settings/).count(), 0)
    await page.keyboard.press('Escape')

    // With a finger: holding it for a moment drags. Moving right away does not, because that scrolls.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const swipe = async (from, to, wait) => {
      const [a, b] = [await box(row(from)), await box(row(to))]
      const [x, y, end] = [a.x + 50, a.y + a.height / 2, b.y + b.height / 2]
      await touch('touchStart', x, y)
      await page.waitForTimeout(wait)
      for (const at of [0.2, 0.5, 0.8, 1]) await touch('touchMove', x, y + (end - y) * at)
      if (wait) await shot('2-touch')
      await touch('touchEnd')
    }
    await swipe('Repairs', 'General', 0)
    await page.waitForTimeout(500)
    await expect('Repairs Garden General News')
    await swipe('Repairs', 'General', 600)
    await expect('Garden General Repairs News')
    assert.equal(await page.locator('.menu, .dragged').count(), 0)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })

    // In a long list, adding stays in view and the new one is scrolled to.
    for (let i = 1; i <= 14; i++) await addRoom(page, 'Extra ' + i)
    const inside = async (el) => (await box(el)).y + (await box(el)).height <= (await box(page.locator('.me'))).y
    assert.ok(await inside(page.locator('#add-room')))
    assert.ok(await inside(row('Extra 14')))
    await shot('3-long')
    // Near the edge the list scrolls on.
    const last = await box(row('Extra 14'))
    const { y } = await box(page.locator('.sidebar .search'))
    await page.mouse.move(last.x + 40, last.y + 10)
    await page.mouse.down()
    await page.mouse.move(last.x + 40, y, { steps: 5 })
    await until(async () => (await shown()).startsWith('Extra 14 Garden'), 'it scrolls to the top')
    await page.mouse.up()
    await until(async () => (await theirs()).startsWith('Extra 14 Garden'), 'for Ana')

    // A click still opens a room.
    await row('Garden').click()
    await page.locator('.room-title h1', { hasText: 'Garden' }).waitFor()
    assert.deepEqual(problems, [])
    console.log('ok: rooms and channels can be put in order')
  } finally {
    if (app) await app.close().catch(() => {})
    if (ana) await ana.close()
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
