const test = require('brittle')
const { spawnSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { Updates, infoFor, payload, verify } = require('../electron/updates')

const PASSWORD = 'a password for tests'

for (const platform of ['mac', 'windows']) {
  test(`signed versions are installed on ${platform}, and nothing else is`, { timeout: 60000 }, (t) => installs(t, platform))
}

async function installs(t, platform) {
  const isMac = platform === 'mac'
  const extension = isMac ? 'dmg' : 'exe'
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'updates-'))
  const served = path.join(root, 'served')
  fs.mkdirSync(served)
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(req.url)
    const file = path.join(served, path.basename(req.url))
    if (!fs.existsSync(file)) return res.writeHead(404).end()
    fs.createReadStream(file).pipe(res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => {
    server.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const release = (args, input, dir = 'key') => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [path.join(__dirname, '../bin/release.js'), ...args, '--dir', path.join(root, dir)],
      { input, encoding: 'utf8' }
    )
    return { status, output: stdout + stderr }
  }
  t.is(release(['key'], 'short').status, 1)
  const made = release(['key'], PASSWORD)
  t.is(made.status, 0, made.output)
  const key = made.output.match(/package.json: (\S+)/)[1]
  t.is(release(['key'], PASSWORD).status, 1, 'never replaces a key')
  const otherKey = release(['key'], PASSWORD, 'other').output.match(/package.json: (\S+)/)[1]

  // In place of an installer: a file with what the new app's file has to say. The Mac's is always there.
  const image = (version, text = 'version ' + version) => {
    const mac = path.join(served, `Dawley-${version}.dmg`)
    if (!isMac) fs.writeFileSync(mac, 'for the Mac')
    fs.writeFileSync(path.join(served, `Dawley-${version}.${extension}`), text)
    return mac
  }
  const filesOf = (mac) => (isMac ? [mac] : [mac, mac.replace(/dmg$/, 'exe')])
  const sign = (file, password = PASSWORD, ...more) => release(['sign', ...filesOf(file), '--key', key, ...more], password)

  const app = path.join(root, 'Dawley.app')
  fs.mkdirSync(app)
  fs.writeFileSync(path.join(app, 'text'), 'version 1.9.0')
  const installed = () => fs.readFileSync(path.join(app, 'text'), 'utf8')
  const launched = []
  const open = () => {
    const u = new Updates({
      url: `http://127.0.0.1:${server.address().port}/releases/latest/download/`,
      key,
      version: '1.9.0',
      app,
      platform,
      dir: path.join(root, 'app-update'),
      fetch,
      unpack: async (file, to) => {
        fs.mkdirSync(to)
        fs.copyFileSync(file, path.join(to, 'text'))
      },
      launch: async (file, args) => {
        launched.push(args)
        fs.copyFileSync(file, path.join(app, 'text'))
      }
    })
    u.errors = []
    u.on('error', (err) => u.errors.push(err.message))
    return u
  }

  const u = open()
  await u.check()
  t.alike([u.ready, u.errors], [null, []], 'nothing released yet')

  const ten = image('1.10.0')
  t.ok(sign(ten, 'another password').output.includes('not the password'))
  t.is(release(['sign', ...filesOf(ten)], PASSWORD).status, 1, 'only with the key that the app has')
  t.absent(fs.existsSync(path.join(served, 'update.json')))
  t.is(release(['sign', ...filesOf(ten), '--key', otherKey], PASSWORD, 'other').status, 0)
  await u.check()
  t.alike([u.ready, u.errors.pop()], [null, 'The update is not signed with the release key'])

  t.is(sign(ten).status, 0)
  const info = JSON.parse(fs.readFileSync(path.join(served, 'update.json')))
  fs.writeFileSync(path.join(served, 'update.json'), JSON.stringify({ ...info, version: '1.11.0' }))
  await u.check()
  t.is(u.errors.pop(), 'The update is not signed with the release key', 'the version is signed too')

  fs.writeFileSync(path.join(served, 'update.json'), JSON.stringify(info))
  for (const wrong of ['version 6.6.6', 'version 1.10.0 and more']) {
    image('1.10.0', wrong)
    await u.check()
    t.alike([u.ready, u.errors.pop()], [null, 'The downloaded update is not the one that was signed'])
  }

  image('1.10.0')
  await u.check()
  t.alike([u.ready, u.errors], ['1.10.0', []])
  t.ok(requests.includes('/releases/download/v1.10.0/Dawley-1.10.0.' + extension))
  t.is(installed(), 'version 1.9.0', 'nothing changes yet')

  // The computer shut down before it was installed. It is not downloaded again.
  u.stop()
  requests.length = 0
  const v = open()
  await v.check()
  t.is(v.ready, '1.10.0')
  t.is(requests.length, 1)

  // A newer one arrives while that one waits.
  t.is(sign(image('1.10.1')).status, 0)
  await v.check()
  t.is(v.ready, '1.10.1')

  // An older one does nothing.
  t.is(sign(image('1.8.0')).status, 0)
  await v.check()
  t.alike([v.ready, v.errors], ['1.10.1', []])

  t.is(await v.install({ restart: true }), !isMac, 'the installer for Windows opens the app again')
  t.is(installed(), 'version 1.10.1')
  t.alike(launched, isMac ? [] : [['/S', '--updated', '--force-run']])
  t.is(fs.existsSync(path.join(root, 'app-update')), !isMac, 'which it runs from there')
}

test('one update.json serves every platform, and older Macs', async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const signed = (file, platform) => ({
    ...file,
    signature: crypto.sign(null, payload({ version: '1.2.3', ...file }, platform), privateKey).toString('base64')
  })
  const mac = { size: 1, sha256: 'aa' }
  const windows = { size: 2, sha256: 'bb' }
  const info = { version: '1.2.3', ...signed(mac, 'mac'), files: { windows: signed(windows, 'windows'), other: signed(windows, 'other') } }

  // What 0.1.3 to 0.3.0 sign and check.
  t.alike(payload(info), Buffer.from('p2p-community/update/1\n1.2.3\n1\naa'))
  t.ok(verify(info, key))
  t.ok(verify(infoFor(info, 'windows'), key, 'windows'))
  t.absent(verify(infoFor(info, 'windows'), key, 'other'), 'not as the file of another platform')
  t.absent(verify(infoFor(info, 'other'), key, 'windows'))
  t.absent(verify({ ...infoFor(info, 'windows'), version: '1.2.4' }, key, 'windows'))
  t.is(infoFor({ version: '1.2.3', ...signed(mac, 'mac') }, 'windows'), null, 'a version that is only for the Mac')
})
