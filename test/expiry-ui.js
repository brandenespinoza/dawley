// Sets and removes a time limit in the real app, on a community with older messages.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-expiry-'))
const DAY = 24 * 60 * 60 * 1000

// A community whose first messages are ten days old.
async function seed(bootstrap) {
  const client = new Client(path.join(dir, 'owner', 'data'), { bootstrap })
  await client.open()
  const owner = client.get(await client.create({ community: 'Maple Street', name: 'Owner' }))
  owner.now = () => Date.now() - 10 * DAY
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await owner.send({ room, text: 'Meet at the old office' })
  await owner.send({ room, text: 'Parking is on the left' })
  owner.now = Date.now
  await owner.send({ room, text: 'We have moved to the new office' })
  await client.close()
}

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  let app = null
  try {
    await seed(testnet.bootstrap)
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const form = page.locator('dialog', { hasText: 'Room settings' })
    const confirm = page.locator('dialog', { hasText: 'Delete 2 older messages?' })
    const edit = async () => {
      await page.getByRole('button', { name: 'Manage General' }).click()
      await page.getByRole('menuitem', { name: 'Room settings' }).click()
    }

    await page.locator('.text', { hasText: 'old office' }).waitFor()
    await edit()
    assert.equal(await form.locator('.keep-row').isVisible(), false)
    await form.getByLabel('Automatically delete old messages').check()
    await form.getByLabel('How many').fill('1')
    await form.getByLabel('Days, weeks or months').selectOption('week')
    await shot('1-limit')

    // Cancelling the warning changes nothing.
    await form.getByRole('button', { name: 'Save' }).click()
    await confirm.waitFor()
    await shot('2-confirm')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await form.getByText('Nothing was changed').waitFor()
    assert.equal(await page.locator('.message').count(), 3)

    await form.getByRole('button', { name: 'Save' }).click()
    await confirm.getByRole('button', { name: 'Delete and save' }).click()
    await form.waitFor({ state: 'detached' })
    await page.locator('.keep', { hasText: '1 week' }).waitFor()
    await page.locator('.text', { hasText: 'old office' }).waitFor({ state: 'detached' })
    assert.equal(await page.locator('.message').count(), 1)
    await shot('3-room')

    // Removing the limit needs no warning and brings nothing back.
    await edit()
    assert.equal(await form.getByLabel('Days, weeks or months').inputValue(), 'week')
    await form.getByLabel('Automatically delete old messages').uncheck()
    await form.getByRole('button', { name: 'Save' }).click()
    await page.locator('.keep').waitFor({ state: 'detached' })
    assert.equal(await page.locator('.message').count(), 1)

    // A new channel can have a limit from the start.
    await page.getByRole('button', { name: 'Add to Channels' }).click()
    await page.getByRole('menuitem', { name: 'New channel' }).click()
    const create = page.locator('dialog', { hasText: 'New channel' })
    await create.getByLabel('Name', { exact: true }).fill('News')
    await create.getByLabel('Automatically delete old messages').check()
    await create.getByRole('button', { name: 'Create' }).click()
    await page.locator('.keep', { hasText: '1 month' }).waitFor()

    assert.deepEqual(problems, [])
    console.log('ok: a time limit can be set, changed and removed in the app')
  } finally {
    if (app) await app.close().catch(() => {})
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
