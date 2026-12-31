// Checks a built app: two people, one starts a community, the other joins, and both post.
// Usage: node test/installed-ui.js <path to the app's executable> [--public]
// --public uses the real network, and otherwise a private one on this computer.
// People's data goes to a temporary folder, so an installed copy that is in use is not touched.
const { _electron } = require('playwright-core')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')

const executablePath = path.resolve(process.argv[2])
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-installed-'))

async function main() {
  const testnet = process.argv.includes('--public') ? null : await createTestnet(4)
  const apps = []

  async function launch(name) {
    const args = ['--storage', path.join(dir, name)]
    if (testnet) args.push('--bootstrap', testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(','))
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const app = await _electron.launch({ executablePath, args })
    apps.push(app)
    // Keep the invite code off the real clipboard.
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (text) => (globalThis.copied = text)
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(60000)
    return { app, page }
  }
  const say = async (page, text) => {
    await page.locator('.conversation textarea').fill(text)
    await page.keyboard.press('Enter')
  }

  try {
    const { app, page: owner } = await launch('owner')
    const info = await app.evaluate(({ app }) => ({
      name: app.getName(), version: app.getVersion(), packaged: app.isPackaged, arch: process.arch
    }))
    console.log(JSON.stringify(info))
    if (!info.packaged) throw new Error('This is not a built app')

    const form = owner.locator('form', { hasText: 'Create community' })
    await form.getByLabel('Community name').fill('Maple Street')
    await form.getByLabel('Your name').fill('Owner')
    await form.getByRole('button', { name: 'Create community' }).click()
    await owner.getByRole('button', { name: 'Add to Rooms' }).click()
    await owner.getByRole('menuitem', { name: 'New room' }).click()
    await owner.locator('dialog').getByLabel('Name', { exact: true }).fill('General')
    await owner.locator('dialog').getByRole('button', { name: 'Create' }).click()
    await owner.locator('dialog').waitFor({ state: 'detached' }) // typing goes nowhere before that
    await owner.locator('.room-title h1', { hasText: 'General' }).waitFor()
    await say(owner, 'Hello from the owner')
    console.log('created a community')

    await owner.locator('.members-button').click()
    await owner.getByRole('button', { name: 'Invite people' }).click()
    await owner.getByRole('button', { name: 'New invite code' }).click()
    await owner.locator('dialog').getByLabel('Label').fill('Website')
    await owner.locator('dialog').getByRole('button', { name: 'Create code' }).click()
    await owner.getByRole('button', { name: 'Copy Website' }).click()
    let invite
    while (!(invite = await app.evaluate(() => globalThis.copied))) await owner.waitForTimeout(50)

    const { page: ana } = await launch('ana')
    await ana.getByLabel('Invite code').fill(invite)
    await ana.locator('form').first().getByLabel('Your name').fill('Ana')
    await ana.getByRole('button', { name: 'Join', exact: true }).click()
    await ana.locator('.row', { hasText: 'General' }).click()
    await ana.getByText('Hello from the owner').first().waitFor()
    await say(ana, 'Hello from Ana')
    await owner.getByText('Hello from Ana').first().waitFor()
    console.log('joined it, and messages arrive both ways')
  } finally {
    for (const app of apps) await app.close().catch(() => {})
    if (testnet) await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('PASSED')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
