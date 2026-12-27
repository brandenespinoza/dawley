// Checks on a built app that "Keep this community available" makes it open at login and keeps the
// computer awake. This changes the login items and the app data of whoever runs it, so it only runs
// on a machine that is thrown away afterwards.
// Usage: CI=true node test/installed-available-ui.js <path to the app's executable>
const { _electron } = require('playwright-core')
const assert = require('assert')
const path = require('path')
const { execFileSync } = require('child_process')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const executablePath = path.resolve(process.argv[2])

async function main() {
  if (!process.env.CI) throw new Error('This test is only for a machine that is thrown away')
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const launch = (...more) => _electron.launch({ executablePath, args: ['--bootstrap', bootstrap, ...more] })
  const login = (app) => app.evaluate(({ app }) => app.getLoginItemSettings())
  const awake = () => /PreventUserIdleSystemSleep.*Electron|Electron.*PreventUserIdleSystemSleep|NoIdleSleepAssertion.*Electron/.test(
    execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' })
  )
  const open = async (page) => {
    page.setDefaultTimeout(60000)
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    return page.getByRole('switch', { name: 'Keep this community available' })
  }

  let app = await launch()
  try {
    let page = await app.firstWindow()
    page.setDefaultTimeout(60000)
    const form = page.locator('form', { hasText: 'Create community' })
    await form.getByLabel('Community name').fill('Maple Street')
    await form.getByLabel('Your name').fill('Owner')
    await form.getByRole('button', { name: 'Create community' }).click()
    console.log('before', JSON.stringify(await login(app)))
    assert.equal((await login(app)).openAtLogin, false)
    let toggle = await open(page)
    await toggle.click()
    await page.locator('dialog').getByRole('button', { name: 'Keep available' }).click()
    await page.locator('#available:checked').waitFor()
    await until(async () => (await login(app)).openAtLogin, 'it opens at login', 10000).finally(async () =>
      console.log('on', JSON.stringify(await login(app)))
    )
    console.log(execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }))
    assert.ok(awake(), 'it keeps the computer awake')

    await app.close()
    app = await launch('--background')
    await until(awake, 'it keeps the computer awake without a window')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0)
    assert.equal((await login(app)).openAtLogin, true)

    const shown = app.waitForEvent('window')
    await app.evaluate(({ app }) => void app.emit('activate'))
    page = await shown
    toggle = await open(page)
    await toggle.click()
    await page.locator('#available:not(:checked)').waitFor()
    await until(async () => !(await login(app)).openAtLogin, 'it no longer opens at login')
    await until(() => !awake(), 'the computer may sleep again')
    console.log('ok: a built app opens at login and keeps the computer awake while it is told to')
  } finally {
    await app.close()
    await testnet.destroy()
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
