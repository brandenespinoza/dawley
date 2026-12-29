// Finds out which installations somebody has blocked for good, because a device was lost or stolen.
//
// A community knows whom its members signed out, but a new community does not, and neither does
// somebody who gets a private message. So the list is also in the record on the DHT that the person's
// recovery phrase signs, see makePointer in identity.js. Whoever has the device can't change it.

const b4a = require('b4a')
const identity = require('./identity')

const TIME = 8000 // for looking up a record
const FRESH = 60 * 1000 // ask again after this long
const MAX_KNOWN = 1000

module.exports = class Blocked {
  constructor() {
    this.known = new Map() // person -> { found, time }
  }

  // Resolves with { seq, value, sig }, or null if there is none or it can't be found out now.
  async look(dht, member) {
    const old = this.known.get(member)
    if (old && Date.now() - old.time < FRESH) return old.found
    let timer
    const late = new Promise((resolve) => (timer = setTimeout(resolve, TIME)))
    const node = await Promise.race([dht.mutableGet(b4a.from(member, 'hex')).catch(noop), late])
    clearTimeout(timer)
    if (!node) return null
    const found = { seq: node.seq, value: b4a.toString(node.value), sig: b4a.toString(node.signature, 'hex') }
    if (!identity.pointerOk(found, member)) return null
    if (this.known.size >= MAX_KNOWN) this.known.clear()
    this.known.set(member, { found, time: Date.now() })
    return found
  }

  // Which of these installations of a person are blocked. If the network does not answer, none is.
  async among(dht, member, installs) {
    const record = await this.look(dht, member)
    return record ? identity.blockedIn(record, installs) : []
  }
}

function noop() {}
