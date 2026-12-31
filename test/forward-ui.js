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
const { inviteFrom, until } = require('./helpers')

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
      await button('Add to Rooms').click()
      await page.getByRole('menuitem', { name: 'New room' }).click()
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      await dialog.getByRole('button', { name: 'Create' }).click()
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
    await pick(row('The pump'), 'Forward')
    await dialog.getByText('It shows that Ana Ruiz wrote it').waitFor()
    assert.deepEqual(await dialog.locator('.target').allTextContents(), ['Repairs'], 'not where it is already')
    await dialog.getByText('Repairs').click()
    await dialog.getByRole('button', { name: 'Forward' }).click()
    await page.getByText('Forwarded to Repairs').waitFor()
    await go('Repairs')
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
    await pick(row('We meet on'), 'Forward')
    await dialog.getByText('It shows that you wrote it').waitFor()
    await dialog.getByText('Ana Ruiz').click()
    await shot('2-choose')
    await dialog.getByRole('button', { name: 'Forward' }).click()
    await page.getByText('Forwarded to Ana Ruiz').waitFor()
    await until(() => ana.chat({ key }).messages.some((m) => m.forward && m.forward.name === 'Dana Fox'), 'it arrives')

    // The other way round: what arrives in private leads to the community.
    await until(() => ana.forward({ community: ana.entries[0].id, id: original, chat: key }).then(() => true), 'Ana forwards')
    await page.getByRole('button', { name: /^Messages/ }).click()
    await row('The pump').locator('.picture img').waitFor()
    assert.ok(!(await actionsOf(row('The pump'))).includes('Forward'), 'never out of a private conversation')
    await shot('3-private')
    await row('The pump').getByRole('button', { name: 'Forwarded from Ana Ruiz' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await page.locator('.message.flash', { hasText: 'The pump' }).waitFor()

    // Removing the forward keeps the original by default.
    await go('Repairs')
    await pick(forward, 'Remove This Post')
    const both = dialog.getByLabel('Also remove the original by Ana Ruiz')
    assert.equal(await both.isChecked(), false)
    await shot('4-remove')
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
