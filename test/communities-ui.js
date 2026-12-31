// Uses several communities in real app windows, on two devices, against a private network.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-communities-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const apps = []
  const problems = []
  const cara = new Client(path.join(dir, 'cara'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })

  async function launch(name, colorScheme) {
    const args = [root, '--storage', path.join(dir, name), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const app = await _electron.launch({ executablePath: require('electron'), args, colorScheme })
    apps.push(app)
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${name}: ${m.text()}`))
    return page
  }
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
  const tile = (page, name) => page.locator('.rail').getByRole('button', { name })
  const title = (page, name) => page.locator('.community-name', { hasText: name }).waitFor()

  try {
    // Somebody else's community, with a room.
    await cara.open()
    const garden = cara.get(await cara.create({ community: 'Garden Club', name: 'Cara Diaz' }))
    const beds = await garden.createRoom({ kind: 'room', name: 'Raised beds' })
    await garden.send({ room: beds, text: 'The tomatoes are in' })

    const ana = await launch('ana', 'light')
    await ana.locator('form').nth(1).getByLabel('Community name').fill('Book Circle')
    await ana.locator('form').nth(1).getByLabel('Your name').fill('Ana Ruiz')
    await ana.getByRole('button', { name: 'Create community' }).click()
    await title(ana, 'Book Circle')
    await ana.getByRole('button', { name: 'Add to Rooms' }).click()
    await ana.getByRole('menuitem', { name: 'New room' }).click()
    await ana.locator('dialog').getByLabel('Name', { exact: true }).fill('Reading now')
    await ana.locator('dialog').getByRole('button', { name: 'Create' }).click()
    await ana.locator('.room-title h1', { hasText: 'Reading now' }).waitFor()
    await ana.locator('.conversation textarea').fill('Chapter three tonight')
    await ana.keyboard.press('Enter')
    await ana.locator('.text', { hasText: 'Chapter three' }).waitFor()

    // Join a second one. The name is known already.
    await tile(ana, 'Add a community').click()
    await ana.getByRole('heading', { name: 'Join a community' }).waitFor()
    assert.equal(await ana.getByLabel('Your name').count(), 0)
    await shot(ana, '1-add')
    await ana.getByLabel('Invite code').fill(await garden.createInvite({ label: 'Test' }))
    await ana.getByRole('button', { name: 'Join' }).click()
    await title(ana, 'Garden Club')
    await ana.locator('.text', { hasText: 'The tomatoes are in' }).waitFor()
    await ana.locator('.me', { hasText: 'Member' }).waitFor()

    // Switch, with a draft that stays where it was written, and see what is new in the other.
    await ana.locator('.conversation textarea').fill('half a thought')
    await tile(ana, 'Book Circle').click()
    await title(ana, 'Book Circle')
    await ana.locator('.me', { hasText: 'Owner' }).waitFor()
    await ana.locator('.text', { hasText: 'Chapter three' }).waitFor()
    assert.equal(await ana.locator('.conversation textarea').inputValue(), '')
    await garden.send({ room: beds, text: 'Who has a spare trellis?' })
    await tile(ana, 'Garden Club, 1 unread').waitFor()
    await shot(ana, '2-switcher')
    await ana.keyboard.press('Control+2')
    await title(ana, 'Garden Club')
    assert.equal(await ana.locator('.conversation textarea').inputValue(), 'half a thought')
    await tile(ana, 'Garden Club').waitFor()

    // A second device gets both.
    await ana.locator('.me').click()
    await ana.locator('#you-devices').click()
    await ana.getByRole('button', { name: 'Link a device' }).click()
    const code = await ana.locator('dialog textarea').inputValue()
    const phone = await launch('second', 'dark')
    await phone.getByRole('button', { name: 'Link this device' }).click()
    await phone.getByLabel('Device code').fill(code)
    await phone.locator('dialog').getByRole('button', { name: 'Link' }).click()
    await title(phone, 'Garden Club')
    await tile(phone, 'Book Circle').click()
    await title(phone, 'Book Circle')
    await phone.locator('.text', { hasText: 'Chapter three' }).waitFor()
    await shot(phone, '3-second-device')

    // One name everywhere.
    await phone.locator('.me').click()
    await phone.getByRole('button', { name: 'Edit your name' }).click()
    await phone.getByRole('textbox', { name: 'Your name' }).fill('Ana Maria')
    await phone.keyboard.press('Enter')
    await ana.locator('.me', { hasText: 'Ana Maria' }).waitFor()
    await until(async () => (await garden.state()).members.some((m) => m.name === 'Ana Maria'), 'the name arrives')

    // Leave one, and end up in the other.
    await ana.locator('.community-name').click()
    await ana.getByRole('menuitem', { name: 'Leave community' }).click()
    await ana.locator('dialog').getByRole('button', { name: 'Leave' }).click()
    await title(ana, 'Book Circle')
    await until(async () => (await tile(ana, 'Garden Club').count()) === 0, 'it is gone')
    await tile(phone, 'Garden Club').click()
    await phone.getByRole('heading', { name: 'You left' }).waitFor()
    await phone.getByRole('button', { name: 'Erase it from this device' }).click()
    await title(phone, 'Book Circle')

    assert.deepEqual(problems, [])
    console.log('ok: a person can join, create, switch between and leave communities, on two devices')
  } catch (err) {
    for (const [i, app] of apps.entries()) await shot(await app.firstWindow(), 'failure-' + i)?.catch?.(() => {})
    console.error(problems)
    throw err
  } finally {
    for (const app of apps) await app.close().catch(() => {})
    await cara.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
