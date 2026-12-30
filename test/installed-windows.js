// Installs the app on Windows as a person would get it, checks it, runs the tests for installed apps
// on it, and removes it again. It installs for whoever runs it, so it only runs on a machine that is
// thrown away afterwards.
// Usage: CI=true node test/installed-windows.js <Dawley-1.2.3.exe> <version it should have>
const { _electron } = require('playwright-core')
const { execFileSync } = require('child_process')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { until } = require('./helpers')

const [installer, version] = process.argv.slice(2)
// Permanent, see electron-builder.yml and electron/main.js.
const home = path.join(process.env.LOCALAPPDATA, 'Programs', 'p2p-community')
const data = path.join(process.env.LOCALAPPDATA, 'p2p-community')
const shortcuts = [
  path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Dawley.lnk'),
  path.join(os.homedir(), 'Desktop/Dawley.lnk')
]
const exe = path.join(home, 'Dawley.exe')
const run = (file, ...args) => {
  const start = Date.now()
  execFileSync(file, args, { stdio: 'inherit' })
  console.log(path.basename(file), ...args, 'took', Math.round((Date.now() - start) / 1000), 's')
}
const powershell = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

async function main() {
  if (!process.env.CI) throw new Error('This test is only for a machine that is thrown away')
  console.log('installer', (fs.statSync(installer).size / 1e6).toFixed(1), 'MB')
  run(path.resolve(installer), '/S')
  assert.ok(fs.existsSync(exe), 'it is installed')
  for (const file of shortcuts) assert.ok(fs.existsSync(file), file)

  const about = JSON.parse(fs.readFileSync(path.join(home, 'resources/app/package.json')))
  const own = require('../package.json')
  assert.equal(about.version, version)
  assert.deepEqual(about.updates, own.updates, 'it can find and accept the next update')
  const bytes = fs.readFileSync(exe)
  const kinds = { 0x8664: 'x64', 0xaa64: 'arm64' }
  const kind = kinds[bytes.readUInt16LE(bytes.readUInt32LE(0x3c) + 4)]
  assert.equal(kind, os.arch(), 'it is the one for this processor')
  const longest = fs.readdirSync(home, { recursive: true }).reduce((a, b) => (b.length > a.length ? b : a))
  assert.ok(longest.length < 180, 'long paths fail for people with long names: ' + longest)
  const prebuilds = fs.readdirSync(home, { recursive: true }).filter((f) => /prebuilds[\\/][^\\/]+$/.test(f))
  assert.ok(prebuilds.length > 20 && prebuilds.every((f) => f.endsWith('win32-' + kind)), 'only its own native modules')
  const listed = powershell(
    "Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | ? { $_.UninstallString -like '*p2p-community*' } | % { $_.PSChildName + ' ' + $_.DisplayName }"
  )
  console.log('in the list of apps:', listed)
  assert.match(listed, /Dawley/)

  // Where its data goes without --storage, and that the taskbar takes a badge.
  const testnet = await createTestnet(4)
  const app = await _electron.launch({
    executablePath: exe,
    args: ['--bootstrap', testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')]
  })
  const page = await app.firstWindow()
  await page.locator('form', { hasText: 'Create community' }).waitFor({ timeout: 60000 })
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data)
  const kept = path.join(data, 'kept')
  fs.writeFileSync(kept, '')
  await page.evaluate(() => window.bridge.setBadge(3))
  await page.evaluate(() => window.bridge.setBadge(0))
  await app.close()
  await testnet.destroy()
  console.log('ok: installed, and its files are where they belong')

  const node = process.execPath
  run(node, 'test/installed-ui.js', exe)
  run(node, 'test/installed-pictures-ui.js', exe)
  execFileSync(node, ['test/private-ui.js'], { stdio: 'inherit', env: { ...process.env, APP: exe } })

  // The uninstaller goes on in a copy of itself.
  const start = Date.now()
  run(path.join(home, 'Uninstall Dawley.exe'), '/S')
  await until(() => !fs.existsSync(exe) && shortcuts.every((file) => !fs.existsSync(file)), 'it is removed', 180000)
  console.log('removed after', Math.round((Date.now() - start) / 1000), 's')
  assert.ok(fs.existsSync(kept), 'and what the person has stays')
  console.log('PASSED')
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
