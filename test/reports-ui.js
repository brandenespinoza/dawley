// Reports a post and a comment in the real app, first as a member and then as the owner who
// reviews them. Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { LEVEL } = require('../lib/rules')
const { person, until, texts, synced } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-reports-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  const peers = []
  let app = null
  let page = null
  const launch = async (folder) => {
    const args = [root, '--storage', path.join(dir, folder), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
  }
  const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
  const row = (text) => page.locator('.message', { hasText: text })
  const act = async (text, label) => {
    await row(text).hover()
    await row(text).getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: label }).click()
  }
  try {
    const clients = {}
    for (const folder of ['owner', 'ana']) {
      clients[folder] = new Client(path.join(dir, folder, 'data'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
      await clients[folder].open()
    }
    const owner = clients.owner.get(await clients.owner.create({ community: 'Maple Street', name: 'Branden' }))
    await clients.owner.confirmPhrase()
    const invite = await owner.createInvite({ label: 'Test' })
    const ana = clients.ana.get(await clients.ana.join({ invite, name: 'Ana Ruiz' }))
    const ready = (p, what) => until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, what)
    await ready(ana, 'Ana')
    await clients.ana.confirmPhrase()
    for (const name of ['Dana Fox', 'Max Quick']) {
      const p = await person(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
      peers.push(p)
      await p.open()
      await p.join({ invite, name })
      await ready(p, name)
    }
    const [dana, max] = peers
    await until(async () => (await owner._meta()).level === LEVEL)
    const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
    const room = await owner.createRoom({ kind: 'room', name: 'General' })
    const post = await owner.send({ room: channel, text: 'The meetup is on Friday' })
    await synced(owner, ana, ...peers)
    await dana.send({ room, text: 'Who is bringing snacks?' })
    await max.send({ room, text: 'Cheap watches, 90% off today' })
    await max.send({ room: channel, parent: post, text: 'Buy my course instead' })
    await synced(owner, ana, ...peers)
    for (const c of Object.values(clients)) await c.close()

    // A member reports a post and a comment.
    await launch('ana')
    await page.locator('.row', { hasText: 'General' }).click()
    await row('Cheap watches').hover()
    await row('Cheap watches').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Report' }).waitFor()
    await shot('1-menu')
    await page.getByRole('menuitem', { name: 'Report' }).click()
    await page.locator('dialog').getByText('It alerts the people who can remove it.').waitFor()
    await shot('2-report')
    await page.locator('dialog').getByRole('button', { name: 'Report' }).click()
    await row('Cheap watches').waitFor({ state: 'detached' })
    assert.equal(await row('snacks').count(), 1)
    assert.equal(await page.locator('.report-notice').isVisible(), false)
    await page.locator('.row', { hasText: 'News' }).click()
    // Nobody but the owner can remove what the owner posts.
    await act('The meetup is on Friday', 'Report')
    await page.locator('dialog').getByText('so nobody is alerted').waitFor()
    await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: '1 comment' }).click()
    await act('Buy my course', 'Report')
    await page.locator('dialog', { hasText: 'Report this comment?' }).getByRole('button', { name: 'Report' }).click()
    await page.getByText('No comments yet.').waitFor()
    await until(async () => (await max._reports()).length === 2, 'the reports are out')
    await app.close()

    // The owner reviews them.
    await launch('owner')
    await page.locator('.row', { hasText: 'General' }).click()
    await page.locator('.report-notice', { hasText: '2 reported messages' }).click()
    const about = (text) => page.locator('.reports li', { hasText: text })
    await about('Buy my course').getByText('Reported by Ana Ruiz').waitFor()
    await shot('3-reports')
    // A comment shows below its post, beside the reports.
    await about('Buy my course').getByRole('button', { name: 'Show' }).click()
    await page.locator('.comments .message.flash', { hasText: 'Buy my course' }).waitFor()
    await about('Buy my course').waitFor()
    await about('Cheap watches').getByRole('button', { name: 'Show' }).click()
    await page.locator('.conversation .message.flash', { hasText: 'Cheap watches' }).waitFor()
    await about('Cheap watches').getByRole('button', { name: 'Remove This Post' }).click()
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click()
    await about('Cheap watches').waitFor({ state: 'detached' })
    await about('Buy my course').getByRole('button', { name: 'Dismiss' }).click()
    await page.locator('dialog').getByRole('button', { name: 'Dismiss' }).click()
    await page.getByText('No open reports.').waitFor()
    assert.equal(await page.locator('.report-notice').isVisible(), false)
    await until(async () => (await texts(max, room)).join() === 'Who is bringing snacks?', 'the post is gone')
    assert.deepEqual(await texts(max, channel, post), ['Buy my course instead'])

    // While another window has the focus, a new report shows as a notification without the text.
    await page.evaluate(() => {
      window.notes = []
      window.Notification = class {
        constructor(title, { body }) {
          window.notes.push(title + ': ' + body)
        }
      }
      document.hasFocus = () => false
    })
    const spam = await max.send({ room, text: 'Last chance for watches' })
    await until(async () => (await dana.message(spam)) !== null)
    await dana.report({ id: spam })
    const notes = await until(async () => {
      const all = await page.evaluate(() => window.notes)
      return all.some((n) => n.startsWith('Report')) && all
    }, 'a notification')
    assert.ok(notes.includes('Report in General: Dana Fox reported a message by Max Quick'), notes.join('\n'))

    assert.deepEqual(problems, [])
    console.log('ok: messages can be reported and reviewed in the app')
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
