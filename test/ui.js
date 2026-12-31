// Runs two real app windows and the always-on peer against a private network, as people would.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const { spawn } = require('child_process')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ui-'))
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const apps = []
  let peer = null

  async function launch(name, scheme = 'light') {
    const args = [root, '--storage', path.join(dir, name), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: scheme })
    apps.push(app)
    app.process().stderr.on("data", (d) => process.env.DEBUG_UI && process.stderr.write(name + ": " + d))
    app.process().stdout.on("data", (d) => process.env.DEBUG_UI && process.stderr.write(name + ": " + d))
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${name}: ${m.text()}`))
    return { app, page }
  }
  const problems = []
  const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
  const say = async (page, text, area = '.conversation') => {
    await page.locator(area + ' textarea').fill(text)
    await page.keyboard.press('Enter')
    await page.locator(area + ' .text', { hasText: text.replaceAll('**', '') }).first().waitFor()
  }

  try {
    const { app: ownerApp, page: owner } = await launch('owner')
    await owner.getByRole('heading', { name: 'Start a community' }).waitFor()
    await shot(owner, '1-welcome')
    await owner.locator('form').nth(1).getByLabel('Community name').fill('Maple Street')
    await owner.locator('form').nth(1).getByLabel('Your name').fill('Branden')
    await owner.getByRole('button', { name: 'Create community' }).click()

    for (const [kind, name] of [['channel', 'Announcements'], ['room', 'General']]) {
      await owner.getByRole('button', { name: `Add to ${kind === 'room' ? 'Rooms' : 'Channels'}` }).click()
      await owner.getByRole('menuitem', { name: 'New ' + kind }).click()
      await owner.locator('dialog').getByLabel('Name', { exact: true }).fill(name)
      await owner.locator('dialog').getByRole('button', { name: 'Create' }).click()
      await owner.locator('.room-title h1', { hasText: name }).waitFor()
    }
    await say(owner, 'Welcome! Say hello **here** or read https://docs.pears.com.')
    await owner.locator('.row[title^="You: Welcome! Say hello here or read https://docs.pears.com."]').waitFor()
    const previews = {
      '**bold** __italic__ ~~struck~~ `code`': 'bold italic struck code',
      '**bold with __italic__ inside**': 'bold with italic inside',
      'before```a **b**```after': 'before a **b** after',
      '2 ** 3, snake__case and ~~ alone': '2 ** 3, snake__case and ~~ alone',
      'see https://example.com/a__b__c.': 'see https://example.com/a__b__c.'
    }
    const shown = await owner.evaluate(async (texts) => {
      const { plain } = await import('./dom.js')
      return texts.map(plain)
    }, Object.keys(previews))
    assert.deepEqual(shown, Object.values(previews))

    await owner.getByRole('button', { name: /member/ }).click()
    const invite = await inviteFrom(ownerApp, owner, 'Website')

    peer = spawn(process.execPath, [path.join(root, 'bin/peer.js'), '--storage', path.join(dir, 'peer'), '--bootstrap', bootstrap, '--invite', invite])
    peer.stderr.on('data', (d) => problems.push('peer: ' + d))
    await new Promise((resolve) => peer.stdout.on('data', (d) => String(d).includes('ready in') && resolve()))

    const { page: ana } = await launch('ana', 'dark')
    await ana.getByLabel('Invite code').fill(invite)
    await ana.locator('form').first().getByLabel('Your name').fill('Ana Ruiz')
    await ana.getByRole('button', { name: 'Join' }).click()
    await ana.locator('.row', { hasText: 'General' }).click()
    await say(ana, 'Hi all, glad to be here')
    assert.equal(await ana.getByRole('button', { name: 'Add to Rooms' }).count(), 0)

    // Save the recovery phrase, after getting the check wrong once.
    await ana.getByRole('button', { name: 'Save your recovery phrase' }).click()
    await ana.locator('.phrase li').first().waitFor() // the next line does not wait
    const words = await ana.locator('.phrase li').allTextContents()
    assert.equal(words.length, 12)
    await shot(ana, '5-phrase')
    await ana.getByRole('button', { name: 'I wrote them down' }).click()
    await ana.getByRole('heading', { name: 'Check your phrase' }).waitFor()
    const checks = ana.locator('dialog input')
    for (const field of await checks.all()) await field.fill('wrong')
    await ana.getByRole('button', { name: 'Finish' }).click()
    await ana.getByText('Those words do not match').waitFor()
    const labels = await ana.locator('dialog .field span').allTextContents()
    for (const [i, label] of labels.entries()) {
      await checks.nth(i).fill(words[Number(label.replace('Word ', '')) - 1])
    }
    await ana.getByRole('button', { name: 'Finish' }).click()
    await ana.locator('.phrase-notice').waitFor({ state: 'hidden' })

    // Reply, react and send a picture.
    const greeting = owner.locator('.message', { hasText: 'glad to be here' }).first()
    await greeting.hover()
    await greeting.getByRole('button', { name: 'Reply' }).click()
    await say(owner, 'Good to see you')
    await ana.locator('.quote', { hasText: 'glad to be here' }).waitFor()
    await greeting.hover()
    await greeting.getByRole('button', { name: 'React' }).click()
    await owner.getByRole('menuitem', { name: '🎉' }).click()
    await ana.locator('.reaction').waitFor()
    const file = path.join(dir, 'dot.png')
    fs.writeFileSync(file, picture)
    await ownerApp.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ filePaths: [f] })
    }, file)
    await owner.locator('.conversation').getByRole('button', { name: 'Attach files' }).click()
    await owner.locator('.sending-file').waitFor()
    await owner.keyboard.press('Enter')
    await ana.locator('.picture img').waitFor()

    // A channel post with a comment that a new moderator deletes.
    await owner.locator('.row', { hasText: 'Announcements' }).click()
    await say(owner, 'Version one is out')
    await ana.locator('.row', { hasText: 'Announcements' }).click()
    await ana.getByText('Only admins post in this channel.').waitFor()
    await ana.getByRole('button', { name: 'Comment', exact: true }).click()
    await say(ana, 'Congratulations', '.comments')
    await shot(ana, '3-comments')
    await owner.getByRole('button', { name: '1 comment' }).click()
    await owner.locator('.comments .text', { hasText: 'Congratulations' }).waitFor()

    await owner.getByRole('button', { name: /member/ }).click()
    await owner.getByRole('button', { name: 'Manage Ana Ruiz' }).click()
    await shot(owner, '2-members')
    await owner.getByRole('menuitem', { name: 'Make mod' }).click()
    await ana.locator('.me', { hasText: 'Mod' }).waitFor()

    // Someone joins, and catches up, while only the always-on peer is running.
    for (const app of apps.splice(0)) await app.close()
    const { page: ben } = await launch('ben')
    await ben.getByLabel('Invite code').fill(invite)
    await ben.locator('form').first().getByLabel('Your name').fill('Ben')
    await ben.getByRole('button', { name: 'Join' }).click()
    await ben.locator('.row', { hasText: 'General' }).click()
    await ben.locator('.picture img').waitFor()
    await say(ben, 'I joined while everyone was away')
    await shot(ben, '4-room')
    assert.ok((await ben.locator('.conversation textarea').boundingBox()).height > 30)

    // The moderator comes back, reads that, and removes Ben.
    const { page: mod } = await launch('ana')
    await mod.locator('.row', { hasText: 'General' }).click()
    await mod.locator('.text', { hasText: 'while everyone was away' }).waitFor()
    await mod.getByRole('button', { name: /member/ }).click()
    await mod.getByRole('button', { name: 'Manage Ben' }).click()
    assert.equal(await mod.getByRole('menuitem').count(), 1, 'a mod can only remove')
    await mod.getByRole('menuitem', { name: 'Remove and ban' }).click()
    await mod.locator('dialog').getByRole('button', { name: 'Remove and ban' }).click()
    await ben.getByText('You were removed').waitFor()
    await say(mod, 'Back to normal')

    // Ben erases the community and is back at the start.
    await ben.getByRole('button', { name: 'Erase it from this device' }).click()
    await ben.getByRole('heading', { name: 'Join a community' }).waitFor()

    // The ban still holds there, in the same open window and with a code that still works.
    assert.equal(await mod.getByRole('button', { name: 'Invite people' }).count(), 0, 'mods do not invite')
    await ben.getByLabel('Invite code').fill(invite)
    await ben.getByRole('button', { name: 'Join' }).click()
    await ben.getByRole('heading', { name: 'You can’t join this community' }).waitFor()
    assert.equal(await mod.locator('.members li', { hasText: 'Ben' }).count(), 0)
    await shot(ben, '8-refused')
    await ben.getByRole('button', { name: 'Back' }).click()
    await ben.getByRole('heading', { name: 'Join a community' }).waitFor()

    // Ana links a second device, which has her name and role, then loses the first one.
    await mod.locator('.me').click()
    await mod.locator('#you-devices').click()
    await mod.getByRole('button', { name: 'Link a device' }).click()
    const code = await mod.locator('dialog textarea').inputValue()
    await ben.getByRole('button', { name: 'Link this device' }).click()
    await ben.getByLabel('Device code').fill(code)
    await ben.locator('dialog').getByRole('button', { name: 'Link' }).click()
    await ben.locator('.me', { hasText: 'Mod' }).waitFor()
    await ben.locator('.me', { hasText: 'Ana Ruiz' }).waitFor()
    await mod.locator('dialog').waitFor({ state: 'detached' })
    await shot(mod, '6-devices')
    await ben.locator('.row', { hasText: 'General' }).click()
    await say(ben, 'Same person, other device')
    await mod.locator('.message.own', { hasText: 'other device' }).waitFor()

    const { page: fresh } = await launch('fresh')
    await fresh.getByRole('button', { name: 'Use your recovery phrase' }).click()
    await fresh.getByLabel('Your 12 words, in order').fill(words.join(' '))
    await shot(fresh, '7-recover')
    await fresh.locator('dialog').getByRole('button', { name: 'Recover' }).click()
    await fresh.locator('.me', { hasText: 'Ana Ruiz' }).waitFor()
    await ben.getByText('This device is signed out').waitFor()
    await mod.getByText('This device is signed out').waitFor()

    // Leftovers from a version with other rules can be erased.
    const data = path.join(dir, 'old', 'data')
    const leftovers = path.join(data, 'communities', 'aa')
    fs.mkdirSync(leftovers, { recursive: true })
    fs.writeFileSync(path.join(data, 'communities.json'), JSON.stringify({ communities: ['aa'] }))
    fs.writeFileSync(path.join(leftovers, 'local.json'), JSON.stringify({ key: '00', encryptionKey: '00' }))
    const { page: old } = await launch('old')
    await old.getByRole('heading', { name: 'Made with an earlier version' }).waitFor()
    await old.getByRole('button', { name: 'Erase it from this device' }).click()
    await old.getByRole('heading', { name: 'Start a community' }).waitFor()

    assert.deepEqual(problems, [])
    console.log('ok: the whole app works with an owner, a mod, a user, several devices and the always-on peer')
  } catch (err) {
    for (const [i, app] of apps.entries()) await shot(await app.firstWindow(), 'failure-' + i)?.catch?.(() => {})
    console.error(problems)
    throw err
  } finally {
    for (const app of apps) await app.close().catch(() => {})
    if (peer) {
      peer.kill()
      await new Promise((resolve) => peer.once('exit', resolve))
    }
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
