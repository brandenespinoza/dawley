// Holds sealed letters for the members of communities where this person is the owner or an admin,
// until they collect them. It can't open them.
//
// A member of such a community can leave a letter for any other member. Someone who is not a member
// needs a permit from the recipient, see letters.js.
//
// Every member's device also holds what another member's device has read, for that person's other
// devices. That is one small letter from each device to each other one, and never a private message.

const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { readJson, writeJson } = require('./account')
const { isKey, isId, isObject, permitOk, MAX_LETTER } = require('./letters')
const rules = require('./rules')

const DAY = 24 * 60 * 60 * 1000
const LIMITS = {
  time: 30 * DAY,
  total: 200 * 1024 * 1024, // for everyone together, in characters, which is what it takes on disk
  recipient: 10 * 1024 * 1024, // for one person
  sender: 2 * 1024 * 1024, // from one person for another
  stranger: 256 * 1024, // the same, if the recipient gave them no permit
  asked: 10, // how many people someone can write to in a day without their permit
  seen: 128 * 1024, // one letter about what a device has read
  allSeen: 20 * 1024 * 1024 // all of those together
}

module.exports = class Keeper {
  constructor(dir, { now = Date.now, limits = {} } = {}) {
    this.dir = dir
    this.now = now
    this.limits = { ...LIMITS, ...limits }
    this.letters = new Map() // id -> { id, to, recipient, sender, size, ts, seen }
    this.communities = []
    this.everywhere = []
    this.complete = false
    this._asked = new Map() // sender -> recipient -> when
    this._queue = Promise.resolve()
  }

  get on() {
    return this.communities.length > 0
  }

  async open() {
    let names = []
    try {
      names = await fs.promises.readdir(this.dir)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    for (const name of names) {
      const letter = await readJson(path.join(this.dir, name)).catch(() => null)
      if (letter && name === letter.id + '.json') {
        const { box, ...rest } = letter
        this.letters.set(letter.id, { ...rest, size: box.length })
      } else await fs.promises.rm(path.join(this.dir, name), { force: true })
    }
  }

  close() {
    return this._queue
  }

  // Sets the communities whose members this device holds letters for, see setWorld in chats.js. Letters for
  // people who are no longer in any of them go, unless the list is not `complete` yet. `everywhere` is all
  // communities that this person is in, for what people's devices have read.
  serve(communities, { complete = true, everywhere = communities } = {}) {
    this.communities = communities
    this.everywhere = everywhere
    this.complete = complete
    return this._change(() => this._tidy())
  }

  async _tidy() {
    const activeIn = (communities) => new Set(communities.flatMap((c) => c.devices.filter((d) => d.active).map((d) => d.install)))
    const devices = activeIn(this.communities)
    const all = activeIn(this.everywhere)
    for (const letter of [...this.letters.values()]) {
      const isStranger = this.complete && !(letter.seen ? all : devices).has(letter.to)
      if (isStranger || letter.ts < this.now() - this.limits.time) await this._erase(letter.id)
    }
  }

  _change(run) {
    const result = this._queue.then(run)
    this._queue = result.catch(noop)
    return result
  }

  _memberOf(install, person, communities = this.communities) {
    for (const { devices } of communities) {
      const device = devices.find((d) => d.install === install && d.active)
      if (device && (!person || device.member === person)) return device.member
    }
    return null
  }

  // Takes a letter from another installation. Resolves with why not, or null if it is kept.
  put(request, from) {
    return this._change(async () => {
      if (!isObject(request) || !isKey(request.to)) return 'broken'
      const { to, box, proof } = request
      if (typeof box !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(box) || box.length > MAX_LETTER) return 'broken'
      const recipient = this._memberOf(to)
      if (recipient === null) return 'unknown'
      let sender = this._memberOf(from)
      let permit = false
      if (isObject(proof) && isKey(proof.member) && (sender === proof.member || rules.chainOk(proof.chain, proof.member, from))) {
        const permits = Array.isArray(proof.permits) ? proof.permits.slice(0, 8) : []
        permit = permits.some(
          (p) => isObject(p) && isKey(p.install) && this._memberOf(p.install, recipient) && permitOk(p.sig, recipient, proof.member, p.install)
        )
        if (permit) sender = proof.member
      }
      if (sender === null) return 'refused'

      const id = idOf(to, box)
      if (this.letters.has(id)) return null
      await this._tidy()
      const known = permit || sender === recipient
      if (!known && !this._mayAsk(sender, recipient)) return 'full'
      let total = box.length
      let forRecipient = box.length
      let fromSender = box.length
      for (const letter of this.letters.values()) {
        if (letter.seen) continue
        total += letter.size
        if (letter.recipient !== recipient) continue
        forRecipient += letter.size
        if (letter.sender === sender) fromSender += letter.size
      }
      if (total > this.limits.total || forRecipient > this.limits.recipient) return 'full'
      if (fromSender > (known ? this.limits.sender : this.limits.stranger)) return 'full'

      const letter = { id, to, recipient, sender, ts: this.now() }
      await writeJson(this._pathOf(id), { ...letter, box })
      this.letters.set(id, { ...letter, size: box.length })
      return null
    })
  }

  // Takes what one device has read, for another device of the same person. It takes the place of what
  // that device left here before.
  putSeen(request, from) {
    return this._change(async () => {
      if (!isObject(request) || !isKey(request.to) || request.to === from) return 'broken'
      const { to, box } = request
      if (typeof box !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(box) || box.length > this.limits.seen) return 'broken'
      const recipient = this._memberOf(to, null, this.everywhere)
      if (recipient === null) return 'unknown'
      if (this._memberOf(from, recipient, this.everywhere) === null) return 'refused'
      const id = idOf(to, box)
      if (this.letters.has(id)) return null
      await this._tidy()
      const old = [...this.letters.values()].filter((l) => l.seen && l.to === to && l.from === from)
      let total = box.length
      for (const letter of this.letters.values()) if (letter.seen && !old.includes(letter)) total += letter.size
      if (total > this.limits.allSeen) return 'full'
      const letter = { id, to, from, recipient, sender: recipient, seen: true, ts: this.now() }
      await writeJson(this._pathOf(id), { ...letter, box })
      this.letters.set(id, { ...letter, size: box.length })
      for (const { id } of old) await this._erase(id)
      return null
    })
  }

  // Installations to bring what is here about what their person has read. Nobody else can tell them
  // that it is here.
  seenFor() {
    return [...new Set([...this.letters.values()].filter((l) => l.seen).map((l) => l.to))]
  }

  _mayAsk(sender, recipient) {
    const since = this.now() - DAY
    const asked = this._asked.get(sender) || new Map()
    for (const [person, ts] of asked) if (ts < since) asked.delete(person)
    if (!asked.has(recipient) && asked.size >= this.limits.asked) return false
    asked.set(recipient, this.now())
    this._asked.set(sender, asked)
    return true
  }

  // The ids of what is here for an installation, oldest first.
  waitingFor(install) {
    return [...this.letters.values()]
      .filter((letter) => letter.to === install)
      .sort((a, b) => a.ts - b.ts)
      .map((letter) => letter.id)
  }

  async read(id) {
    const letter = await readJson(this._pathOf(id)).catch(() => null)
    return letter && letter.box
  }

  // The recipient has it.
  collected(id, install) {
    return this._change(async () => {
      const letter = isId(id) && this.letters.get(id)
      if (letter && letter.to === install) await this._erase(id)
    })
  }

  async _erase(id) {
    this.letters.delete(id)
    await fs.promises.rm(this._pathOf(id), { force: true })
  }

  _pathOf(id) {
    return path.join(this.dir, id + '.json')
  }
}

const idOf = (to, box) => b4a.toString(crypto.hash(b4a.from(to + box)), 'hex').slice(0, 32)

function noop() {}
