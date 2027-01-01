// Forwards messages in the real app: to another room, and in a private message, and removes one.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { LEVEL } = require('../lib/rules')
const { inviteFrom, until, addRoom } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-forward-'))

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
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const dialog = page.locator('dialog')
    const row = (text) => page.locator('.conversation .message', { hasText: text })
    const pick = async (message, action) => {
      await message.hover()
      await message.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: action, exact: true }).click()
    }
    const pass = async (message, to) => {
      await message.hover()
      await message.getByRole('button', { name: 'Forward', exact: true }).click()
      if (to) await dialog.getByRole('button', { name: to }).click()
    }
    const input = page.locator('.composer textarea:visible')
    const context = page.locator('.compose-context:visible')
    const go = (name) => page.locator('.room-row', { hasText: name }).click()
    const actionsOf = async (message) => {
      await message.hover()
      await message.getByRole('button', { name: 'More actions' }).click()
      const all = await page.getByRole('menuitem').allTextContents()
      await page.keyboard.press('Escape')
      return all
    }

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    for (const name of ['Repairs', 'General']) {
      await addRoom(page, name)
      await page.locator('.room-title h1', { hasText: name }).waitFor()
    }
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Neighbors')
    ana = new Client(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300, syncDelay: 50 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    const at = () => ana.get(ana.entries[0].id)
    await until(async () => (await at().state()).status === 'ready' && !(await at().state()).locked, 'Ana joins')
    await button('Close invite codes').click()
    const rooms = (await at().state()).rooms
    const [general, repairs] = ['General', 'Repairs'].map((name) => rooms.find((r) => r.name === name).id)
    const png = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 500 })
      const pen = canvas.getContext('2d')
      pen.fillStyle = '#7d9d9c'
      pen.fillRect(0, 0, 800, 500)
      pen.fillStyle = '#e4dccf'
      pen.fillRect(120, 180, 560, 200)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    fs.writeFileSync(path.join(dir, 'pump.png'), Buffer.from(png, 'base64'))
    const files = [{ path: path.join(dir, 'pump.png'), name: 'pump.png', type: 'image/png' }]
    const original = await at().send({ room: general, text: 'The pump in the cellar is leaking again', files })

    await until(async () => (await at()._meta()).level === LEVEL, 'the new rules apply')

    // To another room. It says who wrote it, and leads back.
    await go('General')
    await row('The pump').waitFor()
    assert.ok(!(await actionsOf(row('The pump'))).some((a) => ['Reply', 'Forward'].includes(a)), 'both are only beside the message')
    await pass(row('The pump'))
    assert.deepEqual(await dialog.locator('.target').allTextContents(), ['Repairs'], 'not where it is already')
    await dialog.getByRole('button', { name: 'Repairs' }).click()
    // It opens there like a reply, and can be called off.
    await page.locator('.room-title h1', { hasText: 'Repairs' }).waitFor()
    await context.getByText('Forward from Ana Ruiz').waitFor()
    await context.getByText('The pump in the cellar').waitFor()
    await context.getByRole('button', { name: 'Cancel' }).click()
    await context.waitFor({ state: 'detached' })
    await go('General')
    await pass(row('The pump'), 'Repairs')
    await context.waitFor()
    await input.press('Enter') // without anything added
    const forward = row('The pump')
    await forward.getByText('Forwarded from Ana Ruiz').waitFor()
    await forward.locator('.picture img').waitFor()
    assert.ok(!(await actionsOf(forward)).some((a) => a.startsWith('Edit')), 'nobody edits the words of others')
    await shot('1-room')
    assert.ok((await page.locator('.room-row', { hasText: 'Repairs' }).getAttribute('title')).includes('Forwarded from Ana Ruiz: The pump'))
    await forward.getByRole('button', { name: 'Forwarded from Ana Ruiz' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await page.locator('.message.flash', { hasText: 'The pump' }).waitFor()

    // In a private message.
    const key = (await ana.state()).communities[0].rooms && (await at().state()).members.find((m) => m.name === 'Dana Fox').key
    await until(() => ana.chatSend({ key, text: 'Hi Dana, a question' }).then(() => true), 'Ana can write')
    await page.getByRole('button', { name: /^Messages/ }).click()
    await button('Accept').click()
    await until(() => ana.chat({ key }).status === 'open', 'the conversation is open')
    await page.getByRole('button', { name: 'Maple Street' }).click()
    await go('General')
    const own = await page.locator('.conversation .composer textarea')
    await own.fill('We meet on **Monday** at six')
    await page.keyboard.press('Enter')
    await pass(row('We meet on'))
    await dialog.getByRole('button', { name: 'Ana Ruiz' }).waitFor()
    await shot('2-choose')
    await dialog.getByRole('button', { name: 'Ana Ruiz' }).click()
    await context.getByText('Forward from you').waitFor()
    await input.fill('Can you come?')
    await shot('3-writing')
    await input.press('Enter')
    await page.locator('.conversation .message', { hasText: 'Can you come?' }).locator('.carried', { hasText: 'We meet on' }).waitFor()
    assert.equal(await page.locator('.conversation .message', { hasText: 'We meet on' }).count(), 1, 'as one message')
    await until(() => ana.chat({ key }).messages.some((m) => m.text === 'Can you come?' && m.carried && m.carried.forward.name === 'Dana Fox'), 'it arrives')

    // The other way round: what arrives in private leads to the community.
    await until(() => ana.forward({ community: ana.entries[0].id, id: original, chat: key }).then(() => true), 'Ana forwards')
    await page.getByRole('button', { name: /^Messages/ }).click()
    await row('The pump').locator('.picture img').waitFor()
    assert.equal(await row('The pump').getByRole('button', { name: 'Forward', exact: true }).count(), 0, 'never out of a private conversation')
    assert.equal(await row('The pump').getByRole('button', { name: 'Reply' }).count(), 1)
    await shot('4-private')
    await row('The pump').getByRole('button', { name: 'Forwarded from Ana Ruiz' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await page.locator('.message.flash', { hasText: 'The pump' }).waitFor()

    // With something added, in a room. "Deleted Message" is all that stays of a forward whose original is gone.
    const second = await at().send({ room: general, text: 'Bring your own chair', files })
    await go('General')
    await pass(row('Bring your own'), 'Repairs')
    await context.getByText('Bring your own chair').waitFor()
    await input.fill('This is about Monday')
    await input.press('Enter')
    const post = row('This is about Monday')
    await post.locator('.carried', { hasText: 'Bring your own chair' }).locator('.picture img').waitFor()
    await post.getByText('Forwarded from Ana Ruiz').waitFor()
    await shot('5-added')
    await at().remove({ id: second })
    await post.getByText('Deleted Message').waitFor()
    assert.equal(await post.locator('.carried').count(), 0)

    // Removing the forward keeps the original by default.
    await go('Repairs')
    await pick(forward, 'Remove This Post')
    const both = dialog.getByLabel('Also remove the original by Ana Ruiz')
    assert.equal(await both.isChecked(), false)
    await shot('6-remove')
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await forward.waitFor({ state: 'detached' })
    assert.ok(await at().message(original))
    const again = await at().forward({ id: original, room: repairs })
    await forward.waitFor()
    await pick(forward, 'Remove This Post')
    await both.check()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await forward.waitFor({ state: 'detached' })
    await until(async () => !(await at().message(original)) && !(await at().message(again)), 'the original is gone too')
    await page.getByRole('button', { name: /^Messages/ }).click()
    await row('We meet on').waitFor()
    await row('The pump').waitFor({ state: 'detached' })

    assert.deepEqual(problems, [])
    console.log('Forwarding works.')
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
