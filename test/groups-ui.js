// Groups that members create, in the real app, for an ordinary member.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { LEVEL } = require('../lib/rules')
const { person, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-groups-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  const peers = []
  let app = null
  const open = async (name) => {
    const p = await person(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    peers.push(p)
    await p.open()
    return p
  }
  const roomOf = async (p, id) => (await p.state()).rooms.find((r) => r.id === id)
  try {
    // The owner, and two other members.
    const ray = await open('ray')
    await ray.create({ community: 'Maple Street', name: 'Ray Osei' })
    await until(async () => (await ray._meta()).level === LEVEL, 'the rules')
    const general = await ray.createRoom({ kind: 'room', name: 'General' })
    await ray.createRoom({ kind: 'channel', name: 'Announcements' })
    const invite = await ray.createInvite({ label: 'Test' })
    const [ana, ben] = [await open('ana'), await open('ben')]
    for (const [p, name] of [[ana, 'Ana Ruiz'], [ben, 'Ben Cole']]) {
      await p.join({ invite, name })
      await until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, name + ' joins')
    }
    await ana.send({ room: general, text: 'Welcome, everyone.' })
    const garden = await ana.createGroup({ name: 'Garden club', about: 'Seeds, tools and the shared beds' })
    await ana.send({ room: garden, text: 'Seed swap on Saturday at 10. Bring what you have left.' })
    await ben.createGroup({ name: 'Book club' })

    const args = [root, '--storage', path.join(dir, 'dana'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    if (shots) args.push('--force-device-scale-factor=2')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = async (name) => {
      if (!shots) return
      await page.locator('#toast.visible').waitFor({ state: 'detached' })
      await page.screenshot({ path: path.join(shots, name + '.png') })
    }
    const button = (name) => page.getByRole('button', { name, exact: true })
    const item = (name) => page.getByRole('menuitem', { name, exact: true })
    const dialog = page.locator('dialog')
    const groups = page.locator('section[aria-label="Groups"]')
    const inside = page.locator('ul[aria-label="Members"]')
    const title = (name) => page.locator('.room-title h1', { hasText: name }).waitFor()

    const start = page.locator('form', { hasText: 'Invite code' })
    await start.getByLabel('Invite code').fill(invite)
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Join' }).click()

    // Nobody is in a group before they open one.
    await groups.locator('.row', { hasText: 'Garden club' }).waitFor()
    const dana = (await until(async () => (await ana.state()).members.find((m) => m.name === 'Dana Fox'), 'Dana is a member')).key
    const isIn = async (id) => (await roomOf(ana, id)).access.people.some((p) => p.key === dana)
    assert.equal(await isIn(garden), false)
    await groups.locator('.row', { hasText: 'Garden club' }).click()
    await title('Garden club')
    await page.locator('.text', { hasText: 'Seed swap' }).waitFor()
    await until(() => isIn(garden), 'opening it joins it')
    await button('More groups (1)').waitFor()
    assert.equal(await groups.locator('.row').count(), 1, 'the other groups are folded away')
    await page.getByRole('textbox', { name: 'Message' }).fill('I have tomato and bean seeds.')
    await page.keyboard.press('Enter')
    await until(async () => (await ana.messages({ room: garden })).messages.length === 2, 'Dana writes')
    await page.locator('.members-button', { hasText: '2 members' }).click()
    await inside.getByText('Ana Ruiz').waitFor()
    assert.equal(await button('Add people').count(), 0, 'only for whoever looks after it')
    assert.equal(await button('Manage Ana Ruiz').count(), 0)
    await shot('1-joined')

    // Their own group.
    await button('New group').click()
    await dialog.getByLabel('Name', { exact: true }).fill('Board games')
    await dialog.getByLabel('Description').fill('Thursdays at my place')
    await shot('2-new-group')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await title('Board games')
    const games = (await until(async () => (await ben.state()).rooms.find((r) => r.name === 'Board games'), 'Ben sees the group')).id
    await ben.joinGroup({ id: games })
    await ben.send({ room: games, text: 'Count me in. I can bring Catan.' })
    if (!(await button('Add people').isVisible())) await page.locator('.members-button').click()
    await button('Add people').click()
    await dialog.getByLabel('Find a member').fill('ana')
    await button('Add Ana Ruiz').click()
    await dialog.getByText('Nobody found.').waitFor()
    await dialog.getByLabel('Find a member').fill('')
    await dialog.getByText('Ray Osei').waitFor()
    assert.equal(await button('Block Ray Osei').count(), 0, 'nobody blocks the owner')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await inside.getByText('Ana Ruiz').waitFor()
    assert.equal((await roomOf(ana, games)).access.joined, true)

    await button('Manage Ben Cole').click()
    await item('Remove and block').click()
    await shot('3-remove')
    await dialog.getByRole('button', { name: 'Remove and block' }).click()
    await button('Unblock Ben Cole').waitFor()
    await until(async () => !(await roomOf(ben, games)), 'it is gone for Ben')
    await assert.rejects(ben.joinGroup({ id: games }))
    await shot('4-blocked')
    await button('Unblock Ben Cole').click()
    await until(() => roomOf(ben, games), 'Ben can join again')
    assert.equal(await inside.getByText('Ben Cole').count(), 0)

    // Someone who is blocked themselves loses the group, also while it is open.
    await groups.locator('.row', { hasText: 'Garden club' }).click()
    await title('Garden club')
    await ana.blockFromGroup({ id: garden, key: dana })
    await until(async () => (await page.locator('.room-title h1').textContent()) !== 'Garden club', 'it closes')
    await groups.locator('.row', { hasText: 'Garden club' }).waitFor({ state: 'detached' })

    await button('Close members').click()

    // Leaving, which does not open the group again.
    await button('More groups (1)').click()
    await groups.locator('.row', { hasText: 'Book club' }).click()
    await title('Book club')
    await button('Manage Book club').click()
    await item('Leave group').click()
    await button('More groups (1)').waitFor()
    await until(async () => (await page.locator('.room-title h1').textContent()) !== 'Book club', 'another room shows')

    // Admins look after all groups, and can stop new ones.
    await ray.setRole({ key: dana, role: 'admin' })
    await button('New room').waitFor()
    await page.locator('.community-name').click()
    await item('Community settings').click()
    await page.getByRole('switch', { name: 'Member Groups' }).click()
    await button('New group').waitFor({ state: 'detached' })
    assert.equal((await until(async () => (await ben.state()).memberGroups === false && (await ben.state()), 'the setting')).canCreateGroup, false)
    await page.getByRole('switch', { name: 'Member Groups' }).click()
    await button('New group').waitFor()

    await groups.locator('.row', { hasText: 'Board games' }).click()
    await button('Manage Board games').click()
    await item('Delete group').click()
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await until(async () => !(await roomOf(ana, games)), 'the group is deleted')
    assert.deepEqual(problems, [])
    console.log('Groups work.')
  } catch (err) {
    if (app) await (await app.firstWindow()).screenshot({ path: path.join(os.tmpdir(), 'groups-ui-failed.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await app.close()
    for (const p of peers) await p.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
