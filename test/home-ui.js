// Home in a real app window: what is new and what waits, from two communities and in private.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { until, synced } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-home-'))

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
  const launch = async (scheme = 'light') => {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'ann'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: scheme })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    return page
  }
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, 'home-' + name + '.png') })

  try {
    const cat = await person('cat')
    const dan = await person('dan')
    const street = await cat.create({ community: 'Maple Street', name: 'Cat Ortiz' })
    const garden = await cat.create({ community: 'Rooftop Garden' })
    const inviteTo = (id) => cat.get(id).createInvite({ label: 'Test' })
    await dan.join({ invite: await inviteTo(street), name: 'Dan Bell' })
    const eve = await person('eve')
    await eve.join({ invite: await inviteTo(street), name: 'Eve Moss' })
    const news = await cat.get(street).createRoom({ kind: 'channel', name: 'Announcements', comments: true })
    const general = await cat.get(street).createRoom({ kind: 'room', name: 'General' })
    const beds = await cat.get(garden).createRoom({ kind: 'room', name: 'Garden beds' })

    let ann = await launch()
    assert.equal(await ann.getByRole('button', { name: 'Home' }).count(), 0, 'there is no Home without a community')
    const join = ann.locator('form', { hasText: 'Invite code' })
    await join.getByLabel('Invite code').fill(await inviteTo(street))
    await join.getByLabel('Your name').fill('Ann Lee')
    await join.getByRole('button', { name: 'Join' }).click()
    const tile = (page, name) => page.locator('.rail').getByRole('button', { name })
    await ann.getByText('General').first().waitFor()
    await ann.getByRole('button', { name: 'Add a community' }).click()
    await join.getByLabel('Invite code').fill(await inviteTo(garden))
    await join.getByRole('button', { name: 'Join' }).click()
    await ann.getByRole('heading', { name: 'Garden beds' }).waitFor()

    // Nothing is new yet.
    const home = tile(ann, 'Home')
    await home.click()
    await ann.getByText('You’re all caught up').waitFor()
    assert.equal(await home.getAttribute('aria-current'), 'true')
    await shot(ann, '1-empty')

    await cat.get(street).send({ room: news, text: 'Meeting on **Thursday** at 7, in the laundry room.' })
    for (let i = 1; i <= 30; i++) await cat.get(street).send({ room: general, text: 'Line ' + i })
    await cat.get(street).send({ room: general, text: 'The ladder is back' })
    await cat.get(garden).send({ room: beds, text: 'The kale made it through the frost' })
    const poll = await cat.get(garden).createPoll({ room: beds, question: 'What should we plant first?', options: [{ text: 'Beans' }, { text: 'Tomatoes' }], closes: Date.now() + 3 * 86400000 })
    const annKey = (await dan.state()).communities[0].id && (await until(async () => (await dan.state({ selected: dan.entries[0].id })).communities[0].members.find((m) => m.name === 'Ann Lee'), 'dan sees ann')).key
    await until(() => dan.chats.world.communities.some((c) => c.members.has(annKey)), 'dan can write to ann')
    await dan.chatSend({ key: annKey, text: 'Hi, is this the ladder person?' })

    const body = ann.locator('.home-body')
    const header = ann.locator('.room-header')
    await body.getByText('Wants to message you.').waitFor()
    await body.getByText('What should we plant first?', { exact: true }).waitFor()
    await body.getByRole('button', { name: /General.*The ladder is back.*31 unread/ }).waitFor()
    await body.getByRole('button', { name: /Announcements.*Meeting on Thursday/ }).waitFor()
    await header.getByText('34 new messages in 3 places').waitFor()
    await shot(ann, '2-new')

    // One community, or only private messages.
    const list = ann.locator('.home-list')
    await list.getByRole('button', { name: 'Rooftop Garden' }).click()
    await header.getByRole('heading', { name: 'Rooftop Garden' }).waitFor()
    assert.equal(await body.getByText('Wants to message you.').count(), 0)
    assert.equal(await body.getByText('General').count(), 0)
    await shot(ann, '3-one')
    await list.getByRole('button', { name: 'Private messages' }).click()
    await body.getByText('Wants to message you.').waitFor()
    assert.equal(await body.locator('.home-row').count(), 0)
    await home.click()
    await header.getByRole('heading', { name: 'Everything' }).waitFor()

    // Everything leads to its place.
    await body.getByRole('button', { name: 'Read request' }).click()
    await ann.getByText('Dan Bell wants to message you').waitFor()
    await ann.getByRole('button', { name: 'Accept' }).click()
    await home.click()
    await body.getByRole('button', { name: 'Vote' }).click()
    await ann.getByRole('heading', { name: 'Garden beds' }).waitFor()
    await ann.locator('.poll').getByText('Beans').click()
    await ann.locator('.poll-result').first().waitFor()
    await home.click()
    await body.getByText('What should we plant first?', { exact: true }).waitFor({ state: 'detached' })
    assert.equal(await body.getByRole('button', { name: /Garden beds/ }).count(), 0, 'opening it was enough to read it')
    await until(async () => (await cat.get(garden).message(poll)).poll.voters === 1, 'the vote arrives')

    // What was not on screen yet stays new. New messages come in while Ann reads further up.
    await body.getByRole('button', { name: /General/ }).click()
    await ann.getByText('The ladder is back').waitFor()
    const row = ann.locator('.room-row', { hasText: 'General' })
    await ann.locator('.unread-line').waitFor()
    await ann.getByRole('button', { name: /^Newest message/ }).click()
    await row.locator('.unread').waitFor({ state: 'detached' })
    await ann.locator('.message', { hasText: 'Line 1' }).first().scrollIntoViewIfNeeded()
    for (const text of ['Seen later 1', 'Seen later 2']) await cat.get(street).send({ room: general, text })
    await row.getByText('2', { exact: true }).waitFor()
    await ann.waitForTimeout(500)
    assert.equal(await row.locator('.unread').textContent(), '2', 'they were not on screen')
    await ann.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await row.locator('.unread').waitFor({ state: 'detached' })

    // All at once.
    await cat.get(street).send({ room: general, text: 'One more' })
    await cat.get(garden).send({ room: beds, text: 'And one here' })
    await home.click()
    await body.getByText('And one here').waitFor()
    await header.getByRole('button', { name: 'Mark all as read' }).click()
    await ann.getByText('You’re all caught up').waitFor()
    await body.getByText('Recent conversations').waitFor()
    assert.equal(await ann.locator('.rail .unread').count(), 0)
    await shot(ann, '4-caught-up')

    // A report for somebody who can act on it. The message itself is not shown.
    await cat.get(street).setRole({ key: annKey, role: 'mod' })
    const rude = await dan.get(dan.entries[0].id).send({ room: general, text: 'Something rude' })
    await synced(cat.get(street), dan.get(dan.entries[0].id), eve.get(eve.entries[0].id))
    await eve.get(eve.entries[0].id).report({ id: rude })
    await body.getByText('Reported by Eve Moss.').waitFor()
    await body.getByRole('button', { name: 'Review' }).click()
    await ann.getByRole('heading', { name: 'Reports' }).waitFor()

    // It opens again where it was, and shows the person's own card.
    await home.click()
    await body.getByText('Reported by Eve Moss.').waitFor()
    await app.close()
    ann = await launch('dark')
    await ann.getByRole('heading', { name: 'Everything' }).waitFor()
    await ann.getByText('Reported by Eve Moss.').waitFor()
    await shot(ann, '5-dark')
    await ann.locator('.me').click()
    await ann.getByRole('heading', { name: 'You', exact: true }).waitFor()
    await ann.getByRole('button', { name: 'Close', exact: true }).click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(700, 560))
    await ann.waitForTimeout(300)
    assert.equal(await ann.locator('.home-body').evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'nothing sticks out in a small window')
    await shot(ann, '6-small')
    assert.deepEqual(problems, [])
    console.log('Home works')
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
