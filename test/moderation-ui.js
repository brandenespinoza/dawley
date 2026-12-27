// Moderates a small community in the real app: deletes a post, reviews what a mod removed, and
// removes a person with everything they posted.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Community = require('../lib/community')
const { until, texts, synced } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aavant-moderation-'))
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const peers = []
  let app = null
  const open = async (folder) => {
    const p = new Community(path.join(dir, folder), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await p.open()
    return p
  }
  try {
    const file = path.join(dir, 'offer.png')
    fs.writeFileSync(file, picture)
    const owner = await open('owner/community')
    await owner.create({ community: 'Aavant', name: 'Branden' })
    await owner.confirmPhrase()
    const invite = await owner.createInvite()
    for (const name of ['Dana Fox', 'Ana Ruiz', 'Max Quick']) {
      const p = await open(name)
      peers.push(p)
      await p.join({ invite, name })
      await until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, name)
    }
    const [dana, ana, max] = peers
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
    await max.send({ room, text: 'Last chance for cheap watches' })
    await synced(owner, ...peers)
    await dana.remove({ id: offer })
    await synced(owner, ...peers)
    await owner.close()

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

    // What a mod removed is marked, and its picture shows only when asked for.
    await page.locator('.row', { hasText: 'General' }).click()
    await row('90% off').getByText('REMOVED BY Dana Fox (MOD)').waitFor()
    assert.equal(await page.locator('.removed-by').count(), 1)
    assert.equal(await page.locator('.picture img').count(), 0)
    await shot('1-removed')
    await row('90% off').hover()
    assert.equal(await row('90% off').getByRole('button', { name: 'Reply' }).count(), 0)
    await page.getByRole('button', { name: 'Show offer.png' }).click()
    await page.locator('.picture img').waitFor()

    // Remove a person with everything they posted.
    await page.getByRole('button', { name: /member/ }).click()
    await page.getByRole('button', { name: 'Manage Max Quick' }).click()
    await page.getByRole('menuitem', { name: 'Remove from community' }).click()
    const remove = page.locator('dialog', { hasText: 'Remove Max Quick?' })
    assert.equal(await remove.getByLabel('Also delete everything they posted').isChecked(), false)
    await remove.getByLabel('Also delete everything they posted').check()
    await shot('2-remove-person')
    await remove.getByRole('button', { name: 'Remove', exact: true }).click()
    await row('Last chance').getByText('REMOVED BY Branden (OWNER)').waitFor()
    await until(async () => (await texts(ana, room)).join() === 'Who is bringing snacks?', 'members see it gone')
    await shot('3-person-removed')

    // Restore one of the two, and erase the other for good.
    const choose = async (text, label) => {
      await row(text).hover()
      await row(text).getByRole('button', { name: 'More actions' }).click()
      if (label === 'Restore') await shot('5-review-menu')
      await page.getByRole('menuitem', { name: label }).click()
    }
    await choose('Last chance', 'Restore')
    await row('Last chance').locator('.removed-by').waitFor({ state: 'detached' })
    await until(async () => (await texts(ana, room)).length === 2, 'members see it again')
    await choose('90% off', 'Erase permanently')
    await page.locator('dialog').getByRole('button', { name: 'Erase permanently' }).click()
    await row('90% off').waitFor({ state: 'detached' })

    // Comments: one removed with the person, then the rest with the post.
    await page.locator('.row', { hasText: 'News' }).click()
    await page.getByRole('button', { name: '1 comment · 1 removed' }).click()
    await page.locator('.side .removed-by').waitFor()
    await shot('4-comments')
    await row('meetup').hover()
    await row('meetup').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.locator('dialog').getByText('Its comments are deleted too.').waitFor()
    await page.locator('dialog').getByRole('button', { name: 'Delete' }).click()
    await row('meetup').waitFor({ state: 'detached' })
    await until(async () => (await ana._list('msg/' + post + '/')).length === 0, 'comments are erased')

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
