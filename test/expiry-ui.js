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
    const confirm = page.locator('dialog', { hasText: 'Delete 2 older messages?' })
    const limit = page.locator('#about-keep')
    const choose = async (label) => {
      await limit.click()
      await page.getByRole('menuitemradio', { name: label, exact: true }).click()
    }

    await page.locator('.text', { hasText: 'old office' }).waitFor()
    await page.getByRole('button', { name: 'About General' }).click()
    await limit.getByText('Off').waitFor()
    assert.equal(await page.locator('.keep').count(), 0, 'nothing at the top without a limit')
    await limit.click()
    assert.equal(await page.locator('.menu [aria-checked="true"]').textContent(), 'Off')
    await shot('1-choices')
    await page.keyboard.press('Escape')

    // Cancelling the warning changes nothing.
    await choose('1 week')
    await confirm.waitFor()
    await shot('2-confirm')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await confirm.waitFor({ state: 'detached' })
    await limit.getByText('Off').waitFor()
    assert.equal(await page.locator('.message').count(), 3)

    await choose('1 week')
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await page.locator('.keep', { hasText: '1 week' }).waitFor()
    await limit.getByText('After 1 week').waitFor()
    await page.locator('.text', { hasText: 'old office' }).waitFor({ state: 'detached' })
    assert.equal(await page.locator('.message').count(), 1)

    // Any other limit. The timer at the top leads to the panel.
    await page.locator('.side').getByRole('button', { name: 'Close' }).click()
    await page.locator('.keep').click()
    await choose('Custom')
    const custom = page.locator('dialog', { hasText: 'Auto-delete' })
    assert.equal(await custom.getByLabel('Days, weeks or months').inputValue(), 'week')
    await custom.getByLabel('How many').fill('3')
    await custom.getByRole('button', { name: 'Save' }).click()
    await limit.getByText('After 3 weeks').waitFor()
    await limit.click()
    assert.equal(await page.locator('.menu [aria-checked="true"]').textContent(), 'Custom')
    await page.keyboard.press('Escape')
    await shot('3-room')

    // Removing the limit needs no warning and brings nothing back.
    await choose('Off')
    await page.locator('.keep').waitFor({ state: 'detached' })
    assert.equal(await page.locator('.message').count(), 1)

    // A new channel. Its panel deletes it.
    await page.getByRole('button', { name: 'Add to Channels' }).click()
    await page.getByRole('menuitem', { name: 'New channel' }).click()
    const create = page.locator('dialog', { hasText: 'New channel' })
    await create.getByLabel('Name', { exact: true }).fill('News')
    await create.getByRole('button', { name: 'Create' }).click()
    await page.getByRole('heading', { name: 'About this channel' }).waitFor()
    await choose('1 month')
    await page.locator('.keep', { hasText: '1 month' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Manage News' }).count(), 0)
    await page.getByRole('button', { name: 'Delete channel' }).click()
    await page.locator('dialog', { hasText: 'Delete News?' }).getByRole('button', { name: 'Delete' }).click()
    await page.locator('.row', { hasText: 'News' }).waitFor({ state: 'detached' })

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
