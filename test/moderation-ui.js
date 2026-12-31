// Moderates a small community in the real app: deletes a post, sees who removed what,
// removes a person with everything they posted, and leaves with a purge.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { person, until, texts, synced } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-moderation-'))
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const peers = []
  let app = null
  const open = async (folder) => {
    const p = await person(path.join(dir, folder), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await p.open()
    return p
  }
  try {
    const file = path.join(dir, 'offer.png')
    fs.writeFileSync(file, picture)
    const client = new Client(path.join(dir, 'owner', 'data'), { bootstrap: testnet.bootstrap })
    await client.open()
    const owner = client.get(await client.create({ community: 'Maple Street', name: 'Branden' }))
    await client.confirmPhrase()
    const invite = await owner.createInvite({ label: 'Test' })
    for (const name of ['Dana Fox', 'Ana Ruiz', 'Max Quick', 'Lee Park']) {
      const p = await open(name)
      peers.push(p)
      await p.join({ invite, name })
      await until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, name)
    }
    const [dana, ana, max, lee] = peers
    await owner.setRole({ key: dana.me, role: 'mod' })
    const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
    const room = await owner.createRoom({ kind: 'room', name: 'General' })
    const post = await owner.send({ room: channel, text: 'The meetup is on Friday' })
    await synced(owner, ...peers)
    await ana.send({ room: channel, parent: post, text: 'See you there' })
    await max.send({ room: channel, parent: post, text: 'Buy my course instead' })
    await ana.send({ room, text: 'Who is bringing snacks?' })
    const offer = await max.send({ room, text: 'Cheap watches, 90% off today', files: [{ path: file, name: 'offer.png', type: 'image/png' }] })
    await synced(owner, ...peers)
    await owner.readImage({ id: offer, index: 0 })
    for (const n of [1, 2]) await lee.send({ room, text: `Win a phone, part ${n}` })
    await synced(owner, ...peers)
    await max.send({ room, text: 'Last chance for cheap watches' })
    await synced(owner, ...peers)
    await dana.remove({ id: offer })
    await synced(owner, ...peers)
    await client.close()

    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const row = (text) => page.locator('.conversation .message', { hasText: text })

    // The owner sees who removed something, but not what it was.
    await page.locator('.row', { hasText: 'General' }).click()
    await page.getByText('REMOVED BY Dana Fox (MOD)').waitFor()
    assert.equal(await page.locator('.removed-by').count(), 1)
    assert.equal(await row('90% off').count(), 0)
    await shot('1-removed')

    const banned = async (name, label, options) => {
      await page.locator('.bans').getByRole('button', { name: 'Manage ' + name }).click(options)
      await page.getByRole('menuitem', { name: label }).click()
    }
    // Ban a person but keep their posts, then delete those from the ban list.
    await page.getByRole('button', { name: /member/ }).click()
    await page.getByRole('button', { name: 'Manage Lee Park' }).click()
    await page.getByRole('menuitem', { name: 'Remove and ban' }).click()
    await page.locator('dialog').getByRole('button', { name: 'Remove and ban' }).click()
    await page.getByRole('button', { name: 'Manage Lee Park' }).waitFor()
    await page.locator('.bans li', { hasText: 'Lee Park' }).waitFor()
    await row('Win a phone').first().hover()
    await row('Win a phone').first().getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove All Lee Park’s Posts' }).waitFor()
    await shot('6-delete-all-menu')
    await page.keyboard.press('Escape')
    await banned('Lee Park', 'Remove All Lee Park’s Posts')
    await page.locator('dialog', { hasText: 'Remove all 2 posts by Lee Park?' }).waitFor()
    await shot('7-delete-all')
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click()
    await row('Win a phone').first().waitFor({ state: 'detached' })
    // Held for a while, as people do, during which the list is drawn again.
    await banned('Lee Park', 'Remove All Lee Park’s Posts', { delay: 250 })
    await page.getByText('Lee Park has no posts here').waitFor()
    await banned('Lee Park', 'Unban')
    await page.locator('dialog').getByRole('button', { name: 'Unban' }).click()
    await page.getByText('Nobody is banned.').waitFor()

    // Remove a person with everything they posted.
    await page.getByRole('button', { name: 'Manage Max Quick' }).click()
    await page.getByRole('menuitem', { name: 'Remove and ban' }).click()
    const remove = page.locator('dialog', { hasText: 'Remove and ban Max Quick?' })
    assert.equal(await remove.getByLabel('Also delete everything they posted').isChecked(), false)
    await remove.getByLabel('Also delete everything they posted').check()
    await shot('2-remove-person')
    await remove.getByRole('button', { name: 'Remove and ban' }).click()
    await page.getByText('REMOVED BY Branden (OWNER)').nth(2).waitFor()
    await row('Last chance').waitFor({ state: 'detached' })
    await until(async () => (await texts(ana, room)).join() === 'Who is bringing snacks?', 'members see it gone')
    await page.getByText('By Branden (Owner),').waitFor()
    await shot('3-person-removed')
    await banned('Max Quick', 'Unban')
    await page.locator('dialog').getByRole('button', { name: 'Unban' }).click()
    await page.getByText('Nobody is banned.').waitFor()

    // Comments: one removed with the person, then the rest with the post.
    await page.locator('.row', { hasText: 'News' }).click()
    await page.getByRole('button', { name: '1 comment · 1 removed' }).click()
    await page.locator('.comments .removed-by').waitFor()
    await shot('4-comments')
    await row('meetup').hover()
    await row('meetup').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove This Post' }).click()
    await page.locator('dialog').getByText('with its comments').waitFor()
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click()
    await row('meetup').waitFor({ state: 'detached' })
    await until(async () => (await ana._list('msg/' + post + '/')).length === 0, 'comments are erased')
    await page.locator('.conversation').getByText('No messages yet.').waitFor()
    assert.equal(await page.locator('.removed-by:visible').count(), 0)

    // Hand over ownership, then leave with a purge.
    const own = await until(async () => (await ana.state()).members.find((m) => m.name === 'Branden'))
    await page.getByRole('button', { name: 'Manage Ana Ruiz' }).click()
    await page.getByRole('menuitem', { name: 'Transfer ownership' }).click()
    await page.locator('dialog').getByRole('button', { name: 'Transfer ownership' }).click()
    await until(() => ana.base.isIndexer && ana.base.system.indexers.length === 1, 'handover')
    await page.locator('.me', { hasText: 'Admin' }).waitFor()
    await page.waitForTimeout(3000) // until the app itself knows that the handover is over
    await page.locator('.row', { hasText: 'General' }).click()
    // What people remove themselves leaves no trace, except in replies.
    await page.locator('.conversation textarea').fill('Pizza for everyone')
    await page.keyboard.press('Enter')
    const pizza = await until(async () => (await ana.messages({ room })).messages.find((m) => m.text === 'Pizza for everyone'), 'the message arrives')
    await ana.send({ room, text: 'I am in', reply: pizza.id })
    await row('I am in').locator('.quote', { hasText: 'Pizza for everyone' }).waitFor()
    await row('Pizza for everyone').first().hover()
    await row('Pizza for everyone').first().getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove This Post' }).click()
    assert.equal(await page.locator('dialog').getByText('Admins and the owner see').count(), 0)
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click()
    await row('I am in').getByText('Deleted Message', { exact: true }).waitFor()
    assert.equal(await row('Pizza for everyone').count(), 0)
    assert.equal(await page.locator('.conversation .removed-by').count(), 4, 'only what others removed')
    await shot('8-own-removed')

    await page.locator('.conversation textarea').fill('Goodbye')
    await page.keyboard.press('Enter')
    await until(async () => (await texts(ana, room)).includes('Goodbye'), 'the message arrives')
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Leave community' }).click()
    const leave = page.locator('dialog', { hasText: 'Leave Maple Street?' })
    assert.equal(await leave.getByLabel('Also erase everything I posted here').isChecked(), false)
    await leave.getByLabel('Also erase everything I posted here').check()
    await shot('5-leave')
    await leave.getByRole('button', { name: 'Leave' }).click()
    await page.getByRole('heading', { name: 'Start a community' }).waitFor()
    await until(async () => {
      const { messages } = await ana.messages({ room })
      return !messages.some((m) => m.from === own.key)
    }, 'the new owner sees no trace either')
    assert.deepEqual((await texts(dana, room)), ['Who is bringing snacks?', 'I am in'])

    assert.deepEqual(problems, [])
    console.log('ok: posts and people can be moderated in the app')
  } finally {
    if (app) await app.close().catch(() => {})
    for (const p of peers) await p.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
