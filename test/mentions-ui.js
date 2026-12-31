// Tagging people in a real app window: choosing them while writing, in captions and comments, what the
// tagged person sees, on Home too, and blocked people. Screenshots go to the folder given as the
// first argument.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-mentions-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const people = []
  let app = null
  const person = async (name) => {
    const p = new Client(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300, linger: 300, syncDelay: 50 })
    p.on('error', (err) => problems.push(name + ': ' + err.message))
    await p.open()
    people.push(p)
    return p
  }

  try {
    const cat = await person('cat')
    const street = await cat.create({ community: 'Maple Street', name: 'Cat Ortiz' })
    const here = cat.get(street)
    const invite = await here.createInvite({ label: 'Test' })
    const news = await here.createRoom({ kind: 'channel', name: 'Announcements', comments: true })
    const general = await here.createRoom({ kind: 'room', name: 'General' })
    const post = await here.send({ room: news, text: 'The street party is on Saturday' })
    const bob = await person('bob')
    const his = await bob.join({ invite, name: 'Bob Tran' })
    await until(async () => (await bob.state()).communities[0].status === 'ready', 'bob joins')

    const args = [root, '--storage', path.join(dir, 'ann'), '--bootstrap', testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    if (shots) args.push('--force-device-scale-factor=2')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const join = page.locator('form', { hasText: 'Invite code' })
    await join.getByLabel('Invite code').fill(invite)
    await join.getByLabel('Your name').fill('Ann Lee')
    await join.getByRole('button', { name: 'Join' }).click()
    const row = (name) => page.locator('.room-row', { hasText: name })
    const tile = (name) => page.locator('.rail').getByRole('button', { name })
    await row('General').click()
    await page.getByRole('heading', { name: 'General' }).waitFor()
    const member = async (name) => (await cat.state({ selected: street })).communities[0].members.find((m) => m.name === name)
    await until(() => member('Ann Lee'), 'cat sees ann')
    const [ann, bobKey] = [(await member('Ann Lee')).key, bob.account.member]
    const tagAnn = { mentions: [{ key: ann, name: 'Ann Lee' }] }

    // Choosing somebody with the keyboard. Enter does not send yet.
    const box = page.locator('.message-view > .composer textarea')
    const list = page.getByRole('listbox', { name: 'People to tag' })
    const options = list.getByRole('option')
    await box.click()
    await page.keyboard.type('Thanks @')
    await options.nth(1).waitFor()
    assert.deepEqual((await options.locator('span:last-child').allTextContents()), ['Bob Tran', 'Cat Ortiz'], 'everybody else')
    await shot('1-choose')
    await page.keyboard.type('or')
    await until(async () => (await options.count()) === 1, 'finds a last name')
    await page.keyboard.press('Enter')
    assert.equal(await box.inputValue(), 'Thanks @Cat Ortiz ')
    assert.equal(await list.count(), 0)
    await page.keyboard.type('and @b')
    await options.first().waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await list.count(), 0, 'Escape closes it')
    await page.keyboard.type('o')
    assert.equal(await list.count(), 0, 'and it stays closed')
    await page.keyboard.press('Enter')
    const mine = page.locator('.message', { hasText: 'Thanks @Cat Ortiz and @bo' })
    await mine.locator('.tag').waitFor()
    assert.deepEqual(await mine.locator('.tag').allTextContents(), ['@Cat Ortiz'])
    const catSees = () => cat.state().then((s) => s.communities[0].mentions)
    await until(async () => (await catSees()).length === 1, 'cat hears of it')
    await mine.locator('.tag').click()
    await page.locator('.person h3', { hasText: 'Cat Ortiz' }).waitFor()
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    // Changing the message keeps the tag, and taking the name out takes it away.
    await mine.hover()
    await mine.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    await box.fill('Thanks so much @Cat Ortiz')
    await page.keyboard.press('Enter')
    await page.locator('.message', { hasText: 'Thanks so much' }).locator('.tag').waitFor()

    // With the mouse, in a caption.
    const picture = path.join(dir, 'notes.txt')
    fs.writeFileSync(picture, 'hello')
    await app.evaluate(({ dialog }, file) => (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })), picture)
    await page.locator('.message-view > .composer').getByRole('button', { name: 'Attach files' }).click()
    const caption = page.locator('dialog.sending').getByLabel('Caption', { exact: true })
    await caption.click()
    await page.keyboard.type('For @bob')
    await options.first().click()
    assert.equal(await caption.inputValue(), 'For @Bob Tran ')
    await page.keyboard.type('@c')
    await options.first().waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('dialog.sending').count(), 1, 'Escape closes only the list')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    await page.locator('.message', { hasText: 'For @Bob Tran' }).locator('.tag').waitFor()

    // Ann is mentioned, high up in a room that has moved on, and in a comment.
    const notes = () => page.evaluate(() => window.notes)
    await page.evaluate(() => {
      window.notes = []
      window.Notification = class {
        constructor(title, { body }) {
          window.notes.push(title + ': ' + body)
        }
      }
      document.hasFocus = () => false
    })
    await tile('Home').click()
    await here.send({ room: general, text: 'Can you bring the tables, @Ann Lee?', ...tagAnn })
    await until(async () => (await notes()).length > 0, 'a notification')
    assert.deepEqual(await notes(), ['Cat Ortiz mentioned you in General: Can you bring the tables, @Ann Lee?'], 'and only one')
    // Muted: no notification, but it still waits.
    await page.evaluate(async () => {
      const { result } = await window.bridge.call('state', {})
      const c = result.communities[0]
      await window.bridge.call('setMute', { community: c.id, room: c.rooms.find((r) => r.name === 'Announcements').id, on: true })
    })
    await bob.get(his).send({ room: news, parent: post, text: '@Ann Lee has the key to the shed', ...tagAnn })
    const cards = page.locator('.home-card', { hasText: 'mentioned you' })
    await cards.nth(1).waitFor()
    for (let i = 0; i < 25; i++) await here.send({ room: general, text: 'Something else, number ' + i })
    await until(async () => (await notes()).some((n) => n.includes('number 24')), 'the rest arrives')
    assert.equal((await notes()).some((n) => n.includes('shed')), false, 'muted')
    await shot('2-home')

    // The room shows it, and one click leads there. It counts as seen only then.
    await tile(/^Maple Street/).click()
    await row('Announcements').getByLabel('You were mentioned').waitFor()
    await row('General').click()
    const jump = page.locator('.mention-jump')
    await jump.waitFor()
    // The room opens at the first new message, which is that one. So she goes past it before she looks.
    await page.locator('.unread-line').waitFor()
    await page.locator('.to-newest').click()
    await page.locator('.to-newest').waitFor({ state: 'hidden' })
    await page.evaluate(() => ((document.hasFocus = () => true), window.dispatchEvent(new Event('focus'))))
    await until(async () => (await row('General').locator('.unread:not(.at)').count()) === 0, 'the room is read')
    assert.equal(await jump.isVisible(), true, 'but not the mention above')
    await shot('3-room')
    await jump.click()
    const asked = page.locator('.message.tagged', { hasText: 'Can you bring the tables' })
    await asked.locator('.tag.self').waitFor()
    await jump.waitFor({ state: 'hidden' })
    await row('General').getByLabel('You were mentioned').waitFor({ state: 'detached' })
    await shot('4-mention')
    await tile('Home').click()
    await until(async () => (await cards.count()) === 1, 'it is gone from Home')
    await cards.getByRole('button', { name: 'Show message' }).click()
    await page.locator('.comments .message.tagged', { hasText: 'shed' }).waitFor()
    await row('Announcements').getByLabel('You were mentioned').waitFor({ state: 'detached' })
    await shot('5-comment')

    // In a comment.
    const comment = page.locator('.comments .composer textarea')
    await comment.click()
    await page.keyboard.type('Yes, @bob')
    await options.first().waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.locator('.comments .message', { hasText: 'Yes, @Bob Tran' }).locator('.tag').waitFor()

    // "Mark all as read" covers mentions.
    await tile('Home').click()
    await here.send({ room: general, text: 'One more, @Ann Lee', ...tagAnn })
    await cards.first().waitFor()
    await page.getByRole('button', { name: 'Mark all as read' }).click()
    await cards.first().waitFor({ state: 'detached' })

    // Bob blocks Ann, so he is gone from her list, and his name in what others wrote is only text.
    await tile(/^Maple Street/).click()
    await row('General').click()
    await here.send({ room: general, text: 'Ask @Bob Tran', mentions: [{ key: bobKey, name: 'Bob Tran' }] })
    const ask = page.locator('.message', { hasText: 'Ask @Bob Tran' })
    await ask.locator('.tag').waitFor()
    await until(() => bob.chats.world.communities.some((c) => c.members.has(ann)), 'bob knows ann')
    await bob.chatBlock({ key: ann, on: true })
    await ask.locator('.tag').waitFor({ state: 'detached' })
    await box.click()
    await page.keyboard.type('@')
    await options.first().waitFor()
    assert.deepEqual(await options.locator('span:last-child').allTextContents(), ['Cat Ortiz'])
    await shot('6-blocked')
    assert.deepEqual(problems, [])
    console.log('Mentions work')
  } finally {
    if (app) await app.close().catch(() => {})
    for (const p of people) await p.close()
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
