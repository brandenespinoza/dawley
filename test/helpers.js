const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const createTestnet = require('hyperdht/testnet')
const Account = require('../lib/account')
const Client = require('../lib/client')
const Community = require('../lib/community')
const box = require('../lib/crypto')
const identity = require('../lib/identity')
const rules = require('../lib/rules')
const checkRules = require('./same-rules')

async function setup(t) {
  const testnet = await createTestnet(4)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-'))
  const open = new Set()
  t.teardown(
    async () => {
      for (const peer of open) await peer.close()
      await testnet.destroy()
      fs.rmSync(root, { recursive: true, force: true })
      await checkRules()
    },
    { order: Infinity }
  )

  async function peer(name, opts = {}) {
    const p = await person(path.join(root, name), {
      bootstrap: testnet.bootstrap,
      maintainDelay: 300,
      ...opts
    })
    p.errors = []
    p.on('error', (err) => p.errors.push(err))
    p.stop = async () => {
      open.delete(p)
      await p.close()
    }
    await p.open()
    open.add(p)
    return p
  }

  // A whole device, which can be in several communities. `App` can be the Client of another version.
  async function client(name, { App = Client, ...opts } = {}) {
    const p = new App(path.join(root, name), {
      bootstrap: testnet.bootstrap,
      maintainDelay: 300,
      linger: 300,
      syncDelay: 50,
      ...opts
    })
    p.errors = []
    p.on('error', (err) => p.errors.push(err))
    p.stop = async () => {
      open.delete(p)
      await p.close()
    }
    await p.open()
    open.add(p)
    return p
  }

  async function community(...names) {
    const owner = await peer('owner')
    await owner.create({ community: 'Test', name: 'Owner' })
    const peers = [owner]
    for (const name of names) peers.push(await member(owner, name))
    return peers
  }

  async function member(host, name, opts) {
    const p = await peer(name, opts)
    await p.join({ invite: await host.createInvite({ label: 'Test' }), name })
    await until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, name + ' joins')
    return p
  }

  const ready = (p, what) =>
    until(async () => {
      const state = await p.state()
      return state.status === 'ready' && !state.locked
    }, what)

  // Another device for `host`, which is one of the person's devices.
  async function device(host, folder, opts) {
    const p = await peer(folder, opts)
    await p.link({ code: await host.createLinkCode() })
    await ready(p, folder + ' links')
    return p
  }

  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  // Makes the DHT lose every record that it keeps, as it does in time.
  const forget = () => {
    for (const { _persistent: kept } of testnet.nodes) if (kept) kept.mutables.clear()
  }

  return { root, bootstrap, forget, client, peer, community, member, device, ready }
}

// Where each person's phrase leads. Client looks that up on the DHT.
const homes = new Map()

// One community and its account, without the client that normally connects the two.
async function person(dir, opts) {
  const account = new Account(path.join(dir, 'account.json'), opts)
  await account.open()
  const p = new Community(dir, { ...opts, account })
  const { create, join, link, recover } = p
  p.create = async ({ community, name }) => {
    await account.start(name)
    await create.call(p, { community })
  }
  p.join = async ({ invite, name }) => {
    await account.start(name)
    await join.call(p, { invite })
  }
  p.link = async ({ code }) => {
    await account.adopt(Community.parseLink(code).member)
    await link.call(p, { code })
  }
  p.recover = async ({ phrase, others }) => {
    const secret = identity.fromPhrase(phrase)
    await account.recover(secret)
    const locator = Buffer.from(homes.get(account.member), 'hex')
    await recover.call(p, { locator, secret, others })
  }
  p.recoveryPhrase = () => {
    homes.set(account.member, p.locator)
    return { phrase: account.phrase() }
  }
  p.confirmPhrase = () => account.confirmPhrase()
  return p
}

async function until(check, what = 'condition', ms = 30000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try {
      last = null
      const value = await check()
      if (value) return value
    } catch (err) {
      last = err
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('Timed out waiting for: ' + what + (last ? ' (' + last.message + ')' : ''))
}

const pollsIn = async (peer, room) => (await peer.messages({ room })).messages.filter((m) => m.poll)
// In the app's window, as an admin.
async function addRoom(page, name, kind = 'room') {
  await page.getByRole('button', { name: 'Add a room or channel' }).click()
  const box = page.locator('.adding')
  if (kind === 'channel') await box.getByRole('button', { name: 'Channel' }).click()
  await box.getByLabel('Name', { exact: true }).fill(name)
  await box.getByRole('button', { name: 'Save' }).click()
  await box.waitFor({ state: 'detached' }) // typing goes nowhere before that
}
const texts = async (peer, room) =>
  (await peer.messages({ room })).messages.map((m) => m.text)

// Appends an operation without going through the app's own checks, as a modified app could.
const forge = (peer, op) => peer.base.append(rules.encode(op))

// Waits until every peer has applied the same history.
const synced = (...peers) =>
  until(async () => {
    for (const p of peers) await p.base.update()
    const dumps = await Promise.all(peers.map(dump))
    return dumps.every((d) => d === dumps[0])
  }, 'peers agree')

async function dump(peer) {
  const out = []
  for await (const { key, value } of peer.base.view.createReadStream()) out.push([key, value])
  return JSON.stringify(out)
}

// Makes an invite code in a real app window, with the member list open, and copies it.
async function inviteFrom(app, page, label) {
  await page.getByRole('button', { name: 'Invite people' }).click()
  await page.getByRole('button', { name: 'New invite code' }).click()
  await page.locator('dialog').getByLabel('Label').fill(label)
  await page.locator('dialog').getByRole('button', { name: 'Create code' }).click()
  return copyInvite(app, page, label)
}

async function copyInvite(app, page, label) {
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await page.getByRole('button', { name: 'Copy ' + label }).click()
  return until(() => app.evaluate(({ clipboard }) => clipboard.readText()), 'the code is copied')
}

// Records two seconds of a moving drawing, wider than it is high.
const record = (page, type = 'video/webm;codecs=vp8') =>
  page.evaluate(async (type) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
    const pen = canvas.getContext('2d')
    let at = 0
    const timer = setInterval(() => {
      pen.fillStyle = '#345995'
      pen.fillRect(0, 0, 640, 360)
      pen.fillStyle = '#f4d6c0'
      pen.beginPath()
      pen.arc(80 + (at += 8), 180, 60, 0, 7)
      pen.fill()
    }, 33)
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type })
    const parts = []
    recorder.ondataavailable = (e) => parts.push(e.data)
    const stopped = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start()
    await new Promise((resolve) => setTimeout(resolve, 2000))
    recorder.stop()
    await stopped
    clearInterval(timer)
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer())
    let text = ''
    for (const b of bytes) text += String.fromCharCode(b)
    return btoa(text)
  }, type)

// An MP3 of silence, with its title, artist and a cover if there is one, as the bytes of a PNG.
function silence({ seconds, title, artist, cover }) {
  const frame = (name, ...parts) => {
    const data = Buffer.concat(parts)
    const head = Buffer.alloc(10)
    head.write(name)
    head.writeUInt32BE(data.length, 4)
    return Buffer.concat([head, data])
  }
  const text = (value) => [Buffer.from([1, 0xff, 0xfe]), Buffer.from(value, 'utf16le')]
  const tags = Buffer.concat([
    frame('TIT2', ...text(title)),
    frame('TPE1', ...text(artist)),
    ...(cover ? [frame('APIC', Buffer.from('\0image/png\0\x03\0', 'latin1'), cover)] : [])
  ])
  const size = [21, 14, 7, 0].map((bits) => (tags.length >> bits) & 0x7f)
  const sound = Buffer.alloc(417) // 1152 samples at 44,100 Hz, 128 kbit/s
  sound.writeUInt32BE(0xfffb9000)
  return Buffer.concat([Buffer.from('ID3\x03\0\0', 'latin1'), Buffer.from(size), tags, ...Array(Math.round((seconds * 44100) / 1152)).fill(sound)])
}

// Copies files as the file manager of this computer does.
async function copyFiles(app, files) {
  if (process.platform === 'darwin') {
    // As a list of names, because of several addresses written at once, some can be missing when
    // osascript ends.
    const script = `function run(files) {
      ObjC.import('AppKit')
      const board = $.NSPasteboard.generalPasteboard
      if (files.length) {
        board.declareTypesOwner($(['NSFilenamesPboardType']), $())
        board.setPropertyListForType($(files), 'NSFilenamesPboardType')
      }
      return board.pasteboardItems.count
    }`
    const run = (...files) => Number(execFileSync('osascript', ['-l', 'JavaScript', '-e', script, ...files]))
    // Now and then only some of it is still there afterwards, and waiting does not bring back the rest.
    return until(() => {
      run(...files)
      return run() === files.length
    }, 'the files are copied')
  }
  if (process.platform === 'win32') {
    const list = files.map((file) => `'${file.replaceAll("'", "''")}'`).join(',')
    return execFileSync('powershell', ['-NoProfile', '-Command', `Set-Clipboard -LiteralPath ${list}`])
  }
  const urls = files.map((file) => pathToFileURL(file).href).join('\r\n')
  await app.evaluate(({ clipboard, ClipboardItem }, urls) => clipboard.write([new ClipboardItem({ 'text/uri-list': urls })]), urls)
}

// Until `p` knows that `other` is in a community with them. A first message that comes before that is not
// taken, and not sent again over the same connection.
const met = (p, other) => until(() => p.chats._shared(other.account.member).length > 0, 'they have met')

// Up to version 0.4.1, members could comment on the posts in a channel. The rules still accept that, and
// the app has nothing for it any more. So these write and read like such a version.
async function oldChannel(p, name = 'News') {
  const id = box.randomId()
  await p._appendSealed({ t: 'room', id, kind: 'channel', comments: true, keep: null, ts: p.now() }, { name, about: '' })
  await until(async () => (await p._get(rules.keys.room(id))) !== null, 'the channel')
  return id
}
async function comment(p, { room, parent, text, files = [], mentions = [] }) {
  const id = box.randomId()
  const uploaded = []
  for (const file of files) uploaded.push(await p._upload(file))
  const op = { t: 'message', id, room, parent, ts: p.now() }
  if (files.length) op.files = uploaded.map(({ start, count }) => ({ start, count }))
  await p._appendSealed(op, { text, mentions, files: uploaded })
  await p._expect(rules.keys.id(id), (v) => v !== null, 'You cannot comment here')
  return id
}
async function comments(p, post) {
  const out = []
  for (const m of await p._list('msg/' + post + '/')) out.push(m.removed ? 'removed' : (await p._open(m)).text)
  return out
}

module.exports = { addRoom, pollsIn, oldChannel, comment, comments, copyFiles, silence, inviteFrom, record, copyInvite, setup, person, until, texts, forge, synced, met }
