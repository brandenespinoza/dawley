// The person who uses this device: one identity, name, picture and text about them for all their
// communities.
//
// Each installation of the app has a key pair of its own. A chain of signatures, which starts at
// the person's identity, shows that it belongs to them, so it can join communities for them after
// the recovery phrase is gone from the device. See chainOk in rules.js.

const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const identity = require('./identity')
const rules = require('./rules')
const { randomBytes } = require('./crypto')

const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

module.exports = class Account {
  constructor(file, { now = Date.now } = {}) {
    this.file = file
    this.now = now
    this.data = {}
    this._saving = Promise.resolve()
  }

  async open() {
    this.data = (await readJson(this.file)) || {}
  }

  get member() {
    return this.data.member || null
  }

  get name() {
    return this.data.name || null
  }

  get nameTime() {
    return this.data.nameTime || 0
  }

  // { type, data }, or null for none.
  get picture() {
    return this.data.picture || null
  }

  get pictureTime() {
    return this.data.pictureTime || 0
  }

  // What the person wrote about themselves, or '' for nothing.
  get bio() {
    return this.data.bio || ''
  }

  get bioTime() {
    return this.data.bioTime || 0
  }

  get install() {
    return hex(this.keyPair.publicKey)
  }

  // Of this installation, not of the person.
  get keyPair() {
    return crypto.keyPair(unhex(this.data.install))
  }

  get chain() {
    return this.data.chain || null
  }

  // Whether the recovery phrase is still on this device, waiting for the person to save it.
  get unsaved() {
    return !!this.data.secret
  }

  // Makes a new identity, unless this device has one, and sets the name if there is none yet.
  async start(name) {
    if (this.member === null) {
      const secret = identity.newSecret()
      await this._become(hex(identity.keyPairOf(secret).publicKey), secret)
      await this.save({ secret: hex(secret) })
    }
    if (!this.name) await this.rename(name)
  }

  // Becomes someone who has other devices. One of those has to vouch for this one, see trust.
  async adopt(member) {
    if (this.member !== member) await this._become(member, null)
  }

  // Becomes the person that a recovery phrase belongs to.
  async recover(secret) {
    const member = hex(identity.keyPairOf(secret).publicKey)
    if (this.member !== member || !this.chain) await this._become(member, secret)
  }

  _become(member, secret) {
    const install = randomBytes(32)
    const { publicKey } = crypto.keyPair(install)
    // Whether to make previews is about this device, whoever uses it.
    const { previews } = this.data
    this.data = previews === undefined ? {} : { previews }
    return this.save({
      member,
      install: hex(install),
      chain: secret ? [certify(member, hex(publicKey), identity.keyPairOf(secret).secretKey)] : null
    })
  }

  rename(name, time = Math.max(this.now(), this.nameTime + 1)) {
    return this.save({ name, nameTime: time })
  }

  setPicture(picture, time = Math.max(this.now(), this.pictureTime + 1)) {
    return this.save({ picture, pictureTime: time })
  }

  setBio(bio, time = Math.max(this.now(), this.bioTime + 1)) {
    return this.save({ bio, bioTime: time })
  }

  // Whether this device makes previews of the links that the person writes.
  get previews() {
    return this.data.previews !== false
  }

  sign(payload) {
    return hex(crypto.sign(payload, this.keyPair.secretKey))
  }

  // Vouches for another installation, or returns null if nobody vouched for this one yet.
  vouch(install) {
    if (!this.chain || this.chain.length >= rules.MAX_CHAIN) return null
    return [...this.chain, certify(this.member, install, this.keyPair.secretKey)]
  }

  // A chain that goes through a blocked device no longer counts for others, so a better one replaces it.
  async trust(chain) {
    if (!rules.chainOk(chain, this.member, this.install)) return
    if (this.chain && (!this._isBroken(this.chain) || this._isBroken(chain))) return
    await this.save({ chain })
  }

  // The phrase can be read until the person confirms that they saved it. Then it is erased, so
  // that a stolen device does not give it away.
  phrase() {
    if (!this.unsaved) throw new Error('The recovery phrase is no longer on this device')
    return identity.toPhrase(unhex(this.data.secret))
  }

  // Makes the phrase lead to a community, see identity.js. Only possible while the phrase is here.
  async point(locator) {
    if (!this.unsaved) return
    await this._makeRecord(locator, unhex(this.data.secret), this.record ? identity.blockedOf(this.record) : [])
  }

  // The newest pointer of this person that this device knows. It says which devices are blocked.
  get record() {
    return this.data.record || this.data.pointer || null
  }

  async learn({ seq, value, sig }) {
    if (this.record && this.record.seq >= seq) return
    if (identity.pointerOk({ seq, value, sig }, this.member)) await this.save({ record: { seq, value, sig } })
  }

  isBlocked(install) {
    return !!this.record && identity.blockedIn(this.record, [install]).length > 0
  }

  _isBroken(chain) {
    return chain.some(({ install }) => this.isBlocked(install))
  }

  // Blocks lost devices everywhere, see blocked.js. That takes the recovery phrase, which is not kept.
  // It also vouches for this device directly, because one of those may have done that so far.
  async block(installs, locator, secret) {
    const blocked = [...(this.record ? identity.blockedOf(this.record) : []), ...installs.map(identity.markOf)]
    const { secretKey } = identity.keyPairOf(secret)
    await this.save({ chain: [certify(this.member, this.install, secretKey)] })
    await this._makeRecord(locator, secret, [...new Set(blocked)])
  }

  async _makeRecord(locator, secret, blocked) {
    const made = identity.makePointer(locator, secret, this.record ? this.record.seq + 1 : 1, blocked)
    await this.save({ record: made, pointer: { ...made, locator } })
  }

  confirmPhrase() {
    return this.save({ secret: null })
  }

  async erase() {
    this.data = {}
    await this._saving
    await fs.promises.rm(this.file, { force: true })
  }

  save(changes) {
    Object.assign(this.data, changes)
    const run = this._saving.then(() => writeJson(this.file, this.data))
    this._saving = run.catch(() => {})
    return run
  }

  close() {
    return this._saving
  }
}

function certify(member, install, secretKey) {
  return { install, sig: hex(crypto.sign(rules.installPayload(member, install), secretKey)) }
}

// Null if the file is not there.
async function readJson(file) {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

// Writes beside the file first, so that a crash never leaves half of it.
async function writeJson(file, value) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  await fs.promises.writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 })
  await fs.promises.rename(file + '.tmp', file)
}

module.exports.readJson = readJson
module.exports.writeJson = writeJson
