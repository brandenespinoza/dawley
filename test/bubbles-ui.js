// Which side a message is on, what fits into its bubble, and a narrow window that is used by touch, in the real app.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-bubbles-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  let app = null
  let ana = null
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
    const dialog = page.locator('dialog')
    const write = async (text, where = '.conversation') => {
      await page.locator(where + ' .composer textarea').fill(text)
      await page.keyboard.press('Enter')
    }
    const row = (text, where = '.conversation') => page.locator(where + ' .message', { hasText: text })
    // How far a bubble is from both sides of the list.
    const gaps = (message) =>
      until(() => message.evaluate((el) => {
        // The app draws a message again when the next one comes, so this one can be gone from the list.
        if (!el.isConnected) return null
        const list = el.closest('.messages').getBoundingClientRect()
        const bubble = el.querySelector('.bubble').getBoundingClientRect()
        return { left: bubble.left - list.left, right: list.right - bubble.right }
      }), 'a bubble to measure')
    const isRight = async (message) => {
      await message.waitFor()
      const { left, right } = await gaps(message)
      return right < left
    }
    const color = (message) => message.locator('.bubble').evaluate((el) => getComputedStyle(el).backgroundColor)

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await button('Add to Rooms').click()
    await page.getByRole('menuitem', { name: 'New room' }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('General')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Neighbors')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')
    await button('Close invite codes').click()
    const room = (await ana.state()).rooms.find((r) => r.name === 'General').id

    // A room: the person's own on the right in another color, and only the others with a name and a picture.
    await ana.send({ room, text: 'Who has the ladder?' })
    await ana.send({ room, text: 'The long one' })
    const theirs = row('Who has the ladder?')
    const second = row('The long one')
    assert.equal(await isRight(theirs), false)
    await second.waitFor()
    assert.equal(await theirs.locator('.byline .name').textContent(), 'Ana Ruiz')
    assert.equal(await second.locator('.byline').count(), 0, 'several in a row have the name once')
    await until(async () => (await theirs.locator('.face').evaluate((el) => getComputedStyle(el).visibility)) === 'hidden', 'and the picture once')
    assert.equal(await second.locator('.face').evaluate((el) => getComputedStyle(el).visibility), 'visible')
    await write('I do')
    const mine = row('I do')
    assert.equal(await isRight(mine), true)
    assert.equal(await mine.locator('.face, .byline').count(), 0)
    assert.equal(await mine.locator('.unseen').textContent(), 'You', 'a screen reader says whose it is')
    assert.equal(await second.locator('.unseen').textContent(), 'Ana Ruiz')
    assert.equal(await color(mine), 'rgb(253, 235, 239)')
    assert.notEqual(await color(theirs), await color(mine))
    assert.equal(await mine.locator('.stamp time').count(), 1)

    // What is in a bubble stays inside, however narrow the list is.
    const png = await page.evaluate(() => Object.assign(document.createElement('canvas'), { width: 1600, height: 900 }).toDataURL('image/png').split(',')[1])
    const files = [['a picture.png', 'image/png'], ['x'.repeat(80) + '.pdf', 'application/pdf']].map(([name, type]) => {
      fs.writeFileSync(path.join(dir, name), Buffer.from(png, 'base64'))
      return { path: path.join(dir, name), name, type }
    })
    const caption = 'It is a rather long caption, which must not make the bubble any wider than the picture is. '.repeat(3).trim()
    await ana.send({ room, text: caption, files: files.slice(0, 1) })
    const pictured = row('rather long caption')
    await pictured.locator('img:not(.avatar img)').waitFor()
    const [img, bubble] = await pictured.evaluate((el) => ['.picture img', '.bubble'].map((s) => el.querySelector(s).getBoundingClientRect().width))
    assert.equal(img, 420)
    assert.ok(bubble - img < 20, `the bubble goes with the picture, ${bubble}`)
    await ana.send({ room, text: 'W'.repeat(200), files: files.slice(1) })
    await ana.createPoll({ room, question: 'Where do we keep it?', options: [{ text: 'Cellar' }, { text: 'Shed' }], revote: true })
    await row('Where do we keep it?').waitFor()
    await shot('1-room')
    const overflow = () =>
      page.locator('.messages').evaluateAll((lists) =>
        lists.flatMap((list) => {
          const { left, right } = list.getBoundingClientRect()
          return [...list.querySelectorAll('.bubble, .bubble *')].filter((el) => {
            if (el.closest('.unseen, svg') || !el.offsetParent) return false
            const box = el.getBoundingClientRect()
            const around = el.closest('.bubble').getBoundingClientRect()
            return box.left < left || box.right > right || box.left < around.left - 1 || box.right > around.right + 1
          }).map((el) => el.className || el.tagName)
        })
      )
    assert.deepEqual(await overflow(), [])

    // A channel is one column on the left. So are its comments, a person's own too.
    await button('Add to Channels').click()
    await page.getByRole('menuitem', { name: 'New channel' }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('Announcements')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.locator('.room-title h1', { hasText: 'Announcements' }).waitFor()
    await write('The water is off on Monday')
    const post = row('The water is off')
    assert.equal(await isRight(post), false)
    assert.equal(await post.locator('.byline .name').textContent(), 'Dana Fox')
    await post.locator('.comments-link').click()
    await page.locator('.comments .composer textarea').waitFor()
    await write('From nine to noon', '.comments')
    const ownComment = row('From nine to noon', '.comments')
    assert.equal(await isRight(ownComment), false)
    assert.equal(await ownComment.locator('.byline .name').textContent(), 'Dana Fox')
    assert.equal(await ownComment.locator('.face').count(), 1)
    assert.equal(await color(ownComment), 'rgb(253, 235, 239)')
    const channel = (await ana.state()).rooms.find((r) => r.name === 'Announcements').id
    const parent = (await ana.messages({ room: channel })).messages[0].id
    await ana.send({ room: channel, parent, text: 'Thanks' })
    assert.equal(await isRight(row('Thanks', '.comments')), false)
    assert.deepEqual(await overflow(), [])
    await shot('2-comments')
    // In a narrow list the tools are over the edge of a bubble. They must not cover the message above.
    await write('Fill a few bottles', '.comments')
    await row('Fill a few bottles', '.comments').waitFor()
    await write('Or ask me for some', '.comments')
    await row('Or ask me for some', '.comments').waitFor()
    await row('Fill a few bottles', '.comments').locator('.stamp').hover()
    await until(async () => (await row('Fill a few bottles', '.comments').locator('.message-tools').evaluate((el) => getComputedStyle(el).opacity)) === '1', 'its own tools are shown')
    await post.locator('.comments-link').click()

    // As narrow as on a phone, and without a pointer that hovers: a tap shows what can be done.
    await page.locator('.row', { hasText: 'General' }).click()
    await row('Where do we keep it?').waitFor()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 844, deviceScaleFactor: 1, mobile: false })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await until(() => page.evaluate(() => matchMedia('(hover: none)').matches), 'nothing hovers')
    assert.ok((await page.locator('.messages').evaluate((el) => el.clientWidth)) < 420)
    assert.deepEqual(await overflow(), [])
    const tools = mine.locator('.message-tools')
    const seen = () => tools.evaluate((el) => getComputedStyle(el).opacity + getComputedStyle(el).pointerEvents)
    await mine.scrollIntoViewIfNeeded()
    assert.equal(await seen(), '0none')
    const { x, y, width, height } = await mine.locator('.bubble').boundingBox()
    const touchPoints = [{ x: x + width / 2, y: y + height / 2 }]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await until(async () => (await seen()) === '1auto', 'a tap shows the tools')
    await shot('3-narrow')
    await tools.getByRole('button', { name: 'React' }).click()
    await page.getByRole('menuitem', { name: '👍' }).click()
    await mine.locator('.reaction.mine').waitFor()
    await cdp.send('Emulation.clearDeviceMetricsOverride')

    assert.deepEqual(problems, [])
    console.log('The bubbles work.')
  } finally {
    if (ana) await ana.close()
    if (app) await app.close()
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
