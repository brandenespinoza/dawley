// Hands over and deletes communities in real app windows, against a private network.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ended-'))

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
    page.setDefaultTimeout(30000)
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${name}: ${m.text()}`))
    return page
  }
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
  // Dialogs have to fit a phone, too.
  const narrow = async (page, name) => {
    const fits = await page.locator('dialog').evaluate((el) => {
      const { width } = el.style
      el.style.width = '330px'
      const ok = el.scrollWidth <= el.clientWidth
      el.style.width = width
      return ok
    })
    assert.ok(fits, name + ' fits a narrow screen')
  }
  const title = (page, name) => page.locator('.community-name', { hasText: name }).waitFor()
  const tile = (page, name) => page.locator('.rail').getByRole('button', { name })
  const leave = async (page) => {
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Leave or delete community' }).click()
  }
  // The page behind a dialog can change a moment before the dialog closes, and until then, typing goes nowhere.
  const isOut = async (page) => {
    await page.getByRole('heading', { name: 'Start a community' }).waitFor()
    await page.locator('dialog').waitFor({ state: 'detached' })
  }
  const create = async (page, name, person) => {
    const form = page.locator('form').nth(1)
    await form.getByLabel('Community name').fill(name)
    if (person) await form.getByLabel('Your name').fill(person)
    await page.getByRole('button', { name: 'Create community' }).click()
    await title(page, name)
  }
  const invite = (page) =>
    page.evaluate(() => window.bridge.call('createInvite', { label: 'Test' }, localStorage.getItem('community')).then((r) => r.result))

  try {
    // Alone in a community.
    const ana = await launch('ana', 'light')
    await create(ana, 'Mistake', 'Ana Ruiz')
    await leave(ana)
    await ana.getByText('Every room, message and file is erased').waitFor()
    await narrow(ana, 'deleting')
    await ana.locator('dialog input').fill('mistake')
    await ana.getByRole('button', { name: 'Delete for everyone' }).click()
    await ana.getByText('That is not the name').waitFor()
    await ana.locator('dialog input').fill('Mistake')
    await shot(ana, '1-alone')
    await ana.getByRole('button', { name: 'Delete for everyone' }).click()
    await isOut(ana)

    // Handed over.
    await create(ana, 'Book Circle')
    await cara.open()
    await cara.join({ invite: await invite(ana), name: 'Cara Diaz' })
    await until(async () => (await cara.state()).communities[0].status === 'ready', 'Cara is in')
    await until(async () => (await ana.locator('.sidebar-body').count()) === 1 && (await ana.evaluate(() =>
      window.bridge.call('state', { selected: localStorage.getItem('community') }).then((r) => r.result.communities[0].members.length))) === 2, 'Ana sees her')
    await leave(ana)
    await ana.getByText('Hand it over and leave').click()
    await narrow(ana, 'the choice')
    await shot(ana, '2-choice')
    await ana.getByRole('button', { name: 'Continue' }).click()
    await ana.getByLabel('New owner').selectOption({ label: 'Cara Diaz (Member)' })
    await narrow(ana, 'handing over')
    await shot(ana, '3-hand-over')
    await ana.getByRole('button', { name: 'Hand over and leave' }).click()
    await isOut(ana)
    await until(async () => (await cara.state()).communities[0].isOwner, 'Cara is the owner')

    // Deleted by somebody else.
    const id = cara.entries[0].id
    await ana.getByLabel('Invite code').fill(await cara.get(id).createInvite({ label: 'Test' }))
    await ana.getByRole('button', { name: 'Join', exact: true }).click()
    await title(ana, 'Book Circle')
    await until(async () => (await cara.state({ selected: id })).communities[0].members.length === 2, 'Cara sees her')
    await cara.deleteCommunity({ id })
    await ana.getByRole('heading', { name: 'Book Circle was deleted' }).waitFor()
    await shot(ana, '4-deleted')
    await tile(ana, 'Book Circle').waitFor()
    await ana.getByRole('button', { name: 'OK', exact: true }).click()
    await isOut(ana)
    assert.equal(await tile(ana, 'Book Circle').count(), 0)

    assert.deepEqual(problems, [])
    console.log('ok: an owner can delete a community, alone or not, or hand it over and leave')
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
