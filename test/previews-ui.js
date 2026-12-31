// Previews of links in the real app: while writing, under messages, taken away and turned off.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-previews-'))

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

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    const dialog = page.locator('dialog')
    const make = async (kind, name) => {
      await page.getByRole('button', { name: kind === 'room' ? 'Add to Rooms' : 'Add to Channels' }).click()
      await page.getByRole('menuitem', { name: 'New ' + kind }).click()
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      await dialog.getByRole('button', { name: 'Create' }).click()
      await dialog.waitFor({ state: 'detached' })
    }
    await make('room', 'General')

    // Websites that this test makes up. What the app does with real ones is in preview.test.js.
    const draw = (width, height) =>
      page.evaluate(([width, height]) => {
        const canvas = Object.assign(document.createElement('canvas'), { width, height })
        const pen = canvas.getContext('2d')
        const sky = pen.createLinearGradient(0, 0, 0, height)
        sky.addColorStop(0, '#f4d6c0')
        sky.addColorStop(1, '#f9efe2')
        pen.fillStyle = sky
        pen.fillRect(0, 0, width, height)
        for (let i = 0; i < 5; i++) {
          pen.fillStyle = ['#7d9a3c', '#4a6318', '#a5b86a', '#62802a', '#385010'][i]
          pen.beginPath()
          pen.ellipse(width * (0.1 + i * 0.2), height, width * 0.17, height * (0.35 + (i % 3) * 0.12), 0, 0, 7)
          pen.fill()
        }
        return canvas.toDataURL('image/png').split(',')[1]
      }, [width, height])
    const picture = async (...size) => ({ type: 'image/png', data: await draw(...size) })
    const pages = {
      'https://www.example.com/garden-day': { title: 'Garden day on Maple Street: how to join', about: 'Saturday from 10 to 4. Bring gloves and a friend, we have the soil, the seeds and the lemonade.', image: await picture(1200, 630) },
      'https://example.org/tools': { title: 'Tool library', about: 'Borrow a ladder instead of buying one.', image: await picture(400, 400) },
      'https://example.net/minutes': { title: 'Minutes of the last meeting', about: '', image: null },
      'https://example.net/nothing': null
    }
    await app.evaluate(({ ipcMain }, pages) => {
      const real = ipcMain._invokeHandlers.get('call')
      global.asked = []
      // The first page only answers once the test has seen that the app waits for it.
      const first = new Promise((resolve) => (global.answer = resolve))
      ipcMain.removeHandler('call')
      ipcMain.handle('call', async (event, method, args, community) => {
        if (method !== 'linkPreview') return real(event, method, args, community)
        global.asked.push(args.url)
        await first
        await new Promise((resolve) => setTimeout(resolve, 300))
        return { result: pages[args.url] && { url: args.url, ...pages[args.url] } }
      })
    }, pages)
    const asked = () => app.evaluate(() => global.asked)

    const input = page.getByRole('textbox', { name: 'Message' })
    const draft = page.locator('.link-draft')
    const message = (text) => page.locator('.message', { hasText: text })
    const loaded = (card) => until(() => card.locator('img').evaluate((img) => img.naturalWidth > 0), 'the picture shows')

    // The preview shows while writing, and then under the message.
    await input.fill('Who is coming on Saturday? https://www.example.com/garden-day')
    await draft.getByText('Getting a preview of example.com').waitFor()
    await app.evaluate(() => global.answer())
    await loaded(draft.locator('.link-card'))
    await shot('1-writing')
    await input.press('Enter')
    const wide = message('Who is coming').locator('.link-card.wide')
    await loaded(wide)
    assert.equal(await wide.getAttribute('href'), 'https://www.example.com/garden-day')
    await wide.getByText('example.com', { exact: true }).waitFor()
    assert.equal(await message('Who is coming').locator('.text a').count(), 1, 'the link stays in the text')
    assert(await draft.isHidden())
    assert.equal(await input.inputValue(), '')

    // Sent at once: the message waits for its preview.
    await input.fill('You can borrow tools here: https://example.org/tools')
    await input.press('Enter')
    const small = message('You can borrow').locator('.link-card:not(.wide)')
    await loaded(small)
    await input.fill('https://example.net/minutes')
    await input.press('Enter')
    await message('Minutes of the last meeting').waitFor()
    await shot('2-sent')

    // A page without anything to show.
    await input.fill('empty https://example.net/nothing')
    await input.press('Enter')
    await message('empty').waitFor()
    assert.equal(await message('empty').locator('.link-card').count(), 0)

    // Taken away before sending.
    await input.fill('bare https://example.org/tools')
    await draft.locator('.link-card').waitFor()
    await draft.getByRole('button', { name: 'Remove preview' }).click()
    assert(await draft.isHidden())
    await input.press('Enter')
    await message('bare').waitFor()
    assert.equal(await message('bare').locator('.link-card').count(), 0)

    // Clicking it opens the link outside of the app.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (url) => (global.opened = url)
    })
    await wide.click()
    await until(async () => (await app.evaluate(() => global.opened)) === 'https://www.example.com/garden-day', 'the link opens')

    // An edit that takes the link out takes the preview along.
    await message('Minutes of the last').hover()
    await message('Minutes of the last').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    await input.fill('Never mind')
    await input.press('Enter')
    await message('Never mind').waitFor()
    assert.equal(await message('Never mind').locator('.link-card').count(), 0)

    // Without previews, no website is asked.
    await page.locator('.me').click()
    await page.getByRole('switch', { name: 'Link previews' }).click()
    await page.locator('#you-previews:not(:checked)').waitFor()
    await shot('3-turned-off')
    const before = (await asked()).length
    await input.fill('quiet https://www.example.com/garden-day?new')
    await input.press('Enter')
    await message('quiet').waitFor()
    assert.equal((await asked()).length, before)
    assert.equal(await message('quiet').locator('.link-card').count(), 0)
    assert.equal(await page.locator('.link-card').count(), 2, 'the others stay')

    assert.deepEqual(problems, [])
    console.log('previews UI: ok')
  } finally {
    if (app) await app.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
