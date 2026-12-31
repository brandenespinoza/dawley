// Muting rooms, communities and private conversations in a real app window: no notifications from
// them, gray counts, and nothing on Home. Screenshots go to the folder given as the first argument.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-mute-'))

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
  const launch = async (scheme) => {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'ann'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    if (shots) args.push('--force-device-scale-factor=2')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: scheme })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    return page
  }

  try {
    const cat = await person('cat')
    const street = await cat.create({ community: 'Maple Street', name: 'Cat Ortiz' })
    const garden = await cat.create({ community: 'Rooftop Garden' })
    const inviteTo = (id) => cat.get(id).createInvite({ label: 'Test' })
    const news = await cat.get(street).createRoom({ kind: 'channel', name: 'Announcements', comments: true })
    const general = await cat.get(street).createRoom({ kind: 'room', name: 'General' })
    const repairs = await cat.get(street).createRoom({ kind: 'room', name: 'Repairs' })
    const beds = await cat.get(garden).createRoom({ kind: 'room', name: 'Garden beds' })

    let page = await launch('light')
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const join = page.locator('form', { hasText: 'Invite code' })
    await join.getByLabel('Invite code').fill(await inviteTo(garden))
    await join.getByLabel('Your name').fill('Ann Lee')
    await join.getByRole('button', { name: 'Join' }).click()
    await page.getByRole('heading', { name: 'Garden beds' }).waitFor()
    await page.getByRole('button', { name: 'Add a community' }).click()
    await join.getByLabel('Invite code').fill(await inviteTo(street))
    await join.getByRole('button', { name: 'Join' }).click()
    const row = (name) => page.locator('.room-row', { hasText: name })
    const tile = (name) => page.locator('.rail').getByRole('button', { name })
    const pick = (name) => page.getByRole('menuitem', { name, exact: true }).click()
    const quiet = (el) => el.locator('.unread.quiet')
    await row('General').click()
    await page.getByRole('heading', { name: 'General' }).waitFor()

    // Notifications show while another window has the focus.
    const listen = () =>
      page.evaluate(() => {
        window.notes = []
        window.Notification = class {
          constructor(title, { body }) {
            window.notes.push(title + ': ' + body)
          }
        }
        document.hasFocus = () => false
      })
    const focus = (on) => page.evaluate((on) => ((document.hasFocus = () => on), window.dispatchEvent(new Event('focus'))), on)
    const told = (text) => until(() => page.evaluate((text) => window.notes.some((n) => n.includes(text)), text), 'a notification: ' + text)
    // By the time that a later message is told, the ones before it were too, or never will be.
    const silent = async (text) => assert.equal(await page.evaluate((text) => window.notes.some((n) => n.includes(text)), text), false, text + ' is silent')
    await listen()
    await cat.get(street).send({ room: general, text: 'Hello all' })
    await told('Hello all')

    // One room, which is not an admin's privilege.
    await page.getByRole('button', { name: 'Mute General' }).click()
    await shot('1-menu')
    await pick('Mute room for 1 hour')
    await page.getByRole('button', { name: /^General is muted until / }).waitFor()
    await cat.get(street).send({ room: general, text: 'Did anyone see the match?' })
    await quiet(row('General')).getByText('2', { exact: true }).waitFor()
    await cat.get(street).send({ room: repairs, text: 'The lift works again' })
    await told('The lift works again')
    await silent('the match')
    assert.equal(await quiet(row('Repairs')).count(), 0)
    assert.equal(await tile(/^Maple Street/).locator('.unread').textContent(), '1', 'only what is not muted')
    await cat.get(street).send({ room: general, text: 'What a goal' })
    await quiet(row('General')).getByText('3', { exact: true }).waitFor()
    await shot('2-room')

    // Home leaves it out.
    await tile('Home').click()
    const body = page.locator('.home-body')
    await body.getByRole('button', { name: /Repairs/ }).waitFor()
    assert.equal(await body.getByText('General').count(), 0)
    await tile(/^Maple Street/).click()

    // A channel, from the list of rooms.
    await row('Announcements').click({ button: 'right' })
    await pick('Mute channel until I unmute it')
    await row('Announcements').locator('.muted').waitFor()
    await row('Announcements').click({ button: 'right' })
    await pick('Unmute channel')
    await row('Announcements').locator('.muted').waitFor({ state: 'detached' })

    // A whole community. Reports would still count.
    await tile(/^Rooftop Garden/).click()
    await page.getByRole('heading', { name: 'Garden beds' }).waitFor()
    await page.locator('.community-name').click()
    await pick('Mute community')
    await pick('Mute until I unmute it')
    await page.locator('.community-name .muted').waitFor()
    await cat.get(garden).send({ room: beds, text: 'The kale made it' })
    await quiet(tile('Rooftop Garden, muted, 1 unread')).waitFor()
    await cat.get(street).send({ room: news, text: 'Meeting on Thursday' })
    await told('Meeting on Thursday')
    await silent('kale')
    await tile('Home').click()
    await body.getByText('Meeting on Thursday').waitFor()
    assert.equal(await body.getByText('kale').count(), 0)
    await page.locator('.home-list').getByRole('button', { name: 'Rooftop Garden' }).click()
    await body.getByText('kale').first().waitFor()

    // A private conversation. A new request is never muted.
    const ann = (await cat.state({ selected: street })).communities.find((c) => c.id === street).members.find((m) => m.name === 'Ann Lee').key
    await until(() => cat.chats.world.communities.some((c) => c.members.has(ann)), 'cat can write to ann')
    await cat.chatSend({ key: ann, text: 'Hi Ann' })
    await told('Wants to message you')
    await tile(/^Messages/).click()
    await page.getByRole('button', { name: 'Accept' }).click()
    await page.getByRole('button', { name: 'Mute Cat Ortiz' }).click()
    await pick('Mute for 1 day')
    await page.getByRole('button', { name: /^Cat Ortiz is muted until / }).waitFor()
    await until(() => cat.chats.chat({ key: ann }).canWrite, 'ann accepted')
    await cat.chatSend({ key: ann, text: 'Are you there?' })
    await page.locator('.message', { hasText: 'Are you there?' }).waitFor()
    await quiet(page.locator('.chat-row')).waitFor()
    await cat.get(street).send({ room: repairs, text: 'The door too' })
    await told('The door too')
    await silent('Are you there?')
    await shot('3-private')
    assert.deepEqual(await page.evaluate(() => window.notes.filter((n) => /Cat Ortiz: (Hi|Are)/.test(n))), [])

    // All of it is still so after a restart, and what was muted for a while comes back by itself.
    await app.close()
    page = await launch('dark')
    await tile(/^Maple Street/).click()
    await row('General').locator('.muted').waitFor()
    await quiet(tile(/^Rooftop Garden, muted/)).waitFor()
    await shot('4-dark')
    await row('Repairs').click()
    await page.evaluate(({ id, room }) => window.bridge.call('setMute', { community: id, room, on: true, until: Date.now() + 2500 }), await page.evaluate(async () => {
      const { result } = await window.bridge.call('state', {})
      const c = result.communities.find((c) => c.community === 'Maple Street')
      return { id: c.id, room: c.rooms.find((r) => r.name === 'Repairs').id }
    }))
    await row('Repairs').locator('.muted').waitFor()
    await row('Repairs').locator('.muted').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Mute Repairs' }).waitFor()

    // Unmuting brings the color back.
    await page.getByRole('button', { name: /^Rooftop Garden, muted/ }).click({ button: 'right' })
    await pick('Unmute community')
    await tile(/^Rooftop Garden, 1 unread/).locator('.unread:not(.quiet)').waitFor()
    await listen()
    await cat.get(garden).send({ room: beds, text: 'Back again' })
    await told('Back again')
    await focus(true)
    assert.deepEqual(problems, [])
    console.log('Muting works')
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
