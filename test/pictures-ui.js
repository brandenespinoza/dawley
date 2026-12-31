// Sets, changes and removes community icons and profile pictures in the real app.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pictures-'))

// Draws a picture in two colours, wider than it is high.
const draw = (page, back, front) =>
  page.evaluate(
    async ([back, front]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 900, height: 600 })
      const pen = canvas.getContext('2d')
      pen.fillStyle = back
      pen.fillRect(0, 0, 900, 600)
      pen.fillStyle = front
      pen.beginPath()
      pen.arc(450, 240, 110, 0, 7)
      pen.arc(450, 620, 230, 0, 7)
      pen.fill()
      return canvas.toDataURL('image/png').split(',')[1]
    },
    [back, front]
  )

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  let app = null
  let max = null
  try {
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const item = (name) => page.getByRole('menuitem', { name, exact: true })
    const dialog = page.locator('dialog')
    const choose = async (press, file) => {
      const chooser = page.waitForEvent('filechooser')
      await press()
      await (await chooser).setFiles(file)
    }
    const png = async (name, ...colours) => ({
      name,
      mimeType: 'image/png',
      buffer: Buffer.from(await draw(page, ...colours), 'base64')
    })

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await button('Add to Rooms').click()
    await page.getByRole('menuitem', { name: 'New room' }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('General')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await dialog.waitFor({ state: 'detached' }) // typing goes nowhere before that
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await page.locator('.conversation textarea').fill('Hello')
    await page.keyboard.press('Enter')
    await page.locator('.text', { hasText: 'Hello' }).waitFor()

    const again = async (name) => {
      await button(name).click()
      await item('Choose another picture').click()
    }
    // The community's icon.
    const inRail = page.locator('.rail .tile .avatar:not(.mailbox)')
    assert.equal(await inRail.textContent(), 'MS')
    await page.locator('.community-name').click()
    await item('Community settings').click()
    const maple = await png('maple.png', '#c2571a', '#ffe2b8')
    await choose(() => button('Add community icon').click(), maple)
    await dialog.getByAltText('Preview').waitFor()
    await shot('1-icon-preview')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await inRail.textContent(), 'MS', 'nothing changed')
    await choose(() => button('Add community icon').click(), maple)
    await dialog.getByRole('button', { name: 'Save' }).click()
    await inRail.locator('img').waitFor()
    assert.equal(await inRail.locator('img').evaluate((img) => img.decode().then(() => [img.naturalWidth, img.naturalHeight].join())), '256,256')
    await shot('2-icon')

    await choose(() => again('Change community icon'), { name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') })
    await page.locator('#toast.visible', { hasText: 'can’t be used' }).waitFor()

    // The person's own picture.
    await page.locator('.me').click()
    await choose(() => button('Add your picture').click(), await png('me.png', '#345995', '#f4d6c0'))
    await dialog.getByRole('button', { name: 'Save' }).click()
    await page.locator('.me .avatar img').waitFor()

    // Somebody else's, which the owner removes.
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Website')
    max = await person(path.join(dir, 'max'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await max.open()
    await max.join({ invite: code, name: 'Max Quick' })
    await until(async () => (await max.state()).status === 'ready' && !(await max.state()).locked, 'Max joins')
    const data = await page.evaluate(async (png) => {
      const bitmap = await createImageBitmap(await (async () => new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]))())
      const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 200 })
      canvas.getContext('2d').drawImage(bitmap, 150, 0, 600, 600, 0, 0, 200, 200)
      return canvas.toDataURL('image/webp').split(',')[1]
    }, (await png('max.png', '#4a6318', '#ffffff')).buffer.toString('base64'))
    const ts = (await max._self()).profile.ts + 1
    await max.setProfile({ name: 'Max Quick', ts, picture: { type: 'image/webp', data }, pictureTime: Date.now() })
    const room = (await max.state()).rooms[0].id
    // The first try to show the picture fails, and nothing else changes afterwards.
    await page.evaluate(() => {
      const make = URL.createObjectURL
      URL.createObjectURL = () => {
        URL.createObjectURL = make
        throw new Error('Not now')
      }
    })
    await max.send({ room, text: 'Hi Dana' })
    const poll = await max.createPoll({ room, question: 'Lunch?', options: [{ text: 'Soup' }, { text: 'Rice' }], revote: true })
    await max.vote({ id: poll, choices: ['0'] })
    await until(async () => (await max.state()).members.every((m) => m.picture) && (await max.state()).icon, 'Max sees all pictures')

    await page.locator('.members-button').click()
    await page.locator('.members li', { hasText: 'Max Quick' }).locator('img').waitFor()
    await page.locator('.message', { hasText: 'Lunch?' }).locator('.avatar img').waitFor()
    await shot('3-members')
    await page.locator('.conversation').getByRole('button', { name: 'Soup' }).or(page.locator('.conversation').getByLabel('Soup')).first().click()
    await page.getByRole('button', { name: 'Show votes' }).click()
    await dialog.locator('li .avatar img').nth(1).waitFor()
    await shot('4-votes')
    await dialog.getByRole('button', { name: 'Close' }).click()

    await button('Manage Max Quick').click()
    await item('Remove their picture').click()
    await shot('5-remove')
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await page.locator('.message', { hasText: 'Lunch?' }).locator('.avatar', { hasText: 'MQ' }).waitFor()
    await until(async () => (await max.state()).pictureRemoved, 'Max is told')
    await button('Manage Max Quick').click()
    assert.equal(await item('Remove their picture').count(), 0)
    await page.keyboard.press('Escape')

    // Taking their own things away again.
    await page.locator('.me').click()
    await button('Change your picture').click()
    await item('Remove picture').click()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await page.locator('.me .avatar', { hasText: 'DF' }).waitFor()
    await page.locator('.community-name').click()
    await item('Community settings').click()
    await button('Change community icon').click()
    await item('Remove picture').click()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await button('Add community icon').waitFor()
    await inRail.getByText('MS').waitFor()

    assert.deepEqual(problems, [])
    console.log('ok: icons and pictures can be set, changed and removed in the app')
  } catch (err) {
    console.error(problems)
    if (app && shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await app.close().catch(() => {})
    if (max) await max.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
