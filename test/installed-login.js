// Checks on a built app that it takes itself out of what opens at login, where version 0.1.3 could
// have put it, and that it does so only once. This changes the login items and the app data of
// whoever runs it, so it only runs on a machine that is thrown away afterwards.
// Usage: CI=true node test/installed-login.js <path to the app's executable>
const { _electron } = require('playwright-core')
const assert = require('assert')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const executablePath = path.resolve(process.argv[2])

async function main() {
  if (!process.env.CI) throw new Error('This test is only for a machine that is thrown away')
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const launch = async (...more) => {
    const app = await _electron.launch({ executablePath, args: ['--bootstrap', bootstrap, ...more] })
    await app.firstWindow()
    return app
  }
  const opensAtLogin = (app) => app.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)
  const add = async (app) => {
    await app.evaluate(({ app }) => app.setLoginItemSettings({ openAtLogin: true }))
    await until(() => opensAtLogin(app), 'it opens at login', 10000)
  }

  // As 0.1.3 left it. The marker is what tells that this was undone.
  let app = await launch()
  try {
    await add(app)
    await app.evaluate(({ app }) => process.getBuiltinModule('fs').rmSync(app.getPath('userData') + '/login-item-dropped'))
    await app.close()
    app = await launch('--background') // which is how it was opened at login, or after an update
    assert.equal(await opensAtLogin(app), false, 'it no longer opens at login')

    await add(app)
    await app.close()
    app = await launch()
    assert.equal(await opensAtLogin(app), true, 'a later choice stays')
    await app.evaluate(({ app }) => app.setLoginItemSettings({ openAtLogin: false }))
    console.log('ok: the app takes itself out of the login items once')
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
