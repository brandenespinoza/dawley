// Sends photos in the real app: large ones get smaller, those of an iPhone become a JPEG, and the rest
// stays as it is. Screenshots go to the folder given as the first argument. PHOTOS=<file>,<file> also
// sends photos of your own, and prints how large they were before and after.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-photos-'))
const temp = path.join(dir, 'temp') // where the app puts what it makes
const own = (process.env.PHOTOS || '').split(',').filter(Boolean)

// 300 by 400 pixels once it is upright: red, green, blue and white quarters in Display P3, with a place.
const PHONE = path.join(__dirname, 'phone.heic')
// What those colors are in sRGB, the usual ones.
const COLORS = [[217, 42, 23], [0, 163, 40], [29, 71, 197], [255, 255, 255]]

// Noise, which compresses badly, as a picture of that type and size.
const noise = (page, width, height, type, clear = false) =>
  page.evaluate(async ([width, height, type, clear]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const pen = canvas.getContext('2d')
    const all = new ImageData(width, height)
    for (let i = 0; i < all.data.length; i++) all.data[i] = i % 4 === 3 ? (clear ? 120 : 255) : Math.random() * 255
    pen.putImageData(all, 0, 0)
    return canvas.toDataURL(type, 0.95).split(',')[1]
  }, [width, height, type, clear])

// The details of a photo, with a place, as a camera puts them into a JPEG.
function withPlace(jpeg) {
  const tiff = Buffer.alloc(26)
  tiff.write('II*\0', 0, 'latin1')
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(1, 8)
  tiff.writeUInt16LE(0x8825, 10)
  tiff.writeUInt16LE(4, 12)
  tiff.writeUInt32LE(1, 14)
  tiff.writeUInt32LE(0, 18)
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const head = Buffer.from([0xff, 0xe1, 0, body.length + 2])
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)])
}

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  let app = null
  try {
    fs.mkdirSync(temp)
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [...(process.env.APP ? [] : [root]), '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: process.env.APP || require('electron'), args, colorScheme: 'light' })
    await app.evaluate(({ app }, temp) => app.setPath('temp', temp), temp)
    const page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = async (name) => shots && (await page.waitForTimeout(400), await page.screenshot({ path: path.join(shots, name + '.png') }))

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: 'Add to Rooms' }).click()
    await page.getByRole('menuitem', { name: 'New room' }).click()
    const dialog = page.locator('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('General')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()

    const file = (name, data) => {
      fs.writeFileSync(path.join(dir, name), data)
      return path.join(dir, name)
    }
    const draw = async (...how) => Buffer.from(await noise(page, ...how), 'base64')
    const sending = page.locator('dialog.sending')
    const choose = (files) =>
      app.evaluate(({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ filePaths })
      }, files)
    // Sends one file. Returns its name, and what arrived in the message.
    const send = async (from, name) => {
      const before = await page.locator('.message .picture img').count()
      await choose([from])
      await page.getByRole('button', { name: 'Attach files' }).click()
      await sending.waitFor()
      // At once, so while it is still being prepared.
      await page.keyboard.press('Enter')
      await sending.waitFor({ state: 'detached' })
      await until(async () => (await page.locator('.message .picture img').count()) === before + 1, 'the picture is there')
      const picture = page.locator('.message .picture').last()
      const got = await picture.locator('img').evaluate(async (img) => {
        await img.decode()
        const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer())
        const [width, height] = [img.naturalWidth, img.naturalHeight]
        const canvas = Object.assign(document.createElement('canvas'), { width, height })
        const pen = canvas.getContext('2d', { willReadFrequently: true })
        pen.drawImage(img, 0, 0)
        const at = (x, y) => [...pen.getImageData(x * width, y * height, 1, 1).data].slice(0, 3)
        let text = ''
        for (const byte of bytes) text += String.fromCharCode(byte)
        return { width, height, data: btoa(text), corners: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)] }
      })
      const label = await picture.evaluate((el) => el.outerHTML)
      assert(label.includes(name), `${label} has the name ${name}`)
      return { ...got, data: Buffer.from(got.data, 'base64') }
    }
    const isJpeg = (data) => data.readUInt16BE(0) === 0xffd8
    const looksRight = (corners) =>
      corners.forEach((color, i) => color.forEach((part, j) => assert(Math.abs(part - COLORS[i][j]) < 14, `corner ${i} is ${color}`)))

    // A photo of an iPhone: a JPEG, the right way up, with the right colors, and without the place.
    let got = await send(PHONE, 'phone.jpg')
    assert(isJpeg(got.data))
    assert.deepEqual([got.width, got.height], [300, 400])
    looksRight(got.corners)
    assert(!got.data.includes('Exif'))
    await shot('1-iphone')

    // Also if it is called something else.
    got = await send(file('renamed.jpg', fs.readFileSync(PHONE)), 'renamed.jpg')
    assert(isJpeg(got.data))
    looksRight(got.corners)

    // Large ones get smaller, a panorama less so.
    const large = await draw(4032, 3024, 'image/jpeg')
    got = await send(file('large.jpg', large), 'large.jpg')
    assert.deepEqual([got.width, got.height], [2560, 1920])
    assert(got.data.length < large.length * 0.8)
    got = await send(file('wide.png', await draw(6000, 2000, 'image/png')), 'wide.jpg') // more than 20 MB
    assert.deepEqual([got.width, got.height], [4320, 1440])

    // Small and transparent ones stay as they are.
    for (const [name, data] of [
      ['small.jpg', await draw(500, 400, 'image/jpeg')],
      ['small.png', await draw(900, 700, 'image/png')],
      ['clear.png', await draw(1400, 1000, 'image/png', true)]
    ]) assert((await send(file(name, data), name)).data.equals(data), name + ' is the same')

    // Unless they say where they were taken.
    const placed = withPlace(await draw(500, 400, 'image/jpeg'))
    got = await send(file('placed.jpg', placed), 'placed.jpg')
    assert.deepEqual([got.width, got.height], [500, 400])
    assert(placed.includes('Exif') && !got.data.includes('Exif'))

    // One that can't be read is sent as a file.
    await choose([file('broken.heic', Buffer.concat([fs.readFileSync(PHONE).subarray(0, 200), Buffer.alloc(500)]))])
    await page.getByRole('button', { name: 'Attach files' }).click()
    await page.keyboard.press('Enter')
    await sending.waitFor({ state: 'detached' })
    await page.locator('.message .file', { hasText: 'broken.heic' }).waitFor()

    // Closing the window while photos are prepared, before and after sending.
    for (const key of ['Escape', 'Enter']) {
      await choose([path.join(dir, 'large.jpg'), PHONE])
      await page.getByRole('button', { name: 'Attach files' }).click()
      await sending.waitFor()
      const messages = await page.locator('.message').count()
      await page.keyboard.press(key)
      if (key === 'Enter') await sending.getByText('Preparing photos').waitFor()
      if (key === 'Enter') await page.keyboard.press('Escape')
      await sending.waitFor({ state: 'detached' })
      await page.waitForTimeout(1500)
      assert.equal(await page.locator('.message').count(), messages)
    }
    // Nothing that was made for sending is left behind.
    await until(() => !fs.readdirSync(temp).some((name) => name.startsWith('attachment-')), 'the copies are gone')

    // The option of a poll.
    await page.getByRole('button', { name: 'New poll' }).click()
    await dialog.getByLabel('Question').fill('Which one?')
    await dialog.getByLabel('Option 1').fill('This')
    await dialog.getByLabel('Option 2').fill('None')
    await choose([PHONE])
    await dialog.getByRole('button', { name: 'Picture', exact: true }).first().click()
    await dialog.getByRole('button', { name: 'Remove phone.jpg' }).waitFor()
    await dialog.getByRole('button', { name: 'Create poll' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.locator('.message', { hasText: 'Which one?' }).locator('img[src^="blob:"]').first().waitFor()

    // The icon of the community.
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Add community icon' }).click()
    await (await chooser).setFiles(PHONE)
    await dialog.getByAltText('Preview').waitFor()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await page.locator('.rail .tile .avatar img').waitFor()

    for (const photo of own) {
      const from = Date.now()
      const { width, height, data } = await send(photo, '')
      if (shots) fs.writeFileSync(path.join(shots, path.basename(photo) + '.sent.jpg'), data)
      console.log(`${path.basename(photo)}: ${fs.statSync(photo).size} -> ${data.length} bytes, ${width} x ${height}, ${Date.now() - from} ms`)
    }

    assert.deepEqual(problems, [])
    console.log('ok: photos get smaller, and those of iPhones can be seen')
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
