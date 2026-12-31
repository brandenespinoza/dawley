// Carries sealed letters between installations, see chats.js for what is in them.
//
// Installations connect to each other directly, by their address. If the one that a letter is for
// can't be reached, the letter goes to computers of owners and admins of the recipient's communities,
// which hold it (keeper.js) until the recipient connects to them. Everyone stays connected to those
// computers in their own communities, and to their own other devices.
//
// What a person has read goes to their other devices in the same way, but any member's computer holds it
// (see putSeen in keeper.js). It also tries to bring it to them, because they are not connected to it.

const DHT = require('hyperdht')
const Protomux = require('protomux')
const c = require('compact-encoding')
const b4a = require('b4a')
const { isObject } = require('./letters')
const { CHUNK } = require('./pictures')

const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

const TIMES = {
  retry: [2, 5, 15, 30, 60, 120, 300, 900, 1800].map((s) => s * 1000), // between tries to connect
  deposit: 4000, // leave a letter with a keeper if its recipient can't be reached for this long
  answer: 60 * 1000, // how long the other side can take to answer
  refused: 10 * 60 * 1000, // ask a keeper that refused a letter again after this long
  steady: 10 * 1000, // a connection that lasted this long worked
  idle: 5 * 60 * 1000, // close a connection that nobody needed for this long
  check: 10 * 60 * 1000 // look again if anything has to be sent
}
const WINDOW = 8 // chunks of a file to ask for ahead
const ASK_HOLDERS = 12 // how many to ask on starting for what this person has read elsewhere
const BRING_TO = 50 // how many devices to try to bring that to
const ASK_KEEPERS = 3 // how many to connect to at once to leave a letter
// A piece of a file as the answer to a question. Empty if the other side doesn't have it.
const piece = {
  preencode(state, { id, data }) {
    c.uint.preencode(state, id)
    c.raw.preencode(state, data)
  },
  encode(state, { id, data }) {
    c.uint.encode(state, id)
    c.raw.encode(state, data)
  },
  decode(state) {
    return { id: c.uint.decode(state), data: b4a.from(c.raw.decode(state)) }
  }
}
const MAX_GREETINGS = 50
const MAX_STRANGERS = 200 // connections from people that this device doesn't know

const trace = (post, ...what) => {
  try {
    require('fs').appendFileSync(require('path').join(post.chats.dir, '../trace.txt'), Date.now() + ' ' + JSON.stringify(what) + '\n')
  } catch {}
}
const short = (s) => String(s).slice(0, 4)

module.exports = class Post {
  constructor({ account, chats, keeper, bootstrap, times = {} }) {
    this.account = account
    this.chats = chats
    this.keeper = keeper
    this.bootstrap = bootstrap
    this.times = { ...TIMES, ...times }
    this.install = null // whose address this device is reachable at now
    this.closed = false
    this._changing = Promise.resolve()
    this._reset()
  }

  _reset() {
    this.links = new Map() // installation -> its open connections, the newest last
    this.routes = new Map() // installation -> { dialing, fails, next, since, busy, refused, lacks }
    this._greet = new Set()
    this._conns = new Set()
    this._timer = null
    this._timerAt = Infinity
  }

  // Goes online as whoever uses this device now, or offline if that is nobody.
  refresh() {
    const run = this._changing.then(async () => {
      const { account, chats } = this
      const ok = !this.closed && account.member && account.chain && chats.me === account.member && !chats.signedOut
      const install = ok ? account.install : null
      if (install !== this.install) {
        await this._stop()
        if (install !== null) await this._start(install)
      }
      this.wake()
    })
    this._changing = run.catch(noop)
    return run
  }

  async close() {
    this.closed = true
    await this._changing
    await this._stop()
  }

  async _start(install) {
    this._reset()
    this.dht = new DHT({ bootstrap: this.bootstrap })
    this.server = this.dht.createServer({ firewall: (key) => !this._lets(hex(key)) }, (conn) => this._connected(conn, false))
    this.install = install
    // The first connections to others don't have to wait for this one, and neither does the app. It
    // fails while there is no internet, and is then tried again.
    this._listen(this.server, this.account.keyPair, 0)
    // Whoever has something for this person may have stopped trying, so let them know.
    for (const contact of this.chats.contacts().slice(0, MAX_GREETINGS)) this._greet.add(contact)
    // Members who hold what this person read on another device are in the first places.
    if (this.chats.companions().some((c) => this.chats.isOwn(c))) {
      for (const holder of this.chats.holdersFor(install).slice(0, ASK_HOLDERS)) this._greet.add(holder)
    }
  }

  _listen(server, keyPair, tries) {
    server.listen(keyPair).catch(() => {
      if (this.server !== server) return
      const wait = this.times.retry[Math.min(tries, 6)]
      this._listenTimer = setTimeout(() => this._listen(server, keyPair, tries + 1), wait)
    })
  }

  async _stop() {
    if (this.install === null) return
    const { dht } = this
    this.install = null
    this.server = null
    clearTimeout(this._timer)
    clearTimeout(this._listenTimer)
    for (const conn of [...this._conns]) conn.destroy()
    await dht.destroy()
    this._reset()
  }

  // Decided before the other side learns this device's address. A device that holds letters
  // for others has to hear out anyone, because they may have a permit.
  _lets(install) {
    if (this.install === null) return false
    if (this.chats.knows(install)) return true
    if (!this.keeper.on) return false
    let strangers = 0
    for (const other of this.links.keys()) if (!this.chats.knows(other)) strangers++
    return strangers < MAX_STRANGERS
  }

  isConnected(install) {
    return this.links.has(install)
  }

  // ---- What to do next ----

  // Looks for something to do soon, or after a while.
  wake(ms = 0) {
    if (this.closed || this.install === null) return
    const at = Date.now() + ms
    if (this._timerAt <= at) return
    clearTimeout(this._timer)
    this._timerAt = at
    this._timer = setTimeout(() => {
      this._timerAt = Infinity
      this._work()
    }, ms)
  }

  // Something new is waiting, so what failed a while ago is worth another try.
  hurry() {
    const sources = this.chats.missingFiles().flatMap(({ from }) => from)
    for (const install of new Set([...this.chats.targets(), ...sources])) {
      const route = this._route(install)
      if (route.fails > 1) Object.assign(route, { fails: 1, next: Math.min(route.next, Date.now() + this.times.retry[0]) })
    }
    this.wake()
  }

  // What these did not take before is worth another try, because their person takes messages again.
  again(installs) {
    for (const install of installs) for (const link of this.links.get(install) || []) link.flight.clear()
    this.hurry()
  }

  _route(install) {
    if (!this.routes.has(install)) {
      this.routes.set(install, { dialing: false, fails: 0, next: 0, since: 0, busy: new Set(), refused: new Map(), lacks: new Map() })
    }
    return this.routes.get(install)
  }

  _work() {
    const now = Date.now()
    const companions = new Set(this.chats.companions())
    const targets = this.chats.targets().filter((install) => install !== this.install)
    const wanted = new Set([...companions, ...targets, ...this._greet])
    for (const install of targets) {
      const link = this._linkTo(install)
      const route = this._route(install)
      if (link) {
        route.since = 0
        this._deliver(link)
        continue
      }
      if (!route.since) route.since = now
      const wait = route.since + this.times.deposit - now
      if (wait > 0) this.wake(wait)
      else for (const seen of [false, true]) for (const keeper of this._deposit(install, route, now, seen)) wanted.add(keeper)
    }
    for (const install of this.keeper.seenFor().slice(0, BRING_TO)) wanted.add(install)
    for (const install of this._fetch(now)) wanted.add(install)
    for (const install of wanted) {
      if (this.links.has(install)) continue
      const route = this._route(install)
      if (route.dialing) continue
      if (route.next > now) this.wake(route.next - now)
      else this._dial(install, route)
    }
    for (const [install, links] of this.links) {
      for (const link of links) {
        if (!link.dialed || link.fetching || companions.has(install)) continue
        const left = link.used + this.times.idle - now
        if (left > 0) this.wake(left)
        else link.conn.end()
      }
    }
    if (targets.length) this.wake(this.times.check)
  }

  // ---- Connections ----

  _dial(install, route) {
    route.dialing = true
    trace(this, 'dial', short(install), route.fails)
    const conn = this.dht.connect(unhex(install), { keyPair: this.account.keyPair })
    let opened = Infinity
    conn.once('open', () => {
      opened = Date.now()
      trace(this, 'open', short(install))
      this._greet.delete(install)
      route.dialing = false
    })
    conn.once('close', () => {
      const { retry } = this.times
      route.dialing = false
      if (Date.now() - opened > this.times.steady) route.fails = 0
      route.next = Date.now() + retry[Math.min(route.fails, retry.length - 1)]
      route.fails++
      // Greeting is not worth more than one try.
      this._greet.delete(install)
      this.wake()
    })
    this._connected(conn, true)
  }

  _connected(conn, dialed) {
    if (this.install === null) return conn.destroy()
    this._conns.add(conn)
    conn.on('error', (err) => trace(this, 'error', dialed, short(hex(conn.remotePublicKey || b4a.alloc(2))), err.message))
    conn.setKeepAlive(5000)
    const link = { conn, dialed, install: null, used: Date.now(), flight: new Set(), asked: new Map(), pushed: new Set(), pushing: false, fetching: false }
    conn.on('close', () => {
      trace(this, 'close', dialed, short(link.install))
      this._conns.delete(conn)
      for (const { done, timer } of link.asked.values()) {
        clearTimeout(timer)
        done(null)
      }
      link.asked.clear()
      const rest = (this.links.get(link.install) || []).filter((other) => other !== link)
      if (rest.length) this.links.set(link.install, rest)
      else this.links.delete(link.install)
      this.wake()
    })
    const channel = Protomux.from(conn).createChannel({
      protocol: 'p2p-community/post/1',
      messages: [
        { encoding: c.json, onmessage: (message) => this._onquestion(link, message) },
        { encoding: c.json, onmessage: (message) => this._onanswer(link, message) },
        { encoding: piece, onmessage: (message) => this._onanswer(link, message) }
      ],
      onopen: () => {
        link.install = hex(conn.remotePublicKey)
        trace(this, 'linked', dialed, short(link.install))
        this.links.set(link.install, [...(this.links.get(link.install) || []), link])
        this._push(link)
        this.wake()
      },
      onclose: () => conn.destroy()
    })
    if (!channel) return conn.destroy()
    link.channel = channel
    channel.open()
  }

  _linkTo(install) {
    const links = this.links.get(install)
    return links ? links[links.length - 1] : null
  }

  // Resolves with the other side's answer, or null if there was none.
  _ask(link, question) {
    if (link.channel.closed) return Promise.resolve(null)
    link.used = Date.now()
    return new Promise((done) => {
      const id = ++asked
      // A connection that takes this long is of no use.
      const timer = setTimeout(() => link.conn.destroy(), this.times.answer)
      link.asked.set(id, { done, timer })
      link.channel.messages[0].send({ id, ...question })
    })
  }

  _onanswer(link, answer) {
    if (!isObject(answer) || !link.asked.has(answer.id)) return
    const { done, timer } = link.asked.get(answer.id)
    clearTimeout(timer)
    link.asked.delete(answer.id)
    done(answer)
  }

  // A question brings a letter for this device, or one to keep for somebody else.
  async _onquestion(link, question) {
    if (!isObject(question) || this.install === null) return
    link.used = Date.now()
    const { id, box } = question
    if (question.t === 'file') return this._sendChunk(link, question)
    const answer = { id }
    try {
      if (question.t === 'letter') {
        trace(this, 'letter', short(link.install), !!question.kept)
        answer.ok = await this.chats.receive(box, question.kept ? null : link.install)
        trace(this, 'took', short(link.install), answer.ok && answer.ok.length, [...this.chats.chats.values()].map((c) => [...c.aparts.values()].map((e) => e.body.on)))
      } else if (question.t === 'keep') {
        // Older versions don't look at `seen`. They keep it like any other letter, or refuse it.
        if (question.seen === true) answer.error = await this.keeper.putSeen(question, link.install)
        else answer.error = this.keeper.on ? await this.keeper.put(question, link.install) : 'refused'
      } else return
    } catch {
      if (question.t === 'letter') answer.ok = null
      else answer.error = 'failed'
    }
    if (link.channel.closed) return
    link.channel.messages[1].send(answer)
    if (question.t === 'keep' && answer.error === null) {
      for (const recipient of this.links.get(question.to) || []) this._push(recipient)
      this.wake()
    }
  }

  // ---- Files ----

  // Fetches what is missing from connected devices, one file at a time from each. Returns the devices
  // to connect to for the rest.
  _fetch(now) {
    const wanted = new Set()
    const busy = new Set()
    for (const links of this.links.values()) for (const { fetching } of links) if (fetching) busy.add(fetching)
    for (const missing of this.chats.missingFiles()) {
      const { id } = missing.file
      if (busy.has(id)) continue
      const from = missing.from.filter((install) => {
        const again = this._route(install).lacks.get(id) || 0
        if (again > now) this.wake(again - now)
        return again <= now
      })
      const links = from.map((install) => this._linkTo(install)).filter(Boolean)
      const link = links.find((l) => !l.fetching)
      if (link) {
        busy.add(id)
        link.fetching = id
        this._fetchFrom(link, missing)
          .catch(() => false)
          .then((ok) => {
            link.fetching = false
            if (!ok) this._route(link.install).lacks.set(id, Date.now() + this.times.refused)
            this.wake()
          })
      } else if (!links.length) for (const install of from) wanted.add(install)
    }
    return wanted
  }

  // Resolves with whether the whole file came. What came of it stays, for the next try.
  async _fetchFrom(link, missing) {
    const { id, size } = missing.file
    const { parcels } = this.chats
    if (!(await this.chats.hasRoom(missing))) return false
    const count = Math.max(1, Math.ceil(size / CHUNK))
    const ask = (chunk) => this._ask(link, { t: 'file', file: id, chunk })
    let next = parcels.next(id)
    const ahead = []
    for (let i = next; i < count; i++) {
      while (next < count && ahead.length < WINDOW) ahead.push(ask(next++))
      const answer = await ahead.shift()
      if (!answer || !answer.data || !(await this.chats.takeChunk(missing, i, answer.data))) return parcels.has(id)
    }
    return parcels.has(id)
  }

  async _sendChunk(link, { id, file, chunk }) {
    if (!Number.isSafeInteger(id) || id < 0) return
    const data = await this.chats.chunkFor(link.install, file, chunk).catch(() => null)
    if (!link.channel.closed) link.channel.messages[2].send({ id, data: data || b4a.alloc(0) })
  }

  // ---- Letters ----

  // Gives a connected installation everything that waits for it. What it does not take is not sent
  // again over this connection.
  _deliver(link) {
    for (const { box, refs } of this.chats.letters(link.install, { flight: link.flight })) {
      for (const ref of refs) link.flight.add(ref)
      const kinds = refs.map((ref) => { for (const chat of this.chats.chats.values()) if (chat.events.has(ref)) return chat.events.get(ref).t; return ref.slice(0, 4) })
      trace(this, 'send', short(link.install), link.dialed, kinds)
      this._ask(link, { t: 'letter', box }).then((answer) => {
        trace(this, 'answer', short(link.install), kinds, answer && answer.ok && answer.ok.length)
        if (!answer || !Array.isArray(answer.ok)) return
        const ok = new Set(answer.ok)
        const taken = refs.filter((ref) => ok.has(ref) || ref.startsWith('got/'))
        for (const ref of taken) if (ref.startsWith('got/')) link.flight.delete(ref)
        return this.chats.handedOver(link.install, taken)
      }).catch(noop)
    }
  }

  // Leaves what waits for an installation with the first keeper that takes it. Returns the keepers
  // to connect to for that.
  _deposit(install, route, now, seen) {
    if (route.busy.has(seen) || !this.chats.isDue(install, undefined, seen)) return []
    const all = seen ? this.chats.holdersFor(install) : this.chats.keepersFor(install)
    const keepers = all.filter((keeper) => {
      const again = route.refused.get(keeper + seen) || 0
      if (again > now) this.wake(again - now)
      return again <= now && this.chats.isDue(install, keeper, seen)
    })
    const keeper = keepers.find((k) => this.links.has(k))
    // Those that could not be reached before come last.
    const fails = (k) => this._route(k).fails
    if (!keeper) return keepers.sort((a, b) => fails(a) - fails(b)).slice(0, ASK_KEEPERS)
    route.busy.add(seen)
    this._leave(install, keeper, route, seen)
      .catch(noop)
      .then(() => {
        route.busy.delete(seen)
        this.wake()
      })
    return []
  }

  async _leave(install, keeper, route, seen) {
    const proof = seen ? undefined : this.chats.proofFor(install)
    for (const { box, refs } of seen ? this.chats.seenLetters(install) : this.chats.letters(install, { keeper })) {
      const link = this._linkTo(keeper)
      if (!link) return
      const answer = await this._ask(link, { t: 'keep', to: install, box, proof, seen })
      if (!answer || answer.error !== null) {
        route.refused.set(keeper + seen, Date.now() + (answer ? this.times.refused : this.times.retry[2]))
        return
      }
      await this.chats.leftWith(keeper, install, refs)
    }
  }

  // Hands over what this device keeps for an installation, one letter after another.
  async _push(link) {
    if (link.pushing) {
      link.pushAgain = true
      return
    }
    link.pushing = true
    do {
      link.pushAgain = false
      for (const id of this.keeper.waitingFor(link.install)) {
        if (link.pushed.has(id) || link.channel.closed) continue
        link.pushed.add(id)
        const box = await this.keeper.read(id)
        const answer = box && (await this._ask(link, { t: 'letter', kept: true, box }))
        if (answer && Array.isArray(answer.ok)) await this.keeper.collected(id, link.install).catch(noop)
      }
    } while (link.pushAgain)
    link.pushing = false
  }
}

let asked = 0

function noop() {}
