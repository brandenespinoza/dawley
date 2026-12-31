// Two real app windows: one person asks another to talk, who accepts, and they write to each other.
// Screenshots go to the folder given as the first argument. With APP, it tests that installed app.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { inviteFrom, record, silence, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-private-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const apps = new Map()
  let cat = null
  const launch = async (name, scheme = 'light') => {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [...(process.env.APP ? [] : [root]), '--storage', path.join(dir, name), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const app = await _electron.launch({ executablePath: process.env.APP || require('electron'), args, colorScheme: scheme })
    apps.set(name, app)
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    return page
  }
  const quit = async (name) => {
    await apps.get(name).close()
    apps.delete(name)
  }
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, 'private-' + name + '.png') })
  const write = async (page, text, shown = text) => {
    await page.getByRole('textbox', { name: 'Message' }).fill(text)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await page.locator('.message .text', { hasText: shown }).waitFor()
  }
  const reads = (page, text) => page.locator('.message .text', { hasText: text }).waitFor()
  const mailbox = (page) => page.getByRole('button', { name: /^Messages/ }).click()

  try {
    let ann = await launch('ann')
    const start = ann.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Ann Lee')
    await start.getByRole('button', { name: 'Create community' }).click()
    await ann.getByRole('button', { name: /member/ }).click()
    const invite = await inviteFrom(apps.get('ann'), ann, 'Neighbors')
    const bob = await launch('bob', 'dark')
    const join = bob.locator('form', { hasText: 'Invite code' })
    await join.getByLabel('Invite code').fill(invite)
    await join.getByLabel('Your name').fill('Bob Ray')
    await join.getByRole('button', { name: 'Join' }).click()
    await bob.getByText('Maple Street').first().waitFor()

    await mailbox(bob)
    await bob.getByText('To write to somebody').waitFor()
    await shot(bob, '1-empty')
    await bob.getByRole('button', { name: 'Maple Street' }).click()
    await bob.getByRole('button', { name: /member/ }).click()
    await bob.getByRole('button', { name: 'Message Ann Lee' }).click()
    await bob.getByText('Your first message is a request').waitFor()
    await write(bob, 'Hi Ann, do you still have the ladder?')
    await bob.getByText('has not accepted your request yet').waitFor()
    await shot(bob, '2-asked')

    // Ann sees a request, wherever she is in the app.
    await ann.getByRole('button', { name: 'Messages, 1 unread' }).click()
    await ann.getByText('Bob Ray wants to message you').waitFor()
    await shot(ann, '3-request')
    await ann.getByRole('button', { name: 'Accept' }).click()
    await write(ann, 'Yes! Come by **tonight**', 'Come by tonight')
    await reads(bob, 'Come by tonight')
    await ann.getByText('Delivered').waitFor()

    await bob.locator('.message', { hasText: 'Come by' }).hover()
    await bob.locator('.message', { hasText: 'Come by' }).getByRole('button', { name: 'React' }).click()
    await bob.getByRole('menuitem', { name: '👍' }).click()
    await ann.getByRole('button', { name: '👍 1' }).waitFor()
    await bob.locator('.message', { hasText: 'Come by' }).hover()
    await bob.locator('.message', { hasText: 'Come by' }).getByRole('button', { name: 'Reply' }).click()
    await write(bob, 'Great, at seven')
    await ann.locator('.quote', { hasText: 'Come by tonight' }).waitFor()
    const mine = bob.locator('.message', { hasText: 'at seven' })
    await mine.click({ button: 'right' })
    await bob.getByRole('menuitem', { name: 'Edit' }).click()
    await write(bob, 'Great, at eight')
    await reads(ann, 'at eight')
    await shot(ann, '4-conversation')
    await shot(bob, '5-dark')

    // What is written while the other one is away arrives later.
    await quit('ann')
    await write(bob, 'I will bring cake')
    await bob.getByText('Waiting to be sent').waitFor()
    ann = await launch('ann')
    await ann.getByRole('button', { name: /^Messages/ }).waitFor()
    await mailbox(ann)
    await reads(ann, 'I will bring cake')
    await bob.getByText('Delivered').waitFor()

    await bob.locator('.message', { hasText: 'cake' }).click({ button: 'right' })
    await bob.getByRole('menuitem', { name: 'Delete message' }).click()
    await bob.locator('dialog').getByRole('button', { name: 'Delete' }).click()
    await ann.locator('.message', { hasText: 'cake' }).waitFor({ state: 'detached' })

    await ann.getByRole('button', { name: 'Manage conversation' }).click()
    await ann.getByRole('menuitem', { name: 'Delete conversation' }).click()
    await shot(ann, '7-delete')
    await ann.locator('dialog').getByRole('checkbox').check()
    await ann.locator('dialog').getByRole('button', { name: 'Delete' }).click()
    await ann.getByText('To write to somebody').waitFor()
    await bob.getByText('Deleted Message').waitFor()

    await write(bob, 'One more thing')
    await reads(ann, 'One more thing')

    // Nobody can write any more, and bob is told.
    const letIn = async (who) => {
      await ann.getByRole('button', { name: 'Message settings' }).click()
      await ann.getByRole('menuitem', { name: 'Who can message you privately' }).click()
      await ann.locator('dialog').getByRole('radio', { name: who }).check()
      if (String(who).includes('Nobody')) await shot(ann, '12-who')
      await ann.locator('dialog').getByRole('button', { name: 'Save' }).click()
      await ann.locator('dialog').waitFor({ state: 'detached' })
    }
    await letIn(/^Nobody/)
    await ann.getByText('You turned off private messages').waitFor()
    assert.equal(await ann.getByText('One more thing').count(), 0)
    await ann.getByText('No conversation is open').waitFor({ state: 'hidden' })
    await shot(ann, '13-off')
    await bob.getByText('Ann Lee doesn’t accept private messages').waitFor()
    await bob.getByRole('textbox', { name: 'Message' }).waitFor({ state: 'hidden' })
    await shot(bob, '14-not-accepted')
    await ann.getByRole('button', { name: 'Home', exact: true }).click()
    assert.equal(await ann.getByRole('button', { name: 'Private messages' }).count(), 0)
    await mailbox(ann)
    await letIn(/^Anyone/)
    await reads(ann, 'One more thing')
    // Whoever turned off only requests, with an older version, keeps that until they choose.
    await ann.evaluate(() => window.bridge.call('setRequests', { on: false }))
    await ann.getByText('New people can’t ask to message you').waitFor()
    await letIn(/^Anyone/)
    await ann.getByText('New people can’t ask to message you').waitFor({ state: 'detached' })
    await write(bob, 'Welcome back')
    await reads(ann, 'Welcome back')

    // Blocking tells nobody, so nothing here is called a report. Its dialog also leads to the CyberTipline in the browser.
    await apps.get('ann').evaluate(({ shell }) => {
      shell.openExternal = async (url) => void (globalThis.opened = url)
    })
    const opensTipline = async () => {
      await apps.get('ann').evaluate(() => void (globalThis.opened = null))
      await ann.locator('dialog').getByRole('link', { name: 'CyberTipline' }).click()
      await until(() => apps.get('ann').evaluate(() => globalThis.opened), 'the browser opens')
      assert.equal(new URL(await apps.get('ann').evaluate(() => globalThis.opened)).host, 'report.cybertip.org')
    }
    // Ann runs the community that they share, so neither can block the other.
    for (const page of [ann, bob]) {
      await page.getByRole('button', { name: 'Manage conversation' }).click()
      await page.getByRole('menuitem', { name: 'Get outside help' }).waitFor()
      assert.equal(await page.getByRole('menuitem', { name: 'Block' }).count(), 0)
      if (page === ann) await shot(ann, '15-no-block')
      await page.keyboard.press('Escape')
    }
    // They can once they only share one where neither has a role.
    cat = new Client(path.join(dir, 'cat'), { bootstrap: testnet.bootstrap, maintainDelay: 300, linger: 300, syncDelay: 50 })
    cat.on('error', (err) => problems.push(err.message))
    await cat.open()
    const garden = await cat.create({ community: 'Rooftop Garden', name: 'Cat Ortiz' })
    const code = await cat.get(garden).createInvite({ label: 'Test' })
    for (const page of [ann, bob]) await page.evaluate((invite) => window.bridge.call('join', { invite }), code)
    await ann.getByText('Also in Maple Street, Rooftop Garden').waitFor()
    await bob.evaluate(async () => {
      const { result } = await window.bridge.call('state')
      await window.bridge.call('leave', { id: result.communities.find((c) => c.community === 'Maple Street').id })
    })
    await ann.getByText('Also in Rooftop Garden').waitFor()
    await ann.getByRole('button', { name: 'Manage conversation' }).click()
    await ann.getByRole('menuitem', { name: 'Block' }).waitFor()
    assert.equal(await ann.getByRole('menuitem', { name: 'Report' }).count(), 0)
    await ann.getByRole('menuitem', { name: 'Block' }).click()
    await shot(ann, '6-block')
    await opensTipline()
    await ann.locator('dialog').getByRole('button', { name: 'Block' }).click()
    const traces = () => {
        for (const n of ['bob', 'ann']) console.log('TRACE', n, fs.existsSync(path.join(dir, n)) && fs.readdirSync(path.join(dir, n), { recursive: true }).filter((f) => f.endsWith('trace.txt')).map((f) => fs.readFileSync(path.join(dir, n, f), 'utf8').split('\n').slice(-120).join('\n')).join('\n'))
    }
    const t0 = Date.now()
    const marks = [t0]
    await ann.getByText('To write to somebody').waitFor()
    marks.push(Date.now())
    try {
      await bob.getByText('To write to somebody').waitFor()
      console.log('LATENCY', Date.now() - t0)
      if (process.env.TRACES || Date.now() - t0 > 2500) traces()
    } catch (err) {
      const look = async (when) => console.log('MISSED', when, JSON.stringify({ t0, now: Date.now(), marks, text: await bob.locator('body').innerText(), dialogs: await bob.locator('dialog').count(), stored: await bob.evaluate(() => localStorage.getItem('community')), state: await bob.evaluate(async () => { const { result: r, error } = await window.bridge.call('state'); return r ? { chats: r.chats, blocked: r.blocked, takes: r.takes, self: !!r.self, communities: r.communities.map((c) => [c.community, c.status]) } : error }) }))
      await look('at once')
      traces()
      await new Promise((resolve) => setTimeout(resolve, 60000))
      await look('a minute later')
      throw err
    }
    assert.deepEqual(problems, [])
    console.log('ok: two people can write to each other in private')
  } catch (err) {
    for (const [name, app] of apps) await shot(await app.firstWindow(), 'failed-' + name)
    throw err
  } finally {
    for (const app of apps.values()) await app.close().catch(() => {})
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
