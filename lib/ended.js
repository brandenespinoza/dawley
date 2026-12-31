// What is left of a community that its owner deleted: a small signed note that says so.
//
// Everybody erases the community, so nobody has the history any more that could tell this to a member
// who was offline. So every device that knows keeps the note, for good, and hands it to whoever
// still looks for the community. The member's own copy says who the owner is, and that is what they check
// the note against, see Community._checkNotes. This is why the note is not an operation in rules.js.
//
// They also put it on the DHT, under a key that only the members can work out. It stays there for up to two
// days after the last of them was online, so it can reach somebody who never meets another member again.
//
// The note is sealed with a key that only people who were let in have. Others can find out that somebody
// answers for that topic, but not what or who.

const Hyperswarm = require('hyperswarm')
const Protomux = require('protomux')
const c = require('compact-encoding')
const b4a = require('b4a')
const sodium = require('sodium-universal')
const crypto = require('hypercore-crypto')
const { readJson, writeJson } = require('./account')
const identity = require('./identity')
const rules = require('./rules')

const PROTOCOL = 'p2p-community/ended'
const NONCE = sodium.crypto_secretbox_NONCEBYTES
const MAC = sodium.crypto_secretbox_MACBYTES
const LINK = 32 + 64 // one link of a chain, see chainOk in rules.js
const HEAD = 32 + 32 + 8 + 64
const MAX_NOTE = NONCE + MAC + HEAD + rules.MAX_CHAIN * LINK
const MAX_RECORD = 1000 // bytes. With more than 8 links in the chain it does not fit on the DHT.
const PUBLISH_EVERY = 6 * 60 * 60 * 1000
const PUBLISH_RETRY = 60 * 1000

const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

function derive(name, data) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, data, b4a.from('p2p-community/' + name + '/1'))
  return out
}

const secretOf = (encryptionKey) => derive('ended', encryptionKey)
// Seals what a forward in a private message says about its original. It is made from the secret above,
// which stays in the note, so that those forwards can still be found after the community is erased.
const forwardKeyOf = (secret) => derive('forward', secret)
const channelOf = (key) => derive('ended-channel', unhex(key))

const payload = (key, { member, install, ts }) => b4a.from(['p2p-community/ended/1', key, member, install, ts].join('\n'))

// Where the note is on the DHT.
const keyPairOf = (secret) => crypto.keyPair(derive('ended-record', secret))

// `key` is the community's discovery key. A note is in hex, and binary inside, so that it is small.
function makeNote(key, secret, account, ts) {
  const { member, install, chain } = account
  const time = b4a.alloc(8)
  time.writeDoubleLE(ts)
  const sig = account.sign(payload(key, { member, install, ts }))
  const links = chain.map((link) => b4a.concat([unhex(link.install), unhex(link.sig)]))
  const plain = b4a.concat([unhex(member), unhex(install), time, unhex(sig), ...links])
  const out = b4a.alloc(NONCE + MAC + plain.byteLength)
  const nonce = out.subarray(0, NONCE)
  sodium.randombytes_buf(nonce)
  sodium.crypto_secretbox_easy(out.subarray(NONCE), plain, nonce, secret)
  return hex(out)
}

// What a note says, or null if it is not by the member that it names. Whether that member may delete the
// community is for the caller to find out.
function readNote(note, key, secret) {
  if (typeof note !== 'string' || note.length > 2 * MAX_NOTE || !/^([0-9a-f]{2})+$/.test(note)) return null
  const buf = unhex(note)
  const size = buf.byteLength - NONCE - MAC
  if (size < HEAD || (size - HEAD) % LINK !== 0) return null
  const plain = b4a.alloc(size)
  if (!sodium.crypto_secretbox_open_easy(plain, buf.subarray(NONCE), buf.subarray(0, NONCE), secret)) return null
  const at = (start, length) => plain.subarray(start, start + length)
  const [member, install] = [hex(at(0, 32)), hex(at(32, 32))]
  const ts = at(64, 8).readDoubleLE()
  if (!crypto.verify(payload(key, { member, install, ts }), at(72, 64), at(32, 32))) return null
  const chain = []
  for (let i = HEAD; i < size; i += LINK) chain.push({ install: hex(at(i, 32)), sig: hex(at(i + 32, 64)) })
  return rules.chainOk(chain, member, install) ? { member, install, installs: chain.map((link) => link.install) } : null
}

// The note that is on the DHT, or null.
async function findNote(dht, secret) {
  const node = await dht.mutableGet(keyPairOf(secret).publicKey)
  return node && hex(node.value)
}

// Opens the channel for one community on a connection. Whoever has a note sends it. If the other side is not
// ready for that yet, because it is only just being let in, it opens the channel later, see onOpened.
function openChannel(conn, key, { note, onnote, onclose = noop }) {
  const send = () => {
    const sealed = note()
    if (sealed && !channel.closed) channel.messages[0].send(sealed)
  }
  const channel = Protomux.from(conn).createChannel({
    protocol: PROTOCOL,
    id: channelOf(key),
    messages: [{ encoding: c.string, onmessage: onnote }],
    onopen: send,
    onclose: () => onclose(opened)
  })
  const opened = { send }
  if (channel === null) return null // it is open already
  channel.open()
  return opened
}

// Calls `open` when the other side opens the channel for a community and it is not open here.
const onOpened = (conn, key, open) => Protomux.from(conn).pair({ protocol: PROTOCOL, id: channelOf(key) }, open)

// The notes that this device keeps, and passes on while the app runs.
class Ended {
  constructor(file, { bootstrap } = {}) {
    this.file = file
    this.bootstrap = bootstrap
    // { key, secret, note, name, own, home, id }. `id` is the community's id on this device until the
    // person has seen that it is gone.
    this.list = []
    this.swarm = null
    this.closed = false
    this._timers = new Set()
    this._saving = Promise.resolve()
  }

  async open() {
    this.list = ((await readJson(this.file)) || { ended: [] }).ended
    for (const ended of this.list) this._serve(ended)
  }

  async close() {
    this.closed = true
    for (const timer of this._timers) clearTimeout(timer)
    if (this.swarm) await this.swarm.destroy()
    await this._saving
  }

  has(locator) {
    return this.list.some(({ key }) => hex(identity.locatorOf(unhex(key))) === locator)
  }

  async add(ended) {
    if (this.list.some(({ key }) => key === ended.key)) return
    this.list.push(ended)
    await this._save()
    this._serve(ended)
  }

  async seen(id) {
    const ended = this.list.find((e) => e.id === id)
    if (!ended) return
    ended.id = null
    await this._save()
  }

  _save() {
    const run = this._saving.then(() => writeJson(this.file, { ended: this.list }))
    this._saving = run.catch(noop)
    return run
  }

  // Members look for each other here, so this only has to wait for them.
  _serve(ended) {
    if (this.swarm === null) {
      this.swarm = new Hyperswarm({ bootstrap: this.bootstrap })
      this.swarm.on('connection', (conn) => this._answer(conn))
    }
    this.swarm.join(unhex(ended.key), { server: true, client: false })
    this._publish(ended)
  }

  async _publish({ secret, note }) {
    let next = PUBLISH_EVERY
    const value = unhex(note)
    if (value.byteLength > MAX_RECORD) return
    try {
      await this.swarm.dht.mutablePut(keyPairOf(unhex(secret)), value, { seq: 1 })
    } catch {
      next = PUBLISH_RETRY // most likely offline
    }
    if (this.closed) return
    const timer = setTimeout(() => {
      this._timers.delete(timer)
      this._publish({ secret, note })
    }, next)
    this._timers.add(timer)
  }

  _answer(conn) {
    conn.on('error', noop)
    // Says nothing about a community until the other side names it.
    for (const { key, note } of this.list) {
      onOpened(conn, key, () => void openChannel(conn, key, { note: () => note, onnote: noop }))
    }
  }
}

function noop() {}

module.exports = { Ended, makeNote, readNote, findNote, openChannel, onOpened, secretOf, forwardKeyOf }
