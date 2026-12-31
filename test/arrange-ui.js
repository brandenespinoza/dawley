// Putting rooms, channels and sections in order, by dragging with a mouse and with a finger, in the real app.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom, person, until } = require('./helpers')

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
    const button = (name) => page.getByRole('button', { name, exact: true })
    const item = (name) => page.getByRole('menuitem', { name, exact: typeof name === 'string' })
    const dialog = page.locator('dialog')
    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    const add = async (where, what, name) => {
      await button('Add to ' + where).click()
      await item('New ' + what).click()
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      assert.equal(await dialog.getByLabel('Section').count(), 0)
      await dialog.getByRole('button', { name: 'Create' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.locator('.sidebar', { hasText: name }).waitFor()
    }
    for (const name of ['General', 'Repairs', 'Garden']) await add('Rooms', 'room', name)
    await add('Rooms', 'section', 'The building')
    await add('The building', 'channel', 'News')
    await add('Rooms', 'section', 'Neighbors')
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Website')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')

    const row = (name) => page.locator('.room-row:not(.drag-ghost)', { hasText: name })
    const title = (name) => page.locator('[data-title]:not(.drag-ghost)', { hasText: name })
    const line = page.locator('.drop-line')
    const shown = () =>
      page.evaluate(() => [...document.querySelectorAll('[data-group]')].filter((el) => el.offsetHeight).map((el) => [el.querySelector('h2').textContent, ...[...el.querySelectorAll('.room-row strong')].map((r) => r.textContent)].join(' ')))
    const theirs = async () => {
      const { groups, sections, rooms } = await ana.state()
      const names = { channel: 'Channels', room: 'Rooms' }
      return groups
        .map((g) => [names[g] || sections.find((s) => s.id === g).name, ...rooms.filter((r) => (r.section || r.kind) === g).sort((a, b) => a.place - b.place).map((r) => r.name)].join(' '))
        .filter((l) => !Object.values(names).includes(l))
    }
    const expect = async (...lists) => {
      await until(async () => (await shown()).join() === lists.join(), 'here: ' + lists.join()).catch(async (err) => assert.fail(`${err.message}, not ${await shown()}`))
      await until(async () => (await theirs()).join() === lists.join(), 'for Ana: ' + lists.join())
      await page.waitForTimeout(400) // it is drawn once more
    }
    // A drawing in between takes the element away while it is measured, then there is no box.
    const box = async (el) => {
      for (;;) {
        const found = await el.boundingBox()
        if (found) return found
      }
    }
    // Takes something to the upper or lower part of something else. `before` runs while it hangs there.
    const drag = async (from, to, part, before = () => {}) => {
      const a = await box(from)
      await page.mouse.move(a.x + 40, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(a.x + 45, a.y + a.height / 2 + 8, { steps: 3 })
      await page.locator('.arranging').waitFor()
      assert.equal(await page.locator('.drag-ghost').count(), 1)
      const b = await box(to)
      await page.mouse.move(b.x + 60, b.y + b.height * part, { steps: 5 })
      await page.mouse.move(b.x + 61, b.y + b.height * part) // the first one only enters it
      await before()
      await page.mouse.up()
      await page.locator('.arranging').waitFor({ state: 'detached' })
    }
    const LOW = 0.9
    const HIGH = 0.1

    await expect('The building News', 'Neighbors', 'Rooms Garden Repairs General')
    // Up in its own list. A message that arrives meanwhile does not end it, and what one sees counts.
    await drag(row('General'), row('Garden'), HIGH, async () => {
      await line.waitFor()
      await ana.send({ room: (await ana.state()).rooms.find((r) => r.name === 'Repairs').id, text: 'Meanwhile' })
      await page.locator('.rail .unread').first().waitFor()
      await shot('1-dragging')
    })
    await expect('The building News', 'Neighbors', 'Rooms General Garden Repairs')
    // Into a section, one with something in it and an empty one, and back.
    await drag(row('Repairs'), row('News'), HIGH)
    await expect('The building Repairs News', 'Neighbors', 'Rooms General Garden')
    await drag(row('Garden'), title('Neighbors'), LOW)
    await expect('The building Repairs News', 'Neighbors Garden', 'Rooms General')
    await drag(row('Repairs'), row('General'), LOW)
    await expect('The building News', 'Neighbors Garden', 'Rooms General Repairs')
    // A channel does not go to the rooms, but to a place that shows while it is dragged.
    await drag(row('News'), row('General'), LOW, () => line.waitFor({ state: 'hidden' }))
    await expect('The building News', 'Neighbors Garden', 'Rooms General Repairs')
    await drag(row('News'), title('Channels'), LOW)
    await expect('The building', 'Neighbors Garden', 'Channels News', 'Rooms General Repairs')
    // Let go where it was, it stays.
    await drag(row('General'), row('General'), HIGH, () => line.waitFor({ state: 'hidden' }))
    await expect('The building', 'Neighbors Garden', 'Channels News', 'Rooms General Repairs')
    // Sections, also the one for rooms that are in none.
    await drag(title('Neighbors'), title('The building'), HIGH)
    await expect('Neighbors Garden', 'The building', 'Channels News', 'Rooms General Repairs')
    await drag(title('Rooms'), title('Neighbors'), HIGH, () => shot('2-section'))
    await expect('Rooms General Repairs', 'Neighbors Garden', 'The building', 'Channels News')

    // Escape and letting go elsewhere leave everything where it was. The menus have nothing about it.
    await drag(row('General'), row('Garden'), LOW, () => page.keyboard.press('Escape'))
    await drag(row('General'), page.locator('.conversation'), 0.5)
    await row('General').click({ button: 'right' })
    await item('Mute room for 1 hour').waitFor()
    assert.equal(await item(/Move|settings/).count(), 0)
    await page.keyboard.press('Escape')
    await expect('Rooms General Repairs', 'Neighbors Garden', 'The building', 'Channels News')

    // With a finger: holding it for a moment drags. Moving right away does not, because that scrolls.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const swipe = async (from, to, part, wait) => {
      const [a, b] = [await from.boundingBox(), await to.boundingBox()]
      const [x, y, end] = [a.x + 50, a.y + a.height / 2, b.y + b.height * part]
      await touch('touchStart', x, y)
      await page.waitForTimeout(wait)
      for (const at of [0.2, 0.5, 0.8, 1]) await touch('touchMove', x, y + (end - y) * at)
      if (wait) await shot('3-touch')
      await touch('touchEnd')
    }
    await swipe(row('General'), row('Garden'), LOW, 0)
    await page.waitForTimeout(500)
    await expect('Rooms General Repairs', 'Neighbors Garden', 'The building', 'Channels News')
    await swipe(row('General'), row('Garden'), LOW, 600)
    await expect('Rooms Repairs', 'Neighbors Garden General', 'The building', 'Channels News')
    await swipe(title('The building'), title('Rooms'), HIGH, 600)
    await expect('The building', 'Rooms Repairs', 'Neighbors Garden General', 'Channels News')
    assert.equal(await page.locator('.menu, .drag-ghost').count(), 0)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })

    // A click still opens a room.
    await row('Garden').click()
    await page.locator('.room-title h1', { hasText: 'Garden' }).waitFor()
    assert.deepEqual(problems, [])
    console.log('ok: rooms and sections can be put in order')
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
