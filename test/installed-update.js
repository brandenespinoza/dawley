// Checks on a Mac that an installed copy updates itself: builds two versions that follow a throwaway
// release key, offers the second one on this computer, and presses the button in the first.
// Usage: node test/installed-update.js [folder to work in]
// The app is opened as macOS opens it, because its permissions depend on that. Everything it stores
// goes to the working folder, so an installed copy that is in use is not touched.
const { chromium } = require('playwright-core')
const { execFileSync } = require('child_process')
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(path.resolve(process.argv[2] || os.tmpdir()), 'update-test-'))
const PASSWORD = 'only for this test'
const PORT = 9377

const release = (...args) => {
  const file = path.join(root, 'bin/release.js')
  const all = [file, ...args, '--dir', path.join(dir, 'key')]
  return execFileSync(process.execPath, all, { input: PASSWORD, encoding: 'utf8' })
}

function build(version, url, key) {
  const output = path.join(dir, 'build-' + version)
  const set = { 'directories.output': output, 'extraMetadata.version': version, 'extraMetadata.updates.url': url, 'extraMetadata.updates.key': key }
  execFileSync(
    path.join(root, 'node_modules/.bin/electron-builder'),
    ['--mac', `dmg:${process.arch}`, '--publish', 'never', ...Object.entries(set).map(([k, v]) => `-c.${k}=${v}`)],
    { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }
  )
  console.log('built', version)
  return { app: path.join(output, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Dawley.app'), dmg: path.join(output, `Dawley-${version}.dmg`) }
}

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const served = path.join(dir, 'served')
  fs.mkdirSync(served)
  const server = http.createServer((req, res) => {
    const file = path.join(served, path.basename(req.url))
    if (!fs.existsSync(file)) return res.writeHead(404).end()
    fs.createReadStream(file).pipe(res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/releases/latest/download/`

  // The window of the app that runs now.
  const connect = () =>
    until(async () => {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
      const page = browser.contexts()[0] && browser.contexts()[0].pages()[0]
      if (page) return { browser, page }
      await browser.close() // the old version, on its way out
    }, 'the app opens', 60000)
  const versionIn = (app) =>
    JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/app/package.json'))).version
  const seal = (app) => execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })

  const installed = path.join(dir, 'installed', 'Dawley.app')
  try {
    const key = release('key').match(/package.json: (\S+)/)[1]
    const one = build('0.9.1', url, key)
    const two = build('0.9.2', url, key)
    fs.mkdirSync(path.dirname(installed))
    execFileSync('ditto', [one.app, installed])
    seal(installed)
    fs.copyFileSync(two.dmg, path.join(served, 'Dawley-0.9.2.dmg'))
    release('sign', path.join(served, 'Dawley-0.9.2.dmg'), '--key', key)

    const flags = ['--storage', path.join(dir, 'data'), '--bootstrap', bootstrap, `--remote-debugging-port=${PORT}`]
    execFileSync('open', ['-n', installed, '--args', ...flags])
    let { browser, page } = await connect()
    const form = page.locator('form', { hasText: 'Create community' })
    await form.getByLabel('Community name').fill('Maple Street')
    await form.getByLabel('Your name').fill('Owner')
    await form.getByRole('button', { name: 'Create community' }).click()
    await page.getByText('Maple Street').first().waitFor()

    const button = page.getByRole('button', { name: 'Restart to update' })
    await button.waitFor({ timeout: 120000 })
    console.log('the update is ready')
    await page.screenshot({ path: path.join(dir, 'update-ready.png') })
    assert.equal(versionIn(installed), '0.9.1')
    await button.click().catch(() => {})
    await browser.close().catch(() => {})
    await until(() => versionIn(installed) === '0.9.2', 'the new version is in place', 60000)
    seal(installed)
    console.log('the new version is in place')

    ;({ browser, page } = await connect())
    await page.getByText('Maple Street').first().waitFor({ timeout: 60000 })
    assert.equal(await page.getByRole('button', { name: 'Restart to update' }).isVisible(), false)
    assert.equal(fs.existsSync(path.join(dir, 'data/app-update')), false)
    console.log('it opened again by itself, with the community still there')
    await browser.close().catch(() => {})
    console.log('Passed. Everything is in ' + dir)
  } finally {
    try {
      execFileSync('pkill', ['-f', installed]) // only the copy in this test's own folder
    } catch {}
    server.close()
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
