// Plays sound files in the real app, from a room, from its list of files and while looking elsewhere.
// Screenshots go to the folder given as the first argument. SOUNDS=<folder> also plays every file in
// that folder.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { silence, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-sound-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  let app = null
  try {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const attach = async (...files) => {
      await app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ filePaths })
      }, files)
      await page.getByRole('button', { name: 'Attach files' }).click()
      await page.locator('.sending-file').nth(files.length - 1).waitFor()
      await page.locator('.sending').getByRole('button', { name: 'Send', exact: true }).click()
      await page.locator('.sending-file').first().waitFor({ state: 'detached' })
    }
    const createRoom = async (name) => {
      await page.getByRole('button', { name: 'Add to Rooms' }).click()
      await page.getByRole('menuitem', { name: 'New room' }).click()
      const dialog = page.locator('dialog')
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      await dialog.getByRole('button', { name: 'Create' }).click()
      await dialog.waitFor({ state: 'detached' })
    }

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await createRoom('Garden')
    await createRoom('Music')
    await page.getByRole('heading', { name: 'Music' }).waitFor()

    const cover = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 })
      const pen = canvas.getContext('2d')
      pen.fillStyle = '#345995'
      pen.fillRect(0, 0, 600, 400)
      pen.fillStyle = '#f4d6c0'
      pen.arc(300, 170, 90, 0, 7)
      pen.fill()
      pen.fillRect(0, 290, 600, 14)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const make = (name, data) => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, data)
      return file
    }
    const song = make('song.mp3', silence({ seconds: 95, title: 'Harbor Lights', artist: 'The Ferrymen', cover: Buffer.from(cover, 'base64') }))
    const talk = make('talk.mp3', silence({ seconds: 20, title: 'Tomatoes, part 1', artist: 'Dana Fox' }))
    const broken = make('broken.mp3', 'not a sound')
    await attach(song, talk, broken)

    // What it is shows before anybody plays it.
    const card = (name) => page.getByRole('group', { name, exact: true })
    const first = card('Harbor Lights')
    const time = (el, text) => el.locator('.sound-time', { hasText: text }).waitFor()
    await first.getByText('The Ferrymen').waitFor()
    await time(first, /^1:35$/)
    assert.equal(await until(() => first.locator('img').evaluate((img) => img.naturalWidth), 'the cover shows'), 256)
    await time(card('Tomatoes, part 1'), /^0:20$/)
    await card('broken.mp3').waitFor()
    await shot('1-room')

    await first.getByRole('button', { name: 'Play Harbor Lights' }).click()
    await time(first, /^0:0[1-9] \/ 1:35$/)
    await first.getByLabel('Position').fill('40')
    await time(first, /^0:4\d \/ 1:35$/)
    await shot('2-playing')
    await first.getByRole('button', { name: 'Pause Harbor Lights' }).click()
    const paused = await first.locator('.sound-time').textContent()
    await page.waitForTimeout(1300)
    assert.equal(await first.locator('.sound-time').textContent(), paused)
    await first.getByRole('button', { name: 'Play Harbor Lights' }).click()

    // It goes on in another room, with the way back.
    const bar = page.getByRole('group', { name: 'Now playing' })
    assert.equal(await bar.isVisible(), false)
    await page.locator('.room-row', { hasText: 'Garden' }).click()
    await bar.getByText('Harbor Lights').waitFor()
    await bar.getByText(/^0:4\d \/ 1:35$/).waitFor()
    await shot('3-another-room')
    await bar.getByRole('button', { name: 'Pause Harbor Lights' }).click()
    await bar.getByRole('button', { name: 'Play Harbor Lights' }).click()
    await bar.getByRole('button', { name: /The Ferrymen/ }).click()
    await page.locator('.message.flash', { has: first }).waitFor()
    await bar.waitFor({ state: 'hidden' })
    await first.getByRole('button', { name: 'Pause Harbor Lights' }).waitFor()

    // Only one at a time.
    await card('Tomatoes, part 1').getByRole('button', { name: 'Play Tomatoes, part 1' }).click()
    await time(card('Tomatoes, part 1'), /^0:0[1-9] \/ 0:20$/)
    await first.getByRole('button', { name: 'Play Harbor Lights' }).waitFor()

    // What only claims to be a sound says so, and can be saved.
    await card('broken.mp3').getByRole('button', { name: 'Play broken.mp3' }).click()
    await card('broken.mp3').getByText('can’t be played here').waitFor()
    const saved = path.join(dir, 'saved.mp3')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ filePath })
    }, saved)
    await first.getByRole('button', { name: /^Save song\.mp3/ }).click()
    await page.getByText('Saved song.mp3').waitFor()
    assert(fs.readFileSync(saved).equals(fs.readFileSync(song)))

    // From the list of files, while another room is open.
    await page.getByRole('button', { name: /^About / }).click()
    await page.getByRole('button', { name: 'Files', exact: true }).click()
    const listed = page.locator('.shared-main', { hasText: 'Harbor Lights' })
    await listed.click()
    await time(first, /^0:0[1-9] \/ 1:35$/)
    assert.equal(await listed.getAttribute('title'), 'Pause Harbor Lights')
    await shot('4-list')

    if (process.env.SOUNDS) {
      const files = fs.readdirSync(process.env.SOUNDS).map((f) => path.join(process.env.SOUNDS, f))
      for (const file of files) {
        await attach(file)
        const added = page.locator('.message .sound').last()
        await until(async () => (await added.locator('.sound-main strong').getAttribute('title')) === path.basename(file), file)
        const before = await added.innerText()
        await added.locator('.sound-play').click()
        await until(async () => /^0:0[1-9]/.test(await added.locator('.sound-time').textContent()) || (await added.locator('.form-error').textContent()), 'plays ' + file)
        console.log(path.basename(file), JSON.stringify(before), '->', JSON.stringify(await added.innerText()))
      }
      await first.getByRole('button', { name: 'Play Harbor Lights' }).click()
      await time(first, /^0:0[1-9]/)
    }

    // It stops when the message is removed, also while looking elsewhere.
    await page.locator('.room-row', { hasText: 'Garden' }).click()
    await bar.waitFor()
    await page.evaluate(async () => {
      const { result } = await window.bridge.call('state', { selected: localStorage.getItem('community') })
      const { id, rooms } = result.communities[0]
      const { result: found } = await window.bridge.call('messages', { room: rooms.find((r) => r.name === 'Music').id }, id)
      await window.bridge.call('remove', { id: found.messages.find((m) => m.files.some((f) => f.name === 'song.mp3')).id }, id)
    })
    await bar.waitFor({ state: 'hidden' })

    assert.deepEqual(problems, [])
    console.log('ok: sounds play in the chat')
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
