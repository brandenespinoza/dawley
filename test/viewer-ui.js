// Opens pictures and videos over the whole window in the real app, from a room and from its lists.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-viewer-'))

// Records two seconds of a moving drawing, wider than it is high.
const record = (page, type) =>
  page.evaluate(async (type) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
    const pen = canvas.getContext('2d')
    let at = 0
    const timer = setInterval(() => {
      pen.fillStyle = '#345995'
      pen.fillRect(0, 0, 640, 360)
      pen.fillStyle = '#f4d6c0'
      pen.beginPath()
      pen.arc(80 + (at += 8), 180, 60, 0, 7)
      pen.fill()
    }, 33)
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type })
    const parts = []
    recorder.ondataavailable = (e) => parts.push(e.data)
    const stopped = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start()
    await new Promise((resolve) => setTimeout(resolve, 2000))
    recorder.stop()
    await stopped
    clearInterval(timer)
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
    let text = ''
    for (const b of bytes) text += String.fromCharCode(b)
    return btoa(text)
  }, type)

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
    const viewer = page.locator('dialog.viewer')
    const closed = () => viewer.waitFor({ state: 'detached' })
    const attach = async (...files) => {
      await app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ filePaths })
      }, files)
      await page.getByRole('button', { name: 'Attach files' }).click()
      await page.locator('.chip').nth(files.length - 1).waitFor()
      await page.getByRole('button', { name: 'Send', exact: true }).click()
    }
    // Whether it touches two opposite sides of the space it has, and keeps its shape.
    const fills = async (tag, ratio) => {
      const [box, stage] = await viewer.locator('.viewer-stage').evaluate((el, tag) => {
        const size = (e) => (({ width, height }) => ({ width, height }))(e.getBoundingClientRect())
        return [size(el.querySelector(tag)), size(el)]
      }, tag)
      assert(Math.abs(box.width / box.height - ratio) < 0.02, 'keeps its shape')
      assert(box.width <= stage.width + 1 && box.height <= stage.height + 1, 'fits')
      assert(Math.abs(box.width - stage.width) < 2 || Math.abs(box.height - stage.height) < 2, 'as large as possible')
      const whole = await viewer.evaluate((el) => [el.clientWidth === innerWidth, el.clientHeight === innerHeight])
      assert.deepEqual(whole, [true, true])
    }

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: 'New room' }).click()
    const dialog = page.locator('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('General')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('textbox', { name: 'Message' }).waitFor()

    // A picture that is smaller than the window.
    const picture = path.join(dir, 'garden.png')
    const drawn = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 300, height: 200 })
      const pen = canvas.getContext('2d')
      pen.fillStyle = '#4a6318'
      pen.fillRect(0, 0, 300, 200)
      pen.fillStyle = '#f4d6c0'
      pen.fillRect(100, 50, 100, 100)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    fs.writeFileSync(picture, Buffer.from(drawn, 'base64'))
    await attach(picture)
    const open = page.getByRole('button', { name: 'garden.png' })
    await open.click()
    await viewer.locator('img').waitFor()
    await fills('img', 1.5)
    await shot('1-picture')

    const saved = path.join(dir, 'saved.png')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ filePath })
    }, saved)
    await viewer.getByRole('button', { name: 'Save' }).click()
    await viewer.getByText('Saved garden.png').waitFor()
    assert(fs.readFileSync(saved).equals(fs.readFileSync(picture)))
    await page.keyboard.press('Escape')
    await closed()
    await open.click()
    await viewer.locator('img').click() // on the picture itself, nothing happens
    await page.waitForTimeout(200)
    await viewer.locator('.viewer-stage').click({ position: { x: 5, y: 200 } })
    await closed()

    // Videos, among them one that only claims to be one.
    const clip = path.join(dir, 'clip.webm')
    fs.writeFileSync(clip, Buffer.from(await record(page, 'video/webm;codecs=vp8'), 'base64'))
    const broken = path.join(dir, 'broken.mp4')
    fs.writeFileSync(broken, 'not a video')
    const files = [clip, broken]
    // Such as a phone makes. Given by hand, because Chromium for tests cannot always make one.
    if (process.env.PHONE_VIDEO) files.push(process.env.PHONE_VIDEO)
    await attach(...files)
    await page.getByRole('button', { name: 'Play clip.webm' }).or(page.locator('.file', { hasText: 'clip.webm' })).first().waitFor()
    await shot('2-room')
    await page.locator('.file', { hasText: 'clip.webm' }).click()
    const playing = () => viewer.locator('video').evaluate((v) => v.currentTime > 0.3)
    await until(playing, 'the video plays')
    await fills('video', 16 / 9)
    await shot('3-video')
    await viewer.getByRole('button', { name: 'Close' }).click()
    await closed()
    await page.locator('.still', { has: page.locator('video') }).waitFor()
    const [frame, still] = await page.locator('.still').evaluate((el) => [el.offsetWidth, el.querySelector('video').offsetWidth])
    assert.equal(frame, still)
    await shot('4-still')

    await page.locator('.file', { hasText: 'broken.mp4' }).click()
    await viewer.getByText('can’t be played here').waitFor()
    await page.keyboard.press('Escape')
    await closed()
    if (process.env.PHONE_VIDEO) {
      await page.locator('.file', { hasText: path.basename(process.env.PHONE_VIDEO) }).click()
      await until(playing, 'the video from a phone plays')
      await page.keyboard.press('Escape')
      await closed()
    }

    // From the lists of what was shared, with the way back to the message.
    await page.getByRole('button', { name: /^About / }).click()
    await page.locator('.thumb').click()
    await viewer.locator('img').waitFor()
    await viewer.getByRole('button', { name: 'Show the message' }).click()
    await closed()
    await page.locator('.message.flash', { has: open }).waitFor()
    await page.getByRole('button', { name: 'Files', exact: true }).click()
    await page.locator('.shared-main', { hasText: 'clip.webm' }).click()
    await until(playing, 'the video plays from the list')
    await page.keyboard.press('Escape')
    await closed()

    // It closes by itself when the message is removed, for example by a moderator.
    await open.first().click()
    await viewer.locator('img').waitFor()
    await page.evaluate(async () => {
      const { result } = await window.bridge.call('state', { selected: localStorage.getItem('community') })
      const { id, rooms } = result.communities[0]
      const { result: found } = await window.bridge.call('messages', { room: rooms[0].id }, id)
      await window.bridge.call('remove', { id: found.messages.find((m) => m.files.some((f) => f.name === 'garden.png')).id }, id)
    })
    await closed()

    assert.deepEqual(problems, [])
    console.log('ok: pictures and videos open over the whole window')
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
