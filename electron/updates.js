// Finds a new version of the app, downloads it, checks it, and puts it in place of this one.
//
// `update.json` says what the newest version is, and is signed with the release key. The app holds
// the public half of that key. So whoever hosts the files can hold an update back, but cannot make
// anyone run something else. Nothing here relies on a signature of Apple or Microsoft, because the
// app has none.
//
// One `update.json` serves every platform:
//   { version, size, sha256, signature, files: { windows: { size, sha256, signature } } }
// The outer three are about the Mac, because copies from 0.1.3 on read only those. A later version can
// add names to `files`, such as one for each kind of processor. Copies ignore names they don't know.
const { execFile, spawn } = require('child_process')
const crypto = require('crypto')
const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const { promisify } = require('util')

const run = promisify(execFile)
const { mkdir, rename, rm } = fs.promises

const CHECK_EVERY = 60 * 60 * 1000
const MAX_INFO = 10000

// What the release key signs. The platform is part of it, so that a file for one can't be passed off
// as the file for another. Installed Macs know only the first form.
const payload = ({ version, size, sha256 }, platform = 'mac') =>
  Buffer.from((platform === 'mac' ? ['p2p-community/update/1'] : ['p2p-community/update/2', platform]).concat(version, size, sha256).join('\n'))

// The part of `update.json` for one platform, or null if this version is not out for it.
function infoFor(info, platform) {
  if (platform === 'mac') return info
  const file = info && info.files && info.files[platform]
  return file ? { ...file, version: info.version } : null
}

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  const i = x.findIndex((n, j) => n !== y[j])
  return i !== -1 && x[i] > y[i]
}

function verify(info, key, platform = 'mac') {
  const { version, size, sha256, signature } = info || {}
  if (typeof version !== 'string' || !VERSION.test(version) || !Number.isSafeInteger(size)) return false
  if (typeof sha256 !== 'string' || typeof signature !== 'string') return false
  const publicKey = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
  return crypto.verify(null, payload(info, platform), publicKey, Buffer.from(signature, 'base64'))
}

async function hashOf(file) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Copies the app out of the disk image, with everything that its seal covers.
async function unpack(file, to) {
  const mount = to + '-image'
  await mkdir(mount, { recursive: true })
  await run('hdiutil', ['attach', file, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount])
  try {
    const name = (await fs.promises.readdir(mount)).find((n) => n.endsWith('.app'))
    if (!name) throw new Error('There is no app in the disk image')
    await run('ditto', [path.join(mount, name), to])
  } finally {
    await run('hdiutil', ['detach', mount, '-force'])
  }
  await run('codesign', ['--verify', '--deep', '--strict', to])
}

// How each platform turns the downloaded file into the installed app. `prepare` runs as soon as the
// file is here, and `install` when the app quits, with whether the app should open again. It says
// whether it takes care of that, and if not, the app does it.
const PLATFORMS = {
  // Swaps the two apps. The new one runs from the next start on.
  mac: {
    extension: 'dmg',
    async prepare(updates, file) {
      const next = path.join(updates.dir, 'next.app')
      await rm(next, { recursive: true, force: true })
      await updates.unpack(file, next)
    },
    async install({ app, dir }) {
      const old = path.join(dir, 'old.app')
      await rm(old, { recursive: true, force: true })
      await rename(app, old)
      try {
        await rename(path.join(dir, 'next.app'), app)
      } catch (err) {
        await rename(old, app)
        throw err
      }
      await rm(dir, { recursive: true, force: true })
      return false
    }
  },
  // Windows can't replace files that are in use, so the installer does it once this app is gone. It
  // shows nothing and asks nothing. The next start clears it away.
  windows: {
    extension: 'exe',
    async prepare() {},
    async install({ launch }, file, restart) {
      await launch(file, ['/S', '--updated', ...(restart ? ['--force-run'] : [])])
      return true
    }
  }
}

// Starts a program that outlives this one.
const launch = (file, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })

// Events: 'ready' with a version once it can be installed, and 'error'.
class Updates extends EventEmitter {
  // `url` is the folder with update.json, `key` the public release key, `app` the installed copy,
  // `dir` a folder of its own on the same disk, and `platform` one of the above.
  constructor({ url, key, version, app, dir, platform, fetch, ...tools }) {
    super()
    Object.assign(this, { url, key, version, app, dir, platform, fetch, unpack, launch, ...tools })
    this.ready = null // the version that waits to be installed
    this._work = Promise.resolve()
    this._timer = null
    this._abort = new AbortController()
  }

  start() {
    this.check()
    this._timer = setInterval(() => this.check(), CHECK_EVERY)
  }

  stop() {
    clearInterval(this._timer)
    this._abort.abort()
  }

  // One at a time, and never while installing.
  check() {
    this._work = this._work
      .then(() => this._check())
      .catch((err) => {
        if (!this._abort.signal.aborted) this.emit('error', err)
      })
    return this._work
  }

  async _check() {
    const { signal } = this._abort
    if (signal.aborted) return
    const res = await this.fetch(this.url + 'update.json', { signal, cache: 'no-store' })
    if (res.status === 404) return // nothing was released with an update.json yet
    if (!res.ok) throw new Error(`Looking for an update failed (${res.status})`)
    const text = await res.text()
    const info = infoFor(text.length <= MAX_INFO && JSON.parse(text), this.platform)
    if (info === null) return // this version is not out for this platform
    if (!verify(info, this.key, this.platform)) throw new Error('The update is not signed with the release key')
    if (!isNewer(info.version, this.ready || this.version)) {
      if (!this.ready) await rm(this.dir, { recursive: true, force: true })
      return
    }

    await mkdir(this.dir, { recursive: true })
    const file = this._fileOf(info.version)
    // It may be here already, if the computer shut down before it was installed.
    if (!fs.existsSync(file) || (await hashOf(file)) !== info.sha256) await this._download(info, file)
    signal.throwIfAborted()
    this.ready = null
    await PLATFORMS[this.platform].prepare(this, file)
    this.ready = info.version
    this.emit('ready', info.version)
  }

  _fileOf(version) {
    return path.join(this.dir, version + '.' + PLATFORMS[this.platform].extension)
  }

  async _download({ version, size, sha256 }, file) {
    const { signal } = this._abort
    // By version and not "latest", which can change in between.
    const from = this.url.replace('/latest/download/', `/download/v${version}/`)
    const res = await this.fetch(from + fileName(version, this.platform), { signal })
    if (!res.ok) throw new Error(`Downloading the update failed (${res.status})`)
    const part = file + '.part'
    const hash = crypto.createHash('sha256')
    let got = 0
    const out = fs.createWriteStream(part)
    await new Promise((resolve, reject) => out.once('open', resolve).once('error', reject))
    try {
      for await (const chunk of res.body) {
        got += chunk.length
        if (got > size) break
        hash.update(chunk)
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve))
      }
    } finally {
      await new Promise((resolve) => out.end(resolve))
    }
    if (got !== size || hash.digest('hex') !== sha256) {
      await rm(part)
      throw new Error('The downloaded update is not the one that was signed')
    }
    await rename(part, file)
  }

  // Puts the version that is ready in place of this one. Gives whether the app opens again by itself.
  async install({ restart = false } = {}) {
    this.stop()
    await this._work
    if (!this.ready) return false
    return PLATFORMS[this.platform].install(this, this._fileOf(this.ready), restart)
  }
}

const fileName = (version, platform) => `Dawley-${version}.${PLATFORMS[platform].extension}`

module.exports = { Updates, fileName, infoFor, payload, unpack, verify }
