// Attaches files in the real app, with one caption for all of them and with one for each.
// Screenshots go to the folder given as the first argument. With APP, it tests that installed app.
// It replaces what is in the clipboard.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { copyFiles, record, silence, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-captions-'))

// Hills under a sun, as a PNG.
const landscape = (page, width, height, [sky, sun, far, near]) =>
  page.evaluate(([w, h, sky, sun, far, near]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
    const pen = canvas.getContext('2d')
    pen.fillStyle = sky
    pen.fillRect(0, 0, w, h)
    const oval = (color, x, y, rx, ry) => {
      pen.fillStyle = color
      pen.beginPath()
      pen.ellipse(x * w, y * h, rx * w, ry * h, 0, 0, 7)
      pen.fill()
    }
    oval(sun, 0.7, 0.35, (0.12 * h) / w, 0.12)
    oval(far, 0.2, 1.05, 0.6, 0.5)
    oval(near, 0.85, 1.15, 0.7, 0.5)
    return canvas.toDataURL('image/png').split(',')[1]
  }, [width, height, sky, sun, far, near])

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  let app = null
  try {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [...(process.env.APP ? [] : [root]), '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (shots) args.push('--force-device-scale-factor=2')
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: process.env.APP || require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = async (name) => {
      if (!shots) return
      await page.waitForTimeout(400)
      await page.screenshot({ path: path.join(shots, name + '.png') })
    }

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    for (const name of ['Garden', 'General']) {
      await page.getByRole('button', { name: 'Add to Rooms' }).click()
      await page.getByRole('menuitem', { name: 'New room' }).click()
      const dialog = page.locator('dialog')
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      await dialog.getByRole('button', { name: 'Create' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.locator('.room-title h1', { hasText: name }).waitFor()
    }

    const file = (name, data) => {
      fs.writeFileSync(path.join(dir, name), data)
      return path.join(dir, name)
    }
    const draw = async (name, ...how) => file(name, Buffer.from(await landscape(page, ...how), 'base64'))
    const evening = await draw('evening.png', 900, 600, ['#f7c59f', '#e0244f', '#8a6a58', '#4b3a33'])
    const morning = await draw('morning.png', 600, 800, ['#cfe5ee', '#ffd166', '#7fae7a', '#3f6b47'])
    const cover = await draw('cover.png', 400, 400, ['#345995', '#f4d6c0', '#243f6b', '#16263f'])
    const clip = file('clip.webm', Buffer.from(await record(page), 'base64'))
    const song = file('song.mp3', silence({ seconds: 95, title: 'Slow Morning', artist: 'The Porch', cover: fs.readFileSync(cover) }))
    const notes = file('Seed list.txt', 'Beans\nPeas\n'.repeat(400))

    const box = page.getByRole('textbox', { name: 'Message' })
    const sending = page.locator('dialog.sending')
    const drafts = sending.locator('.sending-file')
    const all = sending.getByRole('textbox', { name: 'Caption', exact: true })
    const closed = () => sending.waitFor({ state: 'detached' })
    const choose = (files) =>
      app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ filePaths })
      }, files)
    const attach = async (...files) => {
      await choose(files)
      await page.getByRole('button', { name: 'Attach files' }).click()
      await drafts.nth(files.length - 1).waitFor()
    }
    const caption = (name) => sending.getByLabel('Caption for ' + name)
    const message = (text) => page.locator('.message', { has: page.locator('.text', { hasText: text }) })
    const pick = async (row, action) => {
      await row.hover()
      await row.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: action, exact: true }).click()
    }
    const count = () => page.locator('.message').count()

    // One picture, with a caption under it.
    await attach(evening)
    await drafts.locator('img').waitFor()
    await sending.getByRole('heading', { name: '1 picture' }).waitFor()
    await all.fill('The last light over the back lot, from **my window**')
    await shot('1-one-picture')
    await page.keyboard.press('Enter')
    await closed()
    const first = message('The last light')
    await first.locator('.picture img').waitFor()
    const tops = await first.evaluate((el) => ['.picture', '.text'].map((s) => el.querySelector(s).getBoundingClientRect().top))
    assert(tops[0] < tops[1], 'the caption is under the picture')
    await shot('2-sent')

    // The open picture shows it too, also when it was opened from the list of pictures.
    await first.getByRole('button', { name: 'Open evening.png' }).click()
    await page.locator('dialog.viewer img').waitFor()
    await page.locator('.viewer-caption', { hasText: 'from my window' }).waitFor()
    await shot('3-open')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^About / }).click()
    await page.locator('.thumb').click()
    await page.locator('.viewer-caption', { hasText: 'from my window' }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog.viewer').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: /^About / }).click()

    // What was already written is the caption, and comes back if nothing is sent.
    await box.fill('Sunrise on the new beds')
    await attach(morning)
    assert.equal(await all.inputValue(), 'Sunrise on the new beds')
    await page.keyboard.press('Escape')
    await closed()
    assert.equal(await box.inputValue(), 'Sunrise on the new beds')

    // Files that were copied on the computer can be pasted into the message box, and into the caption.
    const paste = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.paste())
    await box.focus()
    await copyFiles(app, [evening])
    await paste()
    await drafts.locator('img').waitFor()
    assert(await all.evaluate((el) => el === document.activeElement))
    await copyFiles(app, [morning, notes])
    await paste()
    await drafts.nth(2).getByText('Seed list.txt').waitFor()
    // It also works while no field is in use.
    await page.keyboard.press('Escape')
    await closed()
    await page.evaluate(() => document.activeElement.blur())
    await paste()
    await drafts.nth(1).getByText('Seed list.txt').waitFor()
    // A picture that is not a file can be pasted too, such as a screenshot.
    await app.evaluate(({ clipboard, ClipboardItem, nativeImage }, file) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([nativeImage.createFromPath(file).toPNG()], { type: 'image/png' }) })]), cover)
    await paste()
    await until(async () => (await drafts.locator('img').count()) === 2, 'everything pasted is shown')
    await page.keyboard.press('Escape')
    await closed()

    // Closing the window before the pictures are ready is no problem.
    for (const wait of [0, 5, 15, 40]) {
      await attach(evening, morning, clip)
      await page.waitForTimeout(wait)
      await page.keyboard.press('Escape')
      await closed()
    }

    // Several files, some added later.
    await attach(morning, evening, clip)
    await choose([song, notes])
    await sending.getByRole('button', { name: 'Add more files' }).click()
    await drafts.nth(3).getByText('Slow Morning').waitFor()
    await drafts.nth(3).locator('img').waitFor()
    assert.equal(await sending.locator('h2').textContent(), '5 files')
    await shot('4-several')
    await sending.getByRole('button', { name: 'Remove evening.png' }).click()

    // A caption for each. Going back to one keeps them all.
    await sending.getByRole('button', { name: 'Caption each' }).click()
    assert.equal(await caption('morning.png').inputValue(), 'Sunrise on the new beds')
    assert(await all.isHidden())
    await caption('clip.webm').fill('The sprinkler finally works')
    await sending.getByRole('button', { name: 'One caption for all' }).click()
    assert.equal(await all.inputValue(), 'Sunrise on the new beds\nThe sprinkler finally works')
    await sending.getByRole('button', { name: 'Caption each' }).click()
    await caption('morning.png').fill('Sunrise on the new beds')
    await caption('clip.webm').fill('The sprinkler finally works')
    await caption('song.mp3').fill('What I listen to while weeding')
    await shot('5-each')

    // Enter goes to the next caption, and sends after the last one.
    const before = await count()
    await caption('song.mp3').press('Enter')
    assert(await caption('Seed list.txt').evaluate((el) => el === document.activeElement))
    assert.equal(await count(), before)
    await page.keyboard.press('Enter')
    await closed()
    await until(async () => (await count()) === before + 4, 'every file has a message of its own')
    assert.equal(await box.inputValue(), '')
    await message('Sunrise on').locator('.picture img').waitFor()
    await message('The sprinkler').locator('.still img').waitFor()
    await message('while weeding').locator('.sound').waitFor()
    await shot('6-each-sent')

    // Only the first one is the reply. If one cannot be sent, it stays, and so does its caption.
    await first.hover()
    await first.getByRole('button', { name: 'Reply' }).click()
    const lost = file('lost.txt', 'gone soon')
    await attach(evening, lost)
    fs.rmSync(lost)
    await sending.getByRole('button', { name: 'Caption each' }).click()
    await caption('evening.png').fill('As promised')
    await caption('lost.txt').fill('This one is missing')
    await page.keyboard.press('Enter')
    await until(() => sending.locator('.form-error').textContent(), 'it says what went wrong')
    assert.equal(await drafts.count(), 1)
    assert.equal(await all.inputValue(), 'This one is missing')
    await page.keyboard.press('Escape')
    await closed()
    await message('As promised').locator('.quote').waitFor()
    assert.equal(await box.inputValue(), 'This one is missing')
    assert.equal(await page.locator('.compose-context').isVisible(), false)

    // One caption for several files is one message.
    await box.fill('Both of them')
    await attach(evening, morning)
    const again = await count()
    await sending.getByRole('button', { name: 'Send', exact: true }).click()
    await closed()
    await until(async () => (await message('Both of them').locator('.picture img').count()) === 2, 'one message has both')
    assert.equal(await count(), again + 1)

    // A caption can be added, changed and removed later.
    const last = page.locator('.message', { hasText: 'Seed list.txt' })
    assert.equal(await last.locator('.text').count(), 0)
    await pick(last, 'Add a caption')
    await box.fill('What to order in January')
    await page.keyboard.press('Enter')
    await last.locator('.text', { hasText: 'What to order' }).waitFor()
    await pick(last, 'Edit caption')
    await box.fill('')
    await page.keyboard.press('Enter')
    await last.locator('.text').waitFor({ state: 'detached' })

    assert.deepEqual(problems, [])
    console.log('ok: files get one caption, or one each')
  } catch (err) {
    console.error(problems)
    if (app && shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await app.close().catch(() => {})
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
