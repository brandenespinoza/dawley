// The line above the first unread message, and the way to the newest one, in the real app: in a room, in a
// channel, with pictures, with a very long list, and in a private conversation.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-unread-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  let app = null
  let cat = null
  try {
    cat = new Client(path.join(dir, 'cat'), { bootstrap: testnet.bootstrap, maintainDelay: 300, linger: 300, syncDelay: 50 })
    cat.on('error', (err) => problems.push('cat: ' + err.message))
    await cat.open()
    const street = await cat.create({ community: 'Maple Street', name: 'Cat Ortiz' })
    const home = cat.get(street)
    const general = await home.createRoom({ kind: 'room', name: 'General' })
    const say = async (room, ...texts) => {
      let id
      for (const text of texts) id = await home.send({ room, text })
      return id
    }
    const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `Line ${from + i}.`)
    await say(general, ...lines(1, 80))

    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'ann'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const list = page.locator('.messages')
    const line = page.locator('.unread-line')
    const down = page.locator('.to-newest')
    const message = (text) => page.locator('.message', { has: page.getByText(text, { exact: true }) })
    const row = (name) => page.locator('.room-row', { hasText: name })
    const go = async (name) => {
      await row(name).click()
      await page.locator('.room-title h1', { hasText: name }).waitFor()
      // The list follows a moment after the title. Only News has this post.
      await until(async () => (await message('Water is off on Monday').count()) === (name === 'News' ? 1 : 0), name + ' is shown')
    }
    const count = async (name, n) => {
      if (n) await row(name).locator('.unread', { hasText: String(n) }).waitFor()
      else await row(name).locator('.unread').waitFor({ state: 'detached' })
    }
    const isAtEnd = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 5)
    // How far the line is below the top of the list, and the message right after it.
    const place = () =>
      line.evaluate((el) => ({
        top: Math.round(el.getBoundingClientRect().top - el.closest('.messages').getBoundingClientRect().top),
        next: el.nextElementSibling.querySelector('.text, .poll')?.textContent
      }))
    const toEnd = () => list.evaluate((el) => el.scrollTo(0, el.scrollHeight))

    // What was written before somebody joined is not new to them.
    const join = page.locator('form', { hasText: 'Invite code' })
    await join.getByLabel('Invite code').fill(await home.createInvite({ label: 'Test' }))
    await join.getByLabel('Your name').fill('Ann Lee')
    await join.getByRole('button', { name: 'Join' }).click()
    await message('Line 80.').waitFor()
    await until(isAtEnd, 'it opens at the newest message')
    assert.equal(await line.count(), 0)
    assert.equal(await down.isVisible(), false)
    await count('General', 0)

    // Another place, with fewer new messages than fit.
    const news = await home.createRoom({ kind: 'channel', name: 'News' })
    await say(news, 'Water is off on Monday')
    await count('News', 1)
    await go('News')
    await message('Water is off on Monday').waitFor()
    assert.equal((await place()).next, 'Water is off on Monday')
    await count('News', 0)
    assert.equal(await line.count(), 1, 'it stays once that is read')

    // More than fit: it opens at the line, and only what was on screen is read.
    await say(general, ...lines(81, 200))
    await count('General', '99+')
    await go('General')
    await line.waitFor()
    assert.deepEqual(await place(), { top: 56, next: 'Line 81.' })
    assert.equal(await message('Line 80.').count(), 1)
    assert.equal(await message('Line 81.').locator('.byline').count(), 1, 'the name is there again below the line')
    await page.waitForTimeout(500)
    await count('General', '99+')
    await down.locator('.unread').waitFor()
    await shot('1-room')

    // The line and the list stay when more arrives, also when that is more than a page.
    await say(general, ...lines(201, 290))
    await until(async () => (await message('Line 290.').count()) === 1, 'it arrives')
    assert.deepEqual(await place(), { top: 56, next: 'Line 81.' })

    // Leaving in between keeps the rest new.
    await message('Line 150.').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await page.waitForTimeout(500)
    await go('News')
    await until(async () => (await line.count()) === 0, 'nothing is new there')
    await go('General')
    await line.waitFor()
    assert.deepEqual(await place(), { top: 56, next: 'Line 151.' })

    // Without the message below it, the line goes to the next one.
    const gone = (await home.messages({ room: general, limit: 200 })).messages.find((m) => m.text === 'Line 151.')
    await home.remove({ id: gone.id })
    await until(async () => (await place()).next === 'Line 152.', 'it moves')

    // To the newest one, by button. The line is still further up.
    await down.click()
    await until(isAtEnd, 'it is at the end')
    await down.waitFor({ state: 'hidden' })
    await count('General', 0)
    assert.equal((await place()).next, 'Line 152.')
    await say(general, 'And another')
    await message('And another').waitFor()
    await until(isAtEnd, 'it follows')
    await count('General', 0)

    // Search leads elsewhere, and what comes by on the way stays new.
    await go('News')
    await say(general, ...lines(291, 390))
    await count('General', '99+')
    await page.getByLabel('Search messages').fill('Line 10.')
    await page.locator('.sidebar .row', { hasText: 'Line 10.' }).first().click()
    await until(() => message('Line 10.').evaluate((el) => el.classList.contains('flash')), 'it is found')
    await page.getByLabel('Search messages').fill('')
    await page.waitForTimeout(500)
    await go('News')
    await go('General')
    await line.waitFor()
    assert.deepEqual(await place(), { top: 56, next: 'Line 291.' })
    // Writing something leads to the end.
    await page.locator('.message-view > .composer textarea').fill('My answer')
    await page.keyboard.press('Enter')
    await message('My answer').waitFor()
    await until(isAtEnd, 'it shows what was sent')
    await count('General', 0)
    await go('News')
    await go('General')
    await message('My answer').waitFor()
    assert.equal(await line.count(), 0, 'nothing is new')
    await until(isAtEnd, 'it opens at the newest message')

    // Pictures that load later do not push the line away.
    await go('News')
    await message('Water is off on Monday').waitFor()
    await go('General')
    const png = await page.evaluate(() => Object.assign(document.createElement('canvas'), { width: 800, height: 700 }).toDataURL('image/png').split(',')[1])
    const files = ['one.png', 'two.png', 'three.png', 'four.png'].map((name) => {
      fs.writeFileSync(path.join(dir, name), Buffer.from(png, 'base64'))
      return { path: path.join(dir, name), name, type: 'image/png' }
    })
    for (const file of files) await home.send({ room: news, text: 'This is ' + file.name, files: [file] })
    await count('News', 4)
    await go('News')
    await until(async () => (await page.locator('.message .picture img').count()) === 4, 'the pictures load')
    await page.waitForTimeout(300)
    assert.deepEqual(await place(), { top: 56, next: 'This is one.png' })
    await shot('2-channel')

    // Home and back is somewhere else too.
    await toEnd()
    await count('News', 0)
    await page.locator('.rail').getByRole('button', { name: 'Home' }).click()
    await say(news, 'Water is back')
    await page.locator('.home-body').getByText('Water is back').click()
    await message('Water is back').waitFor()
    assert.equal((await place()).next, 'Water is back')

    // A private conversation, which stays as it is while something else is on screen.
    const ann = (await cat.state({ selected: street })).communities[0].members.find((m) => m.name === 'Ann Lee').key
    await until(() => cat.chats.world.communities.some((c) => c.members.has(ann)), 'cat can write to ann')
    await cat.chatSend({ key: ann, text: 'Hi Ann' })
    const messages = page.locator('.rail').getByRole('button', { name: /^Messages/ })
    await messages.click()
    await page.getByRole('button', { name: 'Accept' }).click()
    await page.locator('.message-view > .composer textarea').fill('Hi Cat')
    await page.keyboard.press('Enter')
    await message('Hi Cat').waitFor()
    assert.equal(await line.count(), 0)
    await page.locator('.rail').getByRole('button', { name: 'Maple Street' }).click()
    await row('General').waitFor()
    await until(async () => (await cat.chat({ key: ann })).status === 'open', 'cat may go on')
    for (const text of lines(1, 70)) await cat.chatSend({ key: ann, text })
    await page.locator('.rail').getByRole('button', { name: 'Messages, 70 unread' }).waitFor()
    await messages.click()
    await line.waitFor()
    assert.deepEqual(await place(), { top: 56, next: 'Line 1.' })
    await shot('3-private')
    await down.click()
    await page.locator('.rail').getByRole('button', { name: 'Messages', exact: true }).waitFor()
    await page.locator('.rail').getByRole('button', { name: 'Maple Street' }).click()
    await row('General').waitFor()
    await messages.click()
    await message('Line 70.').waitFor()
    await until(isAtEnd, 'it opens at the newest message')
    assert.equal(await line.count(), 0)

    // As narrow as on a phone, in the dark.
    await cat.chatSend({ key: ann, text: 'One more thing' })
    await message('One more thing').waitFor()
    await page.locator('.rail').getByRole('button', { name: 'Maple Street' }).click()
    await go('News')
    await say(general, ...lines(391, 430))
    await count('General', 40)
    await page.emulateMedia({ colorScheme: 'dark' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(700, 700))
    await go('General')
    await line.waitFor()
    assert.deepEqual(await place(), { top: 56, next: 'Line 391.' })
    assert.equal(await list.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
    await shot('4-narrow-dark')

    // Nothing that is on screen goes away while many more arrive, one after the other.
    const first = () => list.evaluate((el) => el.querySelector('.message .text').textContent)
    const oldest = await first()
    await say(general, ...lines(431, 640))
    await message('Line 640.').waitFor()
    assert.equal(await first(), oldest)
    assert.deepEqual(await place(), { top: 56, next: 'Line 391.' })

    assert.deepEqual(problems, [])
    console.log('The line above unread messages works.')
  } finally {
    if (app) await app.close()
    if (cat) await cat.close()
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
