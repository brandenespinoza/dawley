// Signs out a device in the real app, and then blocks it with the recovery phrase.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lost-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const laptop = new Client(path.join(dir, 'laptop'), { bootstrap: testnet.bootstrap, deviceName: 'Old laptop' })
  let app = null
  try {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'ann'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, 'lost-' + name + '.png') })
    const dialog = page.locator('dialog')

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Ann Lee')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: /Save your recovery phrase/ }).click()
    const words = await dialog.locator('.phrase li').allTextContents()
    await dialog.getByRole('button', { name: 'I wrote them down' }).click()
    await page.getByRole('heading', { name: 'Check your phrase' }).waitFor()
    for (const input of await dialog.locator('input').all()) {
      await input.fill(words[Number((await input.getAttribute('name')).slice(4))])
    }
    await dialog.getByRole('button', { name: 'Finish' }).click()
    await dialog.waitFor({ state: 'detached' })

    await page.getByRole('button', { name: /Ann Lee/ }).first().click()
    await page.getByRole('menuitem', { name: 'Your devices' }).click()
    await page.getByRole('button', { name: 'Link a device' }).click()
    const code = await dialog.locator('.code').inputValue()
    await laptop.open()
    await laptop.link({ code })
    await dialog.waitFor({ state: 'detached' })
    await until(() => laptop.account.chain, 'the laptop is trusted')
    assert.equal(await page.locator('.exposed').count(), 0)
    assert.ok(!(await page.locator('.side').innerText()).includes('false'))

    await page.getByRole('button', { name: 'Sign out Old laptop' }).click()
    await shot('1-sign-out')
    await dialog.getByRole('button', { name: 'Sign out' }).click()
    await page.getByText('Was the device you signed out lost or stolen?').waitFor()
    await shot('2-notice')
    await page.getByRole('button', { name: 'Block with recovery phrase' }).click()
    await dialog.getByLabel('Recovery phrase').fill(words.slice(1).join(' '))
    await dialog.getByRole('button', { name: 'Block', exact: true }).click()
    await dialog.getByText('That is not a valid recovery phrase').waitFor()
    await dialog.getByLabel('Recovery phrase').fill(words.join(' '))
    await shot('3-block')
    await dialog.getByRole('button', { name: 'Block', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.locator('.exposed').waitFor({ state: 'detached' })
    assert.deepEqual(problems, [])
    console.log('ok')
  } finally {
    if (app) await app.close().catch(() => {})
    await laptop.close()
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
