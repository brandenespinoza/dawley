// Finds a new version of the app, downloads it, checks it, and puts it in place of this one.
//
// `update.json` says what the newest version is, and is signed with the release key. The app holds
// the public half of that key. So whoever hosts the files can hold an update back, but cannot make
// anyone run something else. Nothing here relies on Apple's signature, because the app has none.
const { execFile } = require('child_process')
const crypto = require('crypto')
const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const { promisify } = require('util')

const run = promisify(execFile)
const { mkdir, rename, rm } = fs.promises

const CHECK_EVERY = 60 * 60 * 1000
const MAX_INFO = 10000

// What the release key signs.
const payload = ({ version, size, sha256 }) =>
  Buffer.from(['p2p-community/update/1', version, size, sha256].join('\n'))

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  const i = x.findIndex((n, j) => n !== y[j])
  return i !== -1 && x[i] > y[i]
}

function verify(info, key) {
  const { version, size, sha256, signature } = info || {}
  if (typeof version !== 'string' || !VERSION.test(version) || !Number.isSafeInteger(size)) return false
  if (typeof sha256 !== 'string' || typeof signature !== 'string') return false
  const publicKey = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
  return crypto.verify(null, payload(info), publicKey, Buffer.from(signature, 'base64'))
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

// Events: 'ready' with a version once it can be installed, and 'error'.
class Updates extends EventEmitter {
  // `url` is the folder with update.json, `key` the public release key, `app` the installed copy,
  // and `dir` a folder of its own on the same disk.
  constructor({ url, key, version, app, dir, fetch, unpack: open = unpack }) {
    super()
    Object.assign(this, { url, key, version, app, dir, fetch, unpack: open })
    this.ready = null // the version that waits in `next`
    this.next = path.join(dir, 'next.app')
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
    const info = text.length <= MAX_INFO && JSON.parse(text)
    if (!verify(info, this.key)) throw new Error('The update is not signed with the release key')
    if (!isNewer(info.version, this.ready || this.version)) {
      if (!this.ready) await rm(this.dir, { recursive: true, force: true })
      return
    }

    await mkdir(this.dir, { recursive: true })
    const file = path.join(this.dir, info.version + '.dmg')
    // It may be here already, if the computer shut down before it was installed.
    if (!fs.existsSync(file) || (await hashOf(file)) !== info.sha256) await this._download(info, file)
    signal.throwIfAborted()
    this.ready = null
    await rm(this.next, { recursive: true, force: true })
    await this.unpack(file, this.next)
    this.ready = info.version
    this.emit('ready', info.version)
  }

  async _download({ version, size, sha256 }, file) {
    const { signal } = this._abort
    // By version and not "latest", which can change in between.
    const from = this.url.replace('/latest/download/', `/download/v${version}/`)
    const res = await this.fetch(`${from}Dawley-${version}.dmg`, { signal })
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

  // Swaps the two apps. The new one runs from the next start on.
  async install() {
    this.stop()
    await this._work
    if (!this.ready) return
    const old = path.join(this.dir, 'old.app')
    await rm(old, { recursive: true, force: true })
    await rename(this.app, old)
    try {
      await rename(this.next, this.app)
    } catch (err) {
      await rename(old, this.app)
      throw err
    }
    await rm(this.dir, { recursive: true, force: true })
  }
}

module.exports = { Updates, payload, unpack, verify }
