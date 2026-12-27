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
// The real path, because the list of processes has that one.
const dir = fs.realpathSync(fs.mkdtempSync(path.join(path.resolve(process.argv[2] || os.tmpdir()), 'update-test-')))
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

  const installed = path.join(dir, 'installed', 'Dawley.app')
  const running = () => {
    const lines = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    // Not its helpers, one of which starts the app again and has the same arguments for a moment.
    const main = lines.map((l) => l.trim()).filter((l) => l.replace(/^\d+ /, '').startsWith(installed + '/Contents/MacOS/'))
    return main.filter((l) => !l.includes('--type='))
  }
  // The app runs without a window, with the settings it was started with and only one `--background`.
  const hidden = async (what) => {
    const line = await until(() => running().find((l) => l.includes('--tried-update=')), what, 90000)
    const count = (text) => line.split(text).length - 1
    for (const flag of ['--storage', '--bootstrap', '--background', '--tried-update=']) {
      assert.equal(count(flag), 1, `${flag} once in ${line}`)
    }
    // It would start again within seconds if it went on trying.
    await new Promise((resolve) => setTimeout(resolve, 30000))
    assert.deepEqual(running(), [line]) // still the same process
    const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    assert.equal(pages.filter((p) => p.type === 'page').length, 0, 'no window')
  }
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

    const updateButton = (page) => page.getByRole('button', { name: 'Restart to update' })
    const button = updateButton(page)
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

    // With "Keep this community available" on and no window, it updates by itself. First while that
    // can't work, because the app may not be replaced.
    const publish = (version, dmg) => {
      const file = path.join(served, `Dawley-${version}.dmg`)
      fs.copyFileSync(dmg, file)
      release('sign', file, '--key', key)
    }
    const stop = async () => {
      await browser.close().catch(() => {})
      assert.equal(running().length, 1)
      process.kill(parseInt(running()[0]))
      await until(() => running().length === 0, 'the app ends', 30000)
    }
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Community settings' }).click()
    await page.getByRole('switch', { name: 'Keep this community available' }).click()
    await page.locator('dialog').getByRole('button', { name: 'Keep available' }).click()
    await page.locator('#available:checked').waitFor()
    await stop()
    const three = build('0.9.3', url, key)
    const four = build('0.9.4', url, key)
    publish('0.9.3', three.dmg)
    execFileSync('open', ['-n', installed, '--args', ...flags])
    ;({ browser, page } = await connect())
    await updateButton(page).waitFor({ timeout: 120000 })
    fs.chmodSync(path.dirname(installed), 0o555)
    await page.close()
    await browser.close().catch(() => {})
    await hidden('it starts again without a window')
    assert.equal(versionIn(installed), '0.9.2')
    console.log('an update that fails without a window is tried only once')

    fs.chmodSync(path.dirname(installed), 0o755)
    execFileSync('open', [installed])
    ;({ browser, page } = await connect())
    await updateButton(page).click({ timeout: 120000 }).catch(() => {})
    await browser.close().catch(() => {})
    await until(() => versionIn(installed) === '0.9.3', 'the button still installs it', 60000)
    ;({ browser, page } = await connect())
    await page.getByText('Maple Street').first().waitFor({ timeout: 60000 })
    assert.ok(running().every((l) => !/--background|--tried-update/.test(l)), 'the button restarts with a window')
    await stop()
    console.log('the button installs it, and the app has a window again')

    publish('0.9.4', four.dmg)
    execFileSync('open', ['-n', installed, '--args', ...flags, '--background'])
    await until(() => versionIn(installed) === '0.9.4', 'it updates without a window', 120000)
    await hidden('it starts again without a window')
    seal(installed)
    execFileSync('open', [installed])
    ;({ browser, page } = await connect())
    await page.getByText('Maple Street').first().waitFor({ timeout: 60000 })
    console.log('it updated by itself without a window')
    await browser.close().catch(() => {})
    console.log('Passed. Everything is in ' + dir)
  } finally {
    if (fs.existsSync(path.dirname(installed))) fs.chmodSync(path.dirname(installed), 0o755)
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
