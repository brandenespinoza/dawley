// Makes, copies, relabels and deletes invite codes in the real app, before and after a ban, and
// changes the settings for who can invite.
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
    const ana = await join('Ana Ruiz', website)
    await page.getByRole('button', { name: /2 members/ }).waitFor()

    // Members get codes of their own while an admin allows it.
    assert.equal((await ana.state()).invites, null)
    const communityMenu = page.locator('.community-name')
    const toggle = page.getByRole('switch', { name: 'User Invite Codes' })
    await communityMenu.click()
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    assert.equal(await toggle.isChecked(), false)
    await toggle.click()
    await page.locator('#user-invites:checked').waitFor()
    await until(async () => (await ana.state()).invites, 'Ana may invite')
    const hers = await ana.createInvite({ label: 'Friends' })
    await join('Ben Ode', hers)
    await page.getByRole('button', { name: /3 members/ }).waitFor()
    await shot('4-settings')

    await toggle.click()
    await dialog.getByText('There is 1 such code now').waitFor()
    await shot('5-turn-off')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await toggle.isChecked(), true, 'nothing changed')
    await toggle.click()
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await page.locator('#user-invites:not(:checked)').waitFor()
    await until(async () => (await ana.state()).invites === null, 'Ana may not invite')

    const admins = page.getByRole('switch', { name: 'Admin Invite Codes' })
    assert.equal(await admins.isChecked(), true)
    await admins.click()
    await dialog.getByText('Every invite code that belongs to an admin').waitFor()
    await dialog.getByRole('button', { name: 'Turn off' }).click()
    await page.locator('#admin-invites:not(:checked)').waitFor()

    await button('Rename').click()
    await dialog.getByLabel('Community name').fill('Oak Street')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await communityMenu.getByText('Oak Street').waitFor()
    await communityMenu.click()
    await page.getByRole('menuitem', { name: 'Invite people' }).click()
    assert.equal(await copyInvite(app, page, 'Website'), website, 'the code of the owner stays')

    // An admin has the settings too, but not the one about admins.
    await page.getByRole('button', { name: 'Close invite codes' }).click()
    await page.getByRole('button', { name: /3 members/ }).click()
    await button('Manage Ana Ruiz').click()
    await page.getByRole('menuitem', { name: 'Transfer ownership' }).click()
    await dialog.getByRole('button', { name: 'Transfer ownership' }).click()
    await until(async () => (await ana.state()).isOwner, 'Ana owns the community')
    await page.locator('.me', { hasText: 'Admin' }).waitFor()
    await communityMenu.click()
    assert.equal(await page.getByRole('menuitem', { name: 'Invite people' }).count(), 0)
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    await toggle.waitFor()
    assert.equal(await admins.count(), 0)
    await shot('6-admin')

    // Losing the right to an open panel closes it, and the window keeps up with what follows.
    const me = (await ana.state()).members.find((m) => m.name === 'Branden').key
    await ana.setRole({ key: me, role: 'user' })
    await toggle.waitFor({ state: 'detached' })
    await ana.setInvites({ group: 'user', on: true })
    await page.locator('.members-button').click()
    await button('Invite people').click()
    await button('New invite code').waitFor()
    await ana.setInvites({ group: 'user', on: false })
    await button('New invite code').waitFor({ state: 'detached' })
    await ana.setRole({ key: me, role: 'mod' })
    await page.locator('.me', { hasText: 'Mod' }).waitFor()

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
