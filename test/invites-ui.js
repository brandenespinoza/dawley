// Makes, copies, relabels and deletes invite codes in the real app, before and after a ban.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { copyInvite, inviteFrom, person, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-invites-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const peers = []
  let app = null
  const join = async (name, invite) => {
    const p = await person(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    peers.push(p)
    await p.open()
    await p.join({ invite, name })
    await until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, name)
    return p
  }
  try {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const dialog = page.locator('dialog')

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Branden')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: /member/ }).click()
    const website = await inviteFrom(app, page, 'Website')
    await page.getByRole('button', { name: 'Close invite codes' }).click()
    await page.getByRole('button', { name: /member/ }).click()
    const flyer = await inviteFrom(app, page, 'Flyer')
    assert.notEqual(flyer, website)
    await button('Edit label of Flyer').click()
    await dialog.getByLabel('Label').fill('Spring flyer')
    await dialog.getByRole('button', { name: 'Save' }).click()
    assert.equal(await copyInvite(app, page, 'Spring flyer'), flyer, 'the code stays the same')
    await shot('1-codes')

    const max = await join('Max Quick', website)
    await page.getByRole('button', { name: /2 members/ }).click()
    await button('Manage Max Quick').click()
    await page.getByRole('menuitem', { name: 'Remove and ban' }).click()
    await shot('2-ban')
    await dialog.getByRole('button', { name: 'Remove and ban' }).click()
    await button('Unban Max Quick').waitFor()
    await until(async () => (await max.state()).status === 'removed', 'removed')

    // Both codes are still there, and one can go without the other.
    await button('Invite people').click()
    assert.equal(await copyInvite(app, page, 'Website'), website)
    await button('Delete Spring flyer').click()
    await shot('3-delete')
    await dialog.getByRole('button', { name: 'Delete code' }).click()
    await button('Delete Spring flyer').waitFor({ state: 'detached' })
    await join('Ana Ruiz', website)
    await page.getByRole('button', { name: /2 members/ }).waitFor()

    assert.deepEqual(problems, [])
    console.log('ok: invite codes can be made, copied, relabeled and deleted in the app')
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
