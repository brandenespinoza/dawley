const test = require('brittle')
const { spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { Updates } = require('../electron/updates')

const PASSWORD = 'a password for tests'

test('signed versions are installed, and nothing else is', { timeout: 60000 }, async (t) => {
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

  // In place of a disk image: a file with what the new app's file has to say.
  const image = (version, text = 'version ' + version) => {
    const file = path.join(served, `Dawley-${version}.dmg`)
    fs.writeFileSync(file, text)
    return file
  }
  const sign = (file, password = PASSWORD, ...more) => release(['sign', file, '--key', key, ...more], password)

  const app = path.join(root, 'Dawley.app')
  fs.mkdirSync(app)
  fs.writeFileSync(path.join(app, 'text'), 'version 1.9.0')
  const installed = () => fs.readFileSync(path.join(app, 'text'), 'utf8')
  const open = () => {
    const u = new Updates({
      url: `http://127.0.0.1:${server.address().port}/releases/latest/download/`,
      key,
      version: '1.9.0',
      app,
      dir: path.join(root, 'app-update'),
      fetch,
      unpack: async (file, to) => {
        fs.mkdirSync(to)
        fs.copyFileSync(file, path.join(to, 'text'))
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
  t.is(release(['sign', ten], PASSWORD).status, 1, 'only with the key that the app has')
  t.absent(fs.existsSync(path.join(served, 'update.json')))
  t.is(release(['sign', ten, '--key', otherKey], PASSWORD, 'other').status, 0)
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
  t.ok(requests.includes('/releases/download/v1.10.0/Dawley-1.10.0.dmg'))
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

  await v.install()
  t.is(installed(), 'version 1.10.1')
  t.absent(fs.existsSync(path.join(root, 'app-update')))
})
