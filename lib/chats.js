// This person's private conversations on this device, and what still has to reach other devices.
//
// A conversation is a set of signed events, see letters.js. Every device that has the same events
// shows the same conversation, in whatever order they arrived, so nobody has to agree on anything.
// The set for the person themselves holds what only their own devices need, such as whom they blocked.
//
// This file neither connects nor sends. post.js asks it what to send, and hands it what arrives.
//
// Events: 'update' when anything visible may have changed, 'send' when there is more to send, 'seen' when
// another of this person's devices told what was read there, and 'again' with the installations of
// somebody who takes messages again.

const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { readJson, writeJson } = require('./account')
const box = require('./crypto')
const letters = require('./letters')
const { checkPreview, readPreview } = require('./preview')
const Parcels = require('./parcels')
const rules = require('./rules')
const { writeFile } = require('./pictures')

const { isKey, isObject, MAX_EVENTS, MAX_TEXT } = letters
const DAY = 24 * 60 * 60 * 1000
const ASK_AGAIN = 90 * DAY // after a request that was declined, or that got no answer
const BEFORE_NEW = 20 // how many messages that were read are shown before the first new one
const MAX_WAITING = 20 // messages from someone whose request is not accepted yet
const COPIES = 3 // leave a letter with up to this many keepers, because any of them can go offline
const KEEP_AGAIN = 14 * DAY // and again if nobody collected it for this long
const MAX_KEEPERS = 5 // that someone is told about
const MAX_AHEAD = 10 * 60 * 1000 // how far ahead somebody's clock may be
const NOBODY = { communities: [] }
const NOTHING = { cleared: 0 }
const MAX_AUTO = 1024 ** 3 // files from one person that arrive by themselves. Others have to be asked for
const CONTENT = ['msg', 'edit', 'react', 'preview']
const LASTING = ['info', 'gone', 'takes', 'apart'] // these stay when a conversation is over

module.exports = class Chats extends EventEmitter {
  // `blocked` tells which of some installations a person has blocked everywhere, see blocked.js.
  constructor(dir, { account, now = Date.now, blocked = async () => [], parcels }) {
    super()
    this.dir = dir
    this.account = account
    this.now = now
    this.blocked = blocked
    this.parcels = new Parcels(path.join(dir, 'files'), parcels)
    this.closed = false
    this.maxAuto = MAX_AUTO
    this._reset()
    this._queue = Promise.resolve()
  }

  _reset() {
    this.me = null
    this.chats = new Map() // the other person -> { other, events, ... }, see newChat
    this.people = new Map() // person -> { installs: installation -> chain or null, gone }
    this.outbox = new Map() // installation -> { events: id -> { chat, kept }, got: Set }
    this.world = NOBODY
    this.asked = new Set() // files that this person asked for
    this.diskFull = false
    this._dropped = false // whether a message with files was erased
  }

  open() {
    return this._change(() => this._load())
  }

  async close() {
    this.closed = true
    await this._queue
  }

  // Starts over if this device now belongs to somebody else, or to nobody.
  follow() {
    return this._change(async () => {
      const { member } = this.account
      if (this.me === member && this.install === (member && this.account.install)) return false
      await fs.promises.rm(this.dir, { recursive: true, force: true })
      await this._load()
      this.emit('update')
      return true
    })
  }

  async _load() {
    this._reset()
    await this._loadChats()
    await this.parcels.open()
    await this.parcels.sweep((id) => this._fileUsed(id))
  }

  async _loadChats() {
    const { member } = this.account
    this.me = member
    this.install = member && this.account.install
    if (member === null) return
    const saved = await readJson(this._statePath())
    if (!saved || saved.member !== member || saved.install !== this.install) {
      if (saved) await fs.promises.rm(this.dir, { recursive: true, force: true })
      this._chat(member)
      return
    }
    for (const [key, { installs, gone }] of Object.entries(saved.people)) {
      this.people.set(key, { installs: new Map(Object.entries(installs)), gone: new Set(gone) })
    }
    for (const [install, { events, got }] of Object.entries(saved.outbox)) {
      this.outbox.set(install, { events: new Map(Object.entries(events)), got: new Set(got) })
    }
    // What this person decided about others comes first, because it says what to leave out.
    const others = Object.keys(saved.chats).filter((key) => key !== member)
    const waiting = this.outbox
    this.outbox = new Map() // reading does not change what has to be sent
    for (const key of [member, ...others]) {
      const chat = this._chat(key)
      await this._read(chat)
      for (const { events } of waiting.values()) {
        for (const [id, e] of events) if (e.chat === key && !e.event && !chat.events.has(id)) events.delete(id)
      }
    }
    this.outbox = waiting
    // The app stopped after writing these, but before writing whom to send them to.
    for (const [key, newest] of Object.entries(saved.chats)) {
      for (const event of this._chat(key).events.values()) {
        if (event.install === this.install && event.ts > newest) this._post(this._chat(key), event)
      }
    }
  }

  // Changes happen one after another.
  _change(run) {
    const result = this._queue.then(() => run())
    this._queue = result.catch(noop)
    return result
  }

  // ---- Storage: one file with a line for each event, and one with everything else ----

  _statePath() {
    return path.join(this.dir, 'private.json')
  }

  _logPath(other) {
    return path.join(this.dir, other + '.jsonl')
  }

  _save() {
    const people = {}
    for (const [key, { installs, gone }] of this.people) {
      people[key] = { installs: Object.fromEntries(installs), gone: [...gone] }
    }
    const outbox = {}
    for (const [install, { events, got }] of this.outbox) {
      outbox[install] = { events: Object.fromEntries(events), got: [...got] }
    }
    const chats = Object.fromEntries([...this.chats].map(([key, chat]) => [key, chat.newest]))
    return writeJson(this._statePath(), { member: this.me, install: this.install, chats, people, outbox })
  }

  async _read(chat) {
    let text
    try {
      text = await fs.promises.readFile(this._logPath(chat.other), 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return
      throw err
    }
    for (const line of text.split('\n')) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        chat.untidy = true // the end of the file, or a line that was cut short by a crash
        continue
      }
      if (entry.delivered) for (const id of entry.delivered) chat.delivered.add(id)
      else this._put(chat, entry.event)
    }
  }

  // Adds lines, or writes the whole file again after something was erased.
  async _write(chat) {
    const { lines } = chat
    chat.lines = []
    const file = this._logPath(chat.other)
    if (!chat.untidy) {
      if (lines.length) await fs.promises.appendFile(file, lines.join(''), { mode: 0o600 })
      return
    }
    chat.untidy = false
    const all = [...chat.events.values()].map((event) => line({ event }))
    all.push(line({ delivered: [...chat.delivered].filter((id) => chat.events.has(id) || chat.files.has(id)) }))
    await fs.promises.writeFile(file + '.tmp', all.join(''), { mode: 0o600 })
    await fs.promises.rename(file + '.tmp', file)
  }

  async _store(...chats) {
    await fs.promises.mkdir(this.dir, { recursive: true })
    for (const chat of new Set(chats)) await this._write(chat)
    await this._save()
    if (this._dropped) {
      this._dropped = false
      await this.parcels.sweep((id) => this._fileUsed(id))
    }
    this.emit('update')
    this.emit('send')
  }

  // ---- Who is who ----

  // What this device knows from its communities: [{ id, title, locator, forwardKey, members: person -> {
  // name, picture, bio, active }, devices: [{ install, member, active, signedOut }], keepers: [installation],
  // keeping }]. Keepers hold letters for the members, and `keeping` is whether this device is one.
  setWorld(communities) {
    return this._change(async () => {
      if (this.me === null) return
      this.world = { communities }
      const before = this._known()
      for (const chat of this.chats.values()) {
        this._lookUp(chat.other)
        chat.view = null
      }
      const touched = []
      // Whoever was blocked with a version before 0.4.1 does not know it yet.
      for (const chat of [...this.chats.values()]) {
        if (this.signedOut || chat.other === this.me || isApart(chat, this.me) === this._about(chat.other).blocked) continue
        this._add(chat, 'apart', { on: this._about(chat.other).blocked })
        touched.push(chat)
      }
      if (!this.signedOut) {
        for (const chat of this.chats.values()) {
          if (chat.other === this.me || this._isOpen(chat)) touched.push(...this._introduce(chat))
        }
        touched.push(...this._tellTakes())
      }
      if (touched.length || before !== this._known()) await this._store(...touched)
      else this.emit('update')
    })
  }

  _known() {
    return JSON.stringify([...this.people].map(([key, p]) => [key, [...p.installs.keys()], p.gone.size]))
  }

  // Whether this device was signed out. It keeps what it has, but takes no further part.
  get signedOut() {
    const me = this.people.get(this.me)
    return !!me && me.gone.has(this.install)
  }

  _person(key) {
    if (!this.people.has(key)) this.people.set(key, { installs: new Map(), gone: new Set() })
    return this.people.get(key)
  }

  // The rules of a community vouch for its devices, so those need no chain here.
  _lookUp(key) {
    for (const { devices } of this.world.communities) {
      for (const { install, member, active, signedOut } of devices) {
        if (member !== key) continue
        if (signedOut) this._drop(key, install)
        else if (active) this._meet(key, install, null)
      }
    }
  }

  // Another installation of someone. A new one of this person, or of someone they talk to, starts
  // with nothing, so it gets everything there is.
  _meet(key, install, chain) {
    const person = this._person(key)
    if (person.gone.has(install)) return false
    // What a signed-out installation vouched for counts only if somebody else has shown that it is this
    // person's, or if it comes after an installation for which that is so.
    if (chain) {
      const last = chain.findLastIndex((link) => person.gone.has(link.install))
      if (last !== -1 && !chain.slice(last + 1).some((link) => person.installs.has(link.install))) return false
    }
    const isNew = !person.installs.has(install)
    if (isNew || (chain && person.installs.get(install) === null)) person.installs.set(install, chain)
    if (!isNew || install === this.install) return true
    for (const chat of this.chats.values()) {
      if (key !== this.me && chat.other !== key) continue
      for (const event of chat.events.values()) {
        if (this._isFor(event, chat, key)) this._address(install, event, chat)
      }
    }
    return true
  }

  // A device that was signed out gets nothing more, and nothing that it says counts.
  _drop(key, install) {
    const person = this._person(key)
    if (person.gone.has(install)) return
    person.gone.add(install)
    person.installs.delete(install)
    this.outbox.delete(install)
  }

  signOut({ install }) {
    return this._change(async () => {
      if (this.me === null) return
      this._drop(this.me, install)
      const touched = []
      for (const chat of this.chats.values()) {
        if (chat.other === this.me || this._isOpen(chat)) touched.push(...this._introduce(chat))
      }
      await this._store(...touched)
    })
  }

  // Whether this person takes private messages from somebody, and since when. Everything that depends on
  // that asks here, because nobody may be able to tell what the reason is.
  _stance(person) {
    const { takesAny, takesTime, ignores } = this._self
    const ignore = ignores.get(person)
    return { on: takesAny && !ignore?.body.on, at: Math.max(takesTime, ignore ? ignore.ts : 0) }
  }

  _isIgnored(person) {
    return !!this._self.ignores.get(person)?.body.on
  }

  // What somebody said about taking private messages from this person.
  _takesOf(person) {
    const told = this.chats.get(person)?.takes.get(person)
    return !told || told.body.on
  }

  // Tells everybody this person has a conversation with, if that has changed. Others hear it as the
  // answer to their first message, see receive. Returns the conversations in which there is news.
  // `before` has what this device went by until another one of this person told it more.
  _tellTakes(before = new Map()) {
    const all = [...this.chats.values()].filter((chat) => chat.other !== this.me)
    return all.filter((chat) => {
      const isLate = before.has(chat.other) && before.get(chat.other) !== this._stance(chat.other).on
      return (chat.takes.has(this.me) || this._isOpen(chat)) && this._tellStance(chat, isLate)
    })
  }

  _tellStance(chat, isLate = false) {
    const { on, at } = this._stance(chat.other)
    const { body } = chat.takes.get(this.me) || { body: { on: true, at: 0 } }
    // Another device of this person can know of a newer decision than this one.
    if (on === body.on || at < body.at || (at === body.at && !isLate)) return false
    // The newest decision came before an older one that also counts, so what was told then was wrong.
    this._add(chat, 'takes', { on, at: Math.max(at, body.at + 1) })
    return true
  }

  _stances() {
    return new Map([...this.chats.keys()].map((key) => [key, this._stance(key).on]))
  }

  // Somebody takes messages again, so what waited for them is sent.
  _sendAgain(person) {
    const installs = [...this._person(person).installs.keys()]
    // Whoever held it for them may have handed it over in vain.
    for (const install of installs) for (const entry of this.outbox.get(install)?.events.values() || []) entry.kept = {}
    this.emit('again', installs)
  }

  // Tells the other person this one's name, where to leave messages, and which devices are gone.
  // Writes only what they were not told yet.
  _introduce(chat) {
    const out = []
    const gone = [...this._person(this.me).gone].filter((i) => !chat.gone.has(i)).slice(0, 100)
    if (gone.length) out.push(this._add(chat, 'gone', { installs: gone }))
    if (chat.other !== this.me && this.account.name) {
      const keepers = this._ownKeepers()
      const old = chat.infos.get(this.install)
      const body = { name: this.account.name, keepers, permit: letters.makePermit(this.account, chat.other) }
      if (!old || JSON.stringify(old.body) !== JSON.stringify(body)) out.push(this._add(chat, 'info', body))
    }
    return out.length ? [chat] : []
  }

  // The computers that hold what is for this person, in the communities they are in.
  _ownKeepers() {
    const found = new Set()
    for (const { keepers, keeping } of this.world.communities) {
      if (keeping) found.add(this.install)
      for (const install of keepers) found.add(install)
    }
    return [...found].sort().slice(0, MAX_KEEPERS)
  }

  _shared(person) {
    return this.world.communities.filter(({ members }) => {
      const member = members.get(person)
      return !!member && member.active
    })
  }

  // What each device of someone last said about how to reach them.
  _infosOf(person) {
    const chat = this.chats.get(person)
    return chat ? [...chat.infos.values()].filter((info) => info.by === person) : []
  }

  _nameOf(person) {
    if (person === this.me) return this.account.name || ''
    let newest = null
    for (const info of this._infosOf(person)) if (!newest || info.ts > newest.ts) newest = info
    if (newest && newest.body.name.trim()) return newest.body.name
    for (const { members } of this.world.communities) {
      const member = members.get(person)
      if (member) return member.name
    }
    return 'Unknown'
  }

  // ---- Events ----

  _chat(other) {
    if (!this.chats.has(other)) {
      this.chats.set(other, newChat(other))
      this._lookUp(other)
    }
    return this.chats.get(other)
  }

  get _self() {
    return this._chat(this.me)
  }

  // Writes an event of this person, and addresses it to everyone who should get it.
  _add(chat, t, body) {
    // After everything that is or was here, also if somebody's clock is ahead.
    const { cleared } = chat.other === this.me ? NOTHING : this._about(chat.other)
    const ts = Math.max(this.now(), chat.newest + 1, cleared + 1)
    const event = letters.makeEvent(this.account, { to: chat.other, ts, t, body })
    this._put(chat, event)
    chat.lines.push(line({ event }))
    this._post(chat, event)
    return event
  }

  _post(chat, event) {
    for (const person of new Set([this.me, chat.other])) {
      for (const install of this._person(person).installs.keys()) {
        if (install !== this.install) this._address(install, event, chat)
      }
    }
  }

  _isFor(event, chat, person) {
    return person === this.me || chat.other === person
  }

  _address(install, event, chat) {
    this._outboxOf(install).events.set(event.id, { chat: chat.other, kept: {} })
  }

  _outboxOf(install) {
    if (!this.outbox.has(install)) this.outbox.set(install, { events: new Map(), got: new Set() })
    return this.outbox.get(install)
  }

  // Takes an event into its conversation, unless it was erased already. Whether that was so has to
  // come out the same in whatever order events arrive.
  _put(chat, event) {
    if (chat.events.has(event.id)) return false
    const { by, t, ts, body, install } = event
    if (chat.other !== this.me) {
      const isContent = CONTENT.includes(t)
      if (!LASTING.includes(t) && ts <= overAt(chat)) return false
      const { cleared, pauses } = this._about(chat.other)
      // What someone wrote while they were blocked does not come through later either.
      if (isContent && by !== this.me && pauses.some(([from, to]) => ts > from && ts < to)) return false
      if (isContent && ts <= Math.max(cleared, chat.wiped.get(by) || 0)) return false
      if (isContent && chat.erased.has(by + '/' + (t === 'msg' ? event.id : body.of))) return false
    }
    chat.events.set(event.id, event)
    for (const file of filesOf(event)) chat.files.set(file.id, { file, event })
    chat.view = null
    chat.newest = Math.max(chat.newest, ts)

    if (t === 'info') {
      const old = chat.infos.get(install)
      if (!old || old.ts < ts) {
        if (old) this._erase(chat, (e) => e.id === old.id)
        chat.infos.set(install, event)
      } else this._erase(chat, (e) => e.id === event.id)
    } else if (t === 'takes' && chat.other !== this.me) {
      this._keepNewest(chat.takes, by, event, chat, (e) => e.body.at)
    } else if (t === 'apart') {
      const old = chat.aparts.get(by)
      const isNewer = !old || old.ts < ts || (old.ts === ts && old.id < event.id)
      if (isNewer) chat.aparts.set(by, event)
      const gone = isNewer ? old : event
      this._erase(chat, (e) => (gone && e.id === gone.id) || (!LASTING.includes(e.t) && e.ts <= overAt(chat)))
    } else if (t === 'gone') {
      if (by === this.me) for (const i of body.installs) chat.gone.add(i)
      for (const i of body.installs) if (!(by === this.me && i === install)) this._drop(by, i)
    } else if (t === 'del') {
      chat.erased.add(by + '/' + body.of)
      const target = chat.events.get(body.of)
      if (target && target.by === by) {
        this._erase(chat, (e) => e.id === body.of || (CONTENT.includes(e.t) && e.body.of === body.of))
      }
    } else if (t === 'wipe') {
      chat.wiped.set(by, Math.max(chat.wiped.get(by) || 0, body.before))
      this._erase(chat, (e) => e.by === by && CONTENT.includes(e.t) && e.ts <= body.before)
    } else if (chat.other === this.me) this._takeOwn(event)
    return true
  }

  // What this person decided about somebody, on any of their devices. The newest decision counts.
  _takeOwn(event) {
    const { t, ts, body, install } = event
    if (t === 'seen') {
      this._keepNewest(this._self.seen, body.community + '/' + install, event)
      return
    }
    if (t === 'mute') {
      this._keepNewest(this._self.mutes, body.place, event)
      return
    }
    if (t === 'ignore') {
      this._keepNewest(this._self.ignores, body.about, event)
      return
    }
    if (t === 'takes') {
      if (ts > this._self.takesTime) Object.assign(this._self, { takesTime: ts, takesAny: body.on })
      return
    }
    if (t === 'requests') {
      if (ts > this._self.requestsTime) Object.assign(this._self, { requestsTime: ts, requests: body.on })
      return
    }
    const about = this._about(body.about)
    if (t === 'read') about.read = Math.max(about.read, body.before)
    else if (t === 'decline') about.declined = Math.max(about.declined, ts)
    else if (t === 'block') {
      if (ts > about.blockTime) Object.assign(about, { blockTime: ts, blocked: body.on })
      if (!body.on) {
        const since = body.since || 0
        about.pauses.push([since, ts])
        const chat = this.chats.get(body.about)
        if (chat) this._erase(chat, (e) => CONTENT.includes(e.t) && e.by !== this.me && e.ts > since && e.ts < ts)
      }
    } else if (t === 'clear') {
      about.cleared = Math.max(about.cleared, body.before)
      if (body.open) about.openAt = Math.max(about.openAt, ts)
      const chat = this.chats.get(body.about)
      if (chat) {
        // The other person still gets what is on its way to them.
        for (const { events } of this.outbox.values()) {
          for (const [id, entry] of events) if (entry.chat === body.about && chat.events.has(id)) entry.event = chat.events.get(id)
        }
        this._erase(chat, (e) => CONTENT.includes(e.t) && e.ts <= body.before, false)
      }
    }
    const chat = this.chats.get(body.about)
    if (chat) chat.view = null
  }

  // Of the events about one thing, only the newest says anything.
  _keepNewest(all, key, event, chat = this._self, timeOf = (e) => e.ts) {
    const old = all.get(key)
    const isNewer = !old || timeOf(old) < timeOf(event) || (timeOf(old) === timeOf(event) && old.id < event.id)
    if (isNewer) all.set(key, event)
    const gone = isNewer ? old : event
    if (!gone) return
    this._erase(chat, (e) => e.id === gone.id)
    for (const { got } of this.outbox.values()) got.delete(gone.id)
  }

  _about(person) {
    const { abouts } = this._self
    if (!abouts.has(person)) {
      abouts.set(person, { read: 0, declined: 0, blocked: false, blockTime: 0, pauses: [], cleared: 0, openAt: 0 })
    }
    return abouts.get(person)
  }

  _erase(chat, which, everywhere = true) {
    for (const [id, event] of chat.events) {
      if (!which(event)) continue
      chat.events.delete(id)
      for (const file of filesOf(event)) {
        chat.files.delete(file.id)
        this._dropped = true
      }
      chat.untidy = true
      chat.view = null
    }
    if (!everywhere) return
    for (const { events } of this.outbox.values()) {
      for (const [id, { chat: other, event }] of events) {
        if (other === chat.other && (event ? which(event) : !chat.events.has(id))) events.delete(id)
      }
    }
  }

  // ---- What arrives ----

  // Whether an installation may connect to this one.
  knows(install) {
    for (const [, { installs }] of this.people) if (installs.has(install)) return true
    return this.world.communities.some(({ devices }) => devices.some((d) => d.active && d.install === install))
  }

  // Takes a sealed letter that `peer` handed over. Resolves with the ids of the events that need not
  // be sent here again, or null if this device can't tell yet what to do with the letter.
  async receive(sealed, peer) {
    const from = this.me !== null && letters.openLetter(this.account, sealed)
    if (from) await this._screen(from.member, [from.install, ...from.chain.map((link) => link.install)])
    return this._change(async () => {
      if (this.me === null || this.closed || this.signedOut) return null
      const letter = letters.openLetter(this.account, sealed)
      if (letter === null) return [] // nobody can make sense of it, so nobody has to keep it
      const { member, install, chain } = letter
      if (install === this.install) return []
      const own = member === this.me
      // Someone who tries to write hears it if this person takes no messages from them.
      const isRefused = !own && !this._about(member).blocked && !this._stance(member).on && letter.events.some((e) => isObject(e) && e.t === 'msg' && e.by === member)
      if (!own && (this._about(member).blocked || !this._mayWrite(letter))) {
        // Only this counts from somebody who is blocked, or who may not write to this person.
        letter.events = letter.events.filter((e) => isObject(e) && e.t === 'apart' && e.by === member)
        if (!this._about(member).blocked && !this._shared(member).length) return null
        if (!letter.events.length && !isRefused && !this.people.has(member)) return []
      }
      if (!this._meet(member, install, chain)) return []
      const chains = new Map([[install, { member, chain }]])
      for (const [key, known] of Object.entries(letter.chains)) {
        if (isObject(known) && isKey(known.member) && rules.chainOk(known.chain, known.member, key)) chains.set(key, known)
      }
      const ok = []
      const touched = new Set()
      if (isRefused && this._tellStance(this._chat(member))) touched.add(this._chat(member))
      const before = this._stances()
      const closed = [...this.chats.keys()].filter((key) => !this._takesOf(key))
      for (const event of letter.events) {
        const other = this._placeOf(event, letter)
        if (other === null || !this._vouched(event, chains) || !letters.eventOk(event)) continue
        if (event.ts > this.now() + MAX_AHEAD) continue // its writer sends it again
        const chat = this._chat(other)
        if (!own && !this._mayAdd(chat, event)) continue
        // It stays with its sender, and comes once this person takes messages from them again.
        if (event.by === other && !own && !this._stance(other).on && CONTENT.includes(event.t) && !chat.events.has(event.id)) continue
        ok.push(event.id)
        // Its sender may have lost its memory of who has the files.
        if (event.by !== this.me) for (const { id } of filesOf(event)) if (this.parcels.has(id)) this._gotFile(event.by, id)
        const clean = letters.cleanEvent(event)
        if (!this._put(chat, clean)) continue
        chat.lines.push(line({ event: clean }))
        touched.add(chat)
      }
      for (const chat of [...touched]) {
        if (chat.other !== this.me && this._isOpen(chat)) for (const c of this._introduce(chat)) touched.add(c)
      }
      for (const chat of this._tellTakes(before)) touched.add(chat)
      for (const person of closed) if (this._takesOf(person)) this._sendAgain(person)
      this._confirmed(install, member, letter.got, touched)
      this._confirm(member, install, ok, peer)
      if (touched.size || letter.got.length || ok.length) await this._store(...touched)
      if (own && letter.events.some((e) => isObject(e) && e.t === 'seen' && ok.includes(e.id))) this.emit('seen')
      return ok
    })
  }

  // Before the first contact with someone, and with a new installation of theirs, finds out which of
  // their devices are lost. This person's communities may not know that.
  async _screen(member, installs = []) {
    if (member === this.me) return
    const known = this.people.get(member)
    const chat = this.chats.get(member)
    if (chat && chat.events.size && known && installs.every((i) => known.installs.has(i) || known.gone.has(i))) return
    const all = new Set([...installs, ...(known ? known.installs.keys() : [])])
    for (const { devices } of this.world.communities) for (const d of devices) if (d.member === member) all.add(d.install)
    const lost = await this.blocked(member, [...all])
    if (lost.length === 0) return
    await this._change(async () => {
      if (this.me === null || this.closed) return
      for (const install of lost) this._drop(member, install)
      await this._store()
    })
  }

  // Someone new has to share a community and start with a message. Someone who has a message that
  // this person wrote to them is not new. This device just lost its memory of them.
  _mayWrite({ member, chain, chains, events }) {
    const chat = this.chats.get(member)
    if (chat && (this._isOpen(chat) || [...chat.events.values()].some((e) => !LASTING.includes(e.t)))) return true
    if (this._shared(member).length) {
      return this._stance(member).on && this._self.requests && events.some((e) => isObject(e) && e.t === 'msg' && e.by === member)
    }
    return events.some((e) => {
      if (!isObject(e) || e.by !== this.me || e.to !== member || !letters.eventOk(e)) return false
      const known = Object.hasOwn(chains, e.install) ? chains[e.install] : null
      return this._person(this.me).installs.has(e.install) || (isObject(known) && rules.chainOk(known.chain, this.me, e.install))
    })
  }

  // Which conversation an event from a letter belongs to, or null if it has no business there.
  _placeOf(event, { member }) {
    if (!isObject(event) || !isKey(event.by) || !isKey(event.to)) return null
    if (event.by !== this.me && event.to !== this.me) return null
    const other = event.by === this.me ? event.to : event.by
    return member === this.me || other === member ? other : null
  }

  // Whether an event comes from an installation of whoever it says. One that was signed out can
  // still have written it before that, so its events count if somebody else passes them on.
  _vouched({ by, install }, chains) {
    const person = this._person(by)
    if (!person.installs.has(install)) this._lookUp(by)
    if (person.installs.has(install) || person.gone.has(install)) return true
    if (by === this.me && install === this.install) return true
    const known = chains.get(install)
    if (!known || known.member !== by) return false
    return this._meet(by, install, known.chain) || person.gone.has(install)
  }

  _mayAdd(chat, event) {
    if (event.by === this.me || event.t === 'apart' || this._isOpen(chat)) return true
    let waiting = 0
    for (const e of chat.events.values()) if (e.by === chat.other) waiting++
    return waiting < MAX_WAITING
  }

  // Another installation says that it got these.
  _confirmed(install, member, ids, touched) {
    const box = this.outbox.get(install)
    for (const id of ids) {
      if (box) box.events.delete(id)
      if (member === this.me) continue
      const chat = this.chats.get(member)
      const file = chat && chat.files.get(id)
      const known = file ? file.event : chat && chat.events.get(id)
      if (!known || known.by !== this.me || chat.delivered.has(id)) continue
      chat.delivered.add(id)
      chat.lines.push(line({ delivered: [id] }))
      chat.view = null
      touched.add(chat)
    }
  }

  // Lets the sender know. Whoever handed the letter over hears it at once. If that was the writer,
  // only their other devices still have to be told.
  _confirm(member, install, ok, peer) {
    if (ok.length === 0) return
    const tell = member === this.me ? [install] : this._person(member).installs.keys()
    for (const target of tell) {
      if (target === peer) continue
      for (const id of ok) this._outboxOf(target).got.add(id)
    }
  }

  // ---- Files ----

  // Only encrypted chunks travel, straight between the devices of the two people. A device fetches
  // what it lacks from any other one that has it, so the sender has to be online until then.

  _fileUsed(id) {
    for (const chat of this.chats.values()) if (chat.files.has(id)) return true
    return false
  }

  // The files that this device should fetch, newest first: { file, chat, from: [installation] }.
  missingFiles() {
    if (this.me === null || this.signedOut) return []
    const out = []
    for (const chat of this.chats.values()) {
      if (!chat.files.size || this._statusOf(chat) !== 'open') continue
      let size = 0
      const own = [...this._person(this.me).installs.keys()].filter((install) => install !== this.install)
      const from = [...own, ...this._person(chat.other).installs.keys()]
      for (const { file, event } of [...chat.files.values()].sort((a, b) => b.event.ts - a.event.ts)) {
        size += file.size
        if (this.parcels.has(file.id) || (size > this.maxAuto && !this.asked.has(file.id))) continue
        out.push({ file, chat: chat.other, from, ts: event.ts })
      }
    }
    return out.sort((a, b) => this.asked.has(b.file.id) - this.asked.has(a.file.id) || b.ts - a.ts)
  }

  _isMissing({ file, chat }) {
    const known = this.chats.get(chat)
    return !this.closed && !!known && known.files.has(file.id) && !this._about(chat).blocked && !this.signedOut
  }

  async hasRoom({ file }) {
    const full = !(await this.parcels.fits(file.size))
    if (full !== this.diskFull) {
      this.diskFull = full
      this.emit('update')
    }
    return !full
  }

  // Takes the next chunk of a file. Resolves with whether it was a good one.
  async takeChunk(missing, index, sealed) {
    const { file, chat } = missing
    if (!(await this.parcels.put(file, index, sealed, () => this._isMissing(missing)))) return false
    if (this.parcels.has(file.id)) await this._arrived(file.id, chat)
    else this.emit('update')
    return true
  }

  _arrived(id, other) {
    return this._change(async () => {
      this.asked.delete(id)
      const chat = this.chats.get(other)
      const known = chat && chat.files.get(id)
      if (!known) return
      if (known.event.by !== this.me) this._gotFile(known.event.by, id)
      await this._store()
    })
  }

  _gotFile(sender, id) {
    for (const install of this._person(sender).installs.keys()) this._outboxOf(install).got.add(id)
  }

  // An encrypted chunk for another installation, or null if it has no business with that file.
  async chunkFor(install, id, index) {
    const person = this._ownerOf(install)
    if (person === null || this.signedOut || !letters.isId(id) || !Number.isSafeInteger(index) || index < 0) return null
    const allowed = [...this.chats.values()].some(
      (chat) => chat.files.has(id) && (person === this.me || (chat.other === person && !this._about(person).blocked))
    )
    return allowed ? this.parcels.chunk(id, index) : null
  }

  _fileAt(key, id, index) {
    this._check(key)
    const chat = this.chats.get(key)
    const event = chat && chat.events.get(id)
    const file = event && filesOf(event)[index]
    if (!file || (event.by !== this.me && this._statusOf(chat) === 'request')) throw new Error('That file is no longer there')
    return file
  }

  // Fetches a file now that does not arrive by itself.
  askForFile({ key, id, index }) {
    const file = this._fileAt(key, id, index)
    if (!this.parcels.has(file.id)) this.asked.add(file.id)
    this.emit('update')
    this.emit('send')
  }

  async saveFile({ key, id, index, to }) {
    await writeFile(to, this.parcels.read(this._fileAt(key, id, index)))
  }

  // The bytes of a picture, a video or a sound, for showing it in the app.
  async readImage({ key, id, index }) {
    const file = this._fileAt(key, id, index)
    const parts = []
    for await (const part of this.parcels.read(file)) parts.push(part)
    return { type: file.type, data: b4a.toString(b4a.concat(parts), 'base64') }
  }

  // ---- What has to be sent ----

  // Installations that something is waiting for.
  targets() {
    if (this.me === null || this.signedOut) return []
    return [...this.outbox].filter(([, { events, got }]) => events.size || got.size).map(([install]) => install)
  }

  // Installations to stay connected to: this person's other devices, and the computers that hold
  // what is for them.
  companions() {
    if (this.me === null || this.signedOut) return []
    const all = new Set(this._person(this.me).installs.keys())
    for (const { keepers } of this.world.communities) for (const install of keepers) all.add(install)
    all.delete(this.install)
    return [...all]
  }

  isOwn(install) {
    return this.me !== null && this._person(this.me).installs.has(install)
  }

  // The devices of everyone this person talks to.
  contacts() {
    const out = []
    if (this.me === null || this.signedOut) return out
    for (const chat of this.chats.values()) {
      if (chat.other === this.me || !this._isOpen(chat) || this._about(chat.other).blocked) continue
      out.push(...this._person(chat.other).installs.keys())
    }
    return out
  }

  _ownerOf(install) {
    for (const [key, { installs }] of this.people) if (installs.has(install)) return key
    return null
  }

  // Where to leave a letter for an installation, best first: in a community that both people are
  // in, and then in another one of the recipient's.
  keepersFor(install) {
    const person = this._ownerOf(install)
    if (person === null) return []
    return this._keepersOf(person).filter((keeper) => keeper !== install && keeper !== this.install)
  }

  _keepersOf(person) {
    const found = new Set()
    for (const { keepers } of person === this.me ? this.world.communities : this._shared(person)) {
      for (const keeper of keepers) found.add(keeper)
    }
    for (const { body } of this._infosOf(person)) for (const keeper of body.keepers) found.add(keeper)
    return [...found]
  }

  // Where to leave what this person has read, for another of their devices: with any member of their
  // communities, their own devices first. All their devices put them in the same order, so the other
  // one knows where to look.
  holdersFor(install) {
    if (this._ownerOf(install) !== this.me) return []
    const own = this._person(this.me).installs
    const found = new Map()
    for (const { devices } of this.world.communities) {
      for (const d of devices) {
        if (!d.active || d.install === install || d.install === this.install || found.has(d.install)) continue
        found.set(d.install, (own.has(d.install) ? '0' : '1') + b4a.toString(crypto.hash(b4a.from(this.me + d.install)), 'hex'))
      }
    }
    return [...found].sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([holder]) => holder)
  }

  // Shows a keeper who is not in one of its communities with us that the recipient knows us.
  proofFor(install) {
    const person = this._ownerOf(install)
    const permits = this._infosOf(person).map(({ install, body }) => ({ install, sig: body.permit }))
    return { member: this.me, chain: this.account.chain, permits: permits.slice(0, 8) }
  }

  // Whether anything waits that was not left with enough keepers yet. With a `keeper`, whether there is
  // something to leave with that one. What this person has `seen` goes other ways than the rest.
  isDue(install, keeper, seen = false) {
    const box = this.outbox.get(install)
    if (!box) return false
    if (!seen && box.got.size > 0) return true
    return [...box.events].some(([id, { kept }]) => this._isSeen(id) === seen && this._dueWith(kept, keeper))
  }

  _isSeen(id) {
    const event = this._self.events.get(id)
    return !!event && event.t === 'seen'
  }

  // One letter with all that another device of this person does not know yet about what was read here.
  // It takes the place of the last one, so everything has to be in it.
  seenLetters(install) {
    const box = this.outbox.get(install)
    if (!box || this.me === null || !this.account.chain || this.signedOut) return []
    const waiting = [...this._self.seen.values()].filter((e) => box.events.has(e.id)).sort((a, b) => b.ts - a.ts)
    if (!waiting.length) return []
    // What does not fit is what was read longest ago. It waits until both devices are online.
    let size = 0
    const events = waiting.filter((e, i) => (size += b4a.byteLength(JSON.stringify(e))) <= MAX_EVENTS * 2 || i === 0)
    const chains = {}
    for (const { install: author } of events) {
      const chain = author !== this.install && this._chainOf(this.me, author)
      if (chain) chains[author] = { member: this.me, chain }
    }
    return [{ box: letters.sealLetter(this.account, install, { chains, events, got: [] }), refs: waiting.map((e) => e.id) }]
  }

  _dueWith(kept, keeper) {
    const now = this.now()
    if (kept[keeper] > now - KEEP_AGAIN) return false
    return Object.values(kept).filter((ts) => ts > now - KEEP_AGAIN).length < COPIES
  }

  // Letters with what waits for an installation, without what is in `flight`. With a `keeper`, only
  // what should be left with it.
  letters(install, { keeper, flight = new Set() } = {}) {
    const box = this.outbox.get(install)
    const out = []
    if (!box || this.me === null || !this.account.chain || this.signedOut) return out
    let events = []
    let size = 0
    let got = [...box.got].filter((id) => !flight.has('got/' + id)).slice(0, 500)
    const seal = () => {
      if (!events.length && !got.length) return
      const chains = {}
      for (const { by, install: author } of events) {
        const chain = author !== this.install && this._chainOf(by, author)
        if (chain) chains[author] = { member: by, chain }
      }
      const refs = [...events.map((e) => e.id), ...got.map((id) => 'got/' + id)]
      out.push({ box: letters.sealLetter(this.account, install, { chains, events, got }), refs })
      events = []
      got = []
      size = 0
    }
    const waiting = []
    for (const [id, { chat, kept, event }] of box.events) {
      if (flight.has(id) || (keeper && (this._isSeen(id) || !this._dueWith(kept, keeper)))) continue
      const known = event || (this.chats.has(chat) && this.chats.get(chat).events.get(id))
      if (known) waiting.push(known)
    }
    for (const event of waiting.sort((a, b) => a.ts - b.ts)) {
      const length = b4a.byteLength(JSON.stringify(event))
      if (size && size + length > MAX_EVENTS) seal()
      events.push(event)
      size += length
    }
    seal()
    return out
  }

  _chainOf(person, install) {
    return this._person(person).installs.get(install) || null
  }

  // An installation took these from this one directly.
  handedOver(install, refs) {
    return this._change(async () => {
      const box = this.outbox.get(install)
      const member = this._ownerOf(install)
      if (!box || member === null) return
      const touched = new Set()
      for (const ref of refs) if (ref.startsWith('got/')) box.got.delete(ref.slice(4))
      this._confirmed(install, member, refs.filter((ref) => !ref.startsWith('got/')), touched)
      await this._store(...touched)
    })
  }

  // A keeper holds these for an installation.
  leftWith(keeper, install, refs) {
    return this._change(async () => {
      const box = this.outbox.get(install)
      if (!box) return
      for (const ref of refs) {
        if (ref.startsWith('got/')) box.got.delete(ref.slice(4))
        else if (box.events.has(ref)) {
          const { chat, kept } = box.events.get(ref)
          kept[keeper] = this.now()
          if (this.chats.has(chat)) this.chats.get(chat).view = null
        }
      }
      await this._store()
    })
  }

  // ---- What the interface shows ----

  _isOpen(chat) {
    if (this._about(chat.other).openAt > overAt(chat)) return true
    let mine = false
    let theirs = false
    for (const event of chat.events.values()) {
      if (LASTING.includes(event.t)) continue
      if (event.by === this.me) mine = true
      else theirs = true
      if (mine && theirs) return true
    }
    return false
  }

  // 'open', 'request' from the other person, 'asked' by this one, 'blocked' or 'none'.
  _statusOf(chat) {
    const about = this._about(chat.other)
    if (about.blocked) return 'blocked'
    if (isApart(chat, chat.other)) return 'none'
    if (this._isOpen(chat)) return 'open'
    let status = 'none'
    for (const event of chat.events.values()) {
      if (event.t !== 'msg') continue
      if (event.by === this.me) return 'asked'
      if (!about.declined || event.ts > about.declined + ASK_AGAIN) status = 'request'
    }
    return status
  }

  // All that the interface needs, except for the messages.
  state() {
    if (this.me === null || this.signedOut) return { chats: [], blocked: [], ignored: [], requests: true, takes: true, self: null }
    const chats = []
    const blocked = [] // the only place that still shows them, so that they can be let through again
    for (const chat of this.chats.values()) {
      if (chat.other === this.me) continue
      const status = this._statusOf(chat)
      if (status === 'blocked') {
        blocked.push({ key: chat.other, name: this._nameOf(chat.other) })
        continue
      }
      if (this._isIgnored(chat.other)) continue
      const messages = this._messages(chat)
      const last = messages[messages.length - 1] || null
      if (status === 'none' || (status === 'open' && !last)) continue
      const { read } = this._about(chat.other)
      const unread = ['open', 'request'].includes(status) ? messages.filter((m) => !m.own && m.ts > read).length : 0
      chats.push({
        ...this._describe(chat.other),
        status,
        last: last && { id: last.id, text: last.text, files: last.files.length, ts: last.ts, own: last.own, name: last.name, forwarded: last.forward ? last.forward.name : null },
        unread: status === 'request' ? Math.min(unread, 1) : unread
      })
    }
    chats.sort((a, b) => (b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0))
    // Their conversations are out of sight, and come back like those of everybody below.
    const ignored = [...this._self.ignores.keys()]
      .filter((key) => this._isIgnored(key) && !this._about(key).blocked)
      .map((key) => ({ key, name: this._nameOf(key) }))
    for (const list of [blocked, ignored]) list.sort((a, b) => a.name.localeCompare(b.name) || (a.key < b.key ? -1 : 1))
    const { takesAny: takes } = this._self
    // Turned off, the conversations are out of sight, but nothing is lost.
    return { chats: takes ? chats : [], blocked, ignored, requests: this._self.requests, takes, self: this._describe(this.me) }
  }

  _describe(person) {
    const shared = this._shared(person)
    const pictured = shared.find(({ members }) => members.get(person).picture)
    return {
      key: person,
      name: this._nameOf(person),
      picture: pictured ? { community: pictured.id, id: pictured.members.get(person).picture } : null,
      mute: this.muteOf(person),
      shared: shared.map((c) => c.title)
    }
  }

  // Blocking hides nothing where one of the two is a mod, an admin or the owner. So it is not offered in
  // such a `community`, or for a conversation if all that they share are like that.
  _canBlock(key, community) {
    const runs = ({ members }) => members.get(key).runs || !!members.get(this.me)?.runs
    const places = this._shared(key).filter((c) => community === undefined || c.id === community)
    return places.length === 0 || !places.every(runs)
  }

  // For the card about somebody, in a `community` or elsewhere. It only names communities that this
  // person is in as well.
  person({ key, community }) {
    if (this.me === null || !isKey(key)) throw new Error('Join a community first')
    const shared = this._shared(key)
    const { name, picture } = this._describe(key)
    const about = shared.map(({ members }) => members.get(key)).sort((a, b) => b.bioTime - a.bioTime)
    return {
      key,
      name,
      picture,
      bio: about.length ? about[0].bio : '',
      shared: shared.map(({ id, title }) => ({ id, title })),
      blocked: this._about(key).blocked,
      ignored: this._isIgnored(key) && !this._about(key).blocked,
      canBlock: this._canBlock(key, community),
      apart: this.apart().has(key)
    }
  }

  // One conversation with its newest messages, oldest first. There can be none yet. With `toNew`, it
  // gives as many as it takes to reach the first one that is new, and `firstNew` is that one.
  chat({ key, limit = 60, toNew = false }) {
    this._check(key)
    const chat = this.chats.get(key) || newChat(key)
    const status = this._statusOf(chat)
    const messages = this._messages(chat)
    const { read } = this._about(key)
    const at = toNew && status === 'open' ? messages.findIndex((m) => !m.own && m.ts > read) : -1
    if (at !== -1) limit = Math.max(limit, messages.length - at + BEFORE_NEW)
    const shown = status === 'request' ? messages.slice(0, 1) : messages.slice(-limit)
    const mine = messages.filter((m) => m.own)
    const lastAsked = mine.length ? mine[mine.length - 1].ts : 0
    const isShared = this._shared(key).length > 0
    const apart = isApart(chat, key)
    let canWrite = status === 'open'
    if (status === 'none') canWrite = isShared && !apart
    if (status === 'asked') canWrite = isShared && lastAsked < this.now() - ASK_AGAIN
    const takes = this._takesOf(key)
    const ignored = this._isIgnored(key)
    if (!takes || ignored || !this._self.takesAny) canWrite = false
    return {
      ...this._describe(key),
      status,
      takes,
      canWrite,
      apart,
      ignored,
      canBlock: this._canBlock(key),
      messages: shown.map((m) => this._withFiles(m, chat, status)),
      more: status !== 'request' && messages.length > limit,
      firstNew: at === -1 ? null : messages[at].id,
      // Whether somebody else's computer can hold messages. If not, they wait until both are online.
      hasKeeper:
        this._keepersOf(key).some((keeper) => !this._person(key).installs.has(keeper) && !this._person(this.me).installs.has(keeper))
    }
  }

  // Which files of a message are here changes all the time, so this is not part of the view.
  _withFiles(m, chat, status) {
    const missing = m.own && m.files.some((f) => !chat.delivered.has(f.id))
    const files = status === 'request' ? [] : m.files.map((file) => {
      const share = this.parcels.share(file)
      const waits = share < 1 && !this.asked.has(file.id) && !this._isAuto(chat, file)
      return { name: file.name, type: file.type, size: file.size, share, waits, full: share < 1 && this.diskFull }
    })
    const forward = m.forward && { name: m.forward.name, original: this._originalOf(m.forward) }
    return { ...m, forward, files, sent: m.sent === 'delivered' && missing ? 'files' : m.sent }
  }

  // Where the original of a forward is, for somebody who is in that community: { community, id }, or null.
  _originalOf({ link }) {
    for (const { id: community, forwardKey } of this.world.communities) {
      const origin = forwardKey && openLink(link, forwardKey)
      if (origin) return { community, id: origin.id }
    }
    return null
  }

  _isAuto(chat, { id }) {
    const { ts } = chat.files.get(id).event
    let size = 0
    for (const { file, event } of chat.files.values()) if (event.ts >= ts) size += file.size
    return size <= this.maxAuto
  }

  // The messages that this person sees. What somebody wrote whom they blocked, or who blocked them, does
  // not come back through others who pass it on.
  _messages(chat) {
    const all = this._allMessages(chat)
    if (!all.some((m) => m.forward)) return all
    const apart = [...this.apart()]
    return all.filter((m) => !m.forward || !apart.some((key) => isBy(m.forward, key)))
  }

  // The messages with everything that happened to them.
  _allMessages(chat) {
    if (chat.view) return chat.view
    const found = new Map()
    for (const event of chat.events.values()) {
      if (event.t !== 'msg') continue
      found.set(event.id, { event, ts: event.ts, text: event.body.text, edited: 0, reactions: new Map(), preview: null })
    }
    for (const event of chat.events.values()) {
      const m = found.get(event.body.of)
      if (!m) continue
      if (event.t === 'edit' && event.by === m.event.by && event.ts > m.edited) {
        m.text = event.body.text
        m.edited = event.ts
      } else if (event.t === 'preview') {
        if (event.by === m.event.by && (!m.preview || m.preview.ts < event.ts)) m.preview = event
      } else if (event.t === 'react') {
        const key = event.by + '/' + event.body.emoji
        const old = m.reactions.get(key)
        if (!old || old.ts < event.ts) m.reactions.set(key, event)
      }
    }
    const waiting = new Map() // events that have not reached the other person -> whether a keeper has them
    const theirs = this._person(chat.other).installs
    for (const install of theirs.keys()) {
      const box = this.outbox.get(install)
      for (const [id, { kept }] of box ? box.events : []) {
        if (Object.keys(kept).length) waiting.set(id, true)
        else if (!waiting.has(id)) waiting.set(id, false)
      }
    }
    const list = [...found.values()].sort((a, b) => a.ts - b.ts || (a.event.id < b.event.id ? -1 : 1))
    const isOpen = this._isOpen(chat)
    const view = list.map(({ event, ts, text, edited, reactions, preview }) => {
      const own = event.by === this.me
      const emojis = new Map()
      for (const { by, body } of [...reactions.values()].sort((a, b) => a.ts - b.ts)) {
        if (!body.on) continue
        const r = emojis.get(body.emoji) || { emoji: body.emoji, count: 0, mine: false }
        r.count++
        if (by === this.me) r.mine = true
        emojis.set(body.emoji, r)
      }
      let sent = null
      // Before the other person accepts, this one is not told whether they have it.
      if (own) sent = chat.delivered.has(event.id) ? (isOpen ? 'delivered' : 'sent') : waiting.get(event.id) === false ? 'waiting' : 'sent'
      return { id: event.id, from: event.by, own, ts, text, edited: edited > 0, reactions: [...emojis.values()], sent, files: filesOf(event), preview: own || isOpen ? previewOf(preview, text) : null, forward: event.body.forward || null, reply: event.body.reply }
    })
    const byId = new Map(view.map((m) => [m.id, m]))
    for (const m of view) m.name = this._nameOf(m.from)
    for (const m of view) {
      const quoted = m.reply ? byId.get(m.reply) : null
      m.replyGone = !!m.reply && !quoted
      m.reply = quoted ? { id: quoted.id, forwarded: quoted.forward && quoted.forward.name, name: quoted.name, text: quoted.text, files: quoted.files.length } : null
    }
    chat.view = view
    return view
  }

  // ---- What the person does ----

  _check(key) {
    if (this.me === null || this.signedOut) throw new Error('Join a community first')
    if (!isKey(key) || key === this.me) throw new Error('You cannot message that person')
  }

  _act(key, run) {
    return this._change(async () => {
      this._check(key)
      return run()
    })
  }

  _checkOwn(key) {
    if (!this._self.takesAny) throw new Error('Turn on private messages first')
    if (this._isIgnored(key)) throw new Error('Stop ignoring this person first')
  }

  _checkTakes(key) {
    this._checkOwn(key)
    if (!this._takesOf(key)) throw new Error('This person doesn’t accept private messages')
  }

  // The first message is a request, which the other person has to accept.
  // `forward` says where it comes from if this person passes it on, see Community.originFor.
  async send({ key, text, reply, files = [], preview, forward }) {
    if (isKey(key)) await this._screen(key)
    if (files.length > rules.MAX_FILES) throw new Error(`You can attach up to ${rules.MAX_FILES} files`)
    if (files.length || forward) {
      await this._act(key, () => {
        this._checkTakes(key)
        if (this.chat({ key, limit: 1 }).status !== 'open') throw new Error(forward ? CLOSED_FORWARD : 'You can send files once they have accepted your request')
      })
    }
    const added = []
    try {
      for (const file of files) added.push(await this.parcels.add(file))
      return await this._sendNow({ key, text, reply, files: added, preview, forward })
    } finally {
      this.parcels.settle(added)
      if (added.length) await this.parcels.sweep((id) => this._fileUsed(id)) // if it was not sent
    }
  }

  _sendNow({ key, text, reply, files, preview, forward }) {
    return this._act(key, async () => {
      if (!this.account.chain) throw new Error('This device is still being linked. Try again in a moment')
      this._checkTakes(key)
      const { canWrite, status } = this.chat({ key, limit: 1 })
      if (!canWrite) throw new Error(this.chat({ key, limit: 1 }).apart && status === 'none' ? 'You cannot message this person' : CLOSED[status])
      const chat = this._chat(key)
      if (reply !== undefined && !chat.events.has(reply)) reply = undefined
      const body = { text: checkText(text, files.length > 0) }
      if (files.length) {
        if (status !== 'open') throw new Error(CLOSED[status] || CLOSED.none)
        body.files = files
      }
      if (reply) body.reply = reply
      if (forward) {
        if (status !== 'open') throw new Error(CLOSED_FORWARD)
        const { name, link, from } = forward
        const salt = box.randomId()
        body.forward = { name, by: blind(from, salt), salt, link }
      }
      const event = this._add(chat, 'msg', body)
      // Like files, a preview has to wait until the other person accepted.
      const shown = status === 'open' ? checkPreview(preview, body.text) : null
      if (shown) {
        const { url, title, about, image } = shown
        const more = { of: event.id, url, title, about }
        if (image) more.image = { type: image.type, data: image.data, width: image.width, height: image.height }
        this._add(chat, 'preview', more)
      }
      if (status === 'open') this._introduce(chat)
      await this._store(chat, this._self)
      return event.id
    })
  }

  // The picture of a message's preview: { type, data }.
  readPreview({ key, id }) {
    const chat = this.chats.get(key)
    const m = chat && this._messages(chat).find((m) => m.id === id)
    if (!m || !m.preview || !m.preview.image) throw new Error('That picture is no longer there')
    let newest = null
    for (const e of chat.events.values()) {
      if (e.t === 'preview' && e.body.of === id && e.by === m.from && (!newest || newest.ts < e.ts)) newest = e
    }
    const { type, data } = newest.body.image
    return { type, data }
  }

  _own(chat, id) {
    const known = chat.events.get(id)
    if (!known || known.t !== 'msg' || known.by !== this.me) throw new Error('That message is not yours')
  }

  edit({ key, id, text }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      this._own(chat, id)
      if (chat.events.get(id).body.forward) throw new Error('A forwarded message cannot be edited')
      this._checkTakes(key)
      this._add(chat, 'edit', { of: id, text: checkText(text) })
      await this._store(chat)
    })
  }

  // Takes back a message, for both people.
  remove({ key, id }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      this._own(chat, id)
      this._add(chat, 'del', { of: id })
      await this._store(chat)
    })
  }

  // What this person passed on from the community with this key: [{ key, id, text, origin }].
  forwardsFrom(community) {
    const out = []
    if (this.me === null || this.signedOut) return out
    for (const chat of this.chats.values()) {
      for (const { id, own, text, forward } of chat.other === this.me ? [] : this._allMessages(chat)) {
        const origin = own && forward && openLink(forward.link, community)
        if (origin) out.push({ key: chat.other, id, text, origin })
      }
    }
    return out
  }

  // The original was edited, so this follows.
  updateForward({ key, id, text }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      this._own(chat, id)
      this._add(chat, 'edit', { of: id, text: checkText(text) })
      await this._store(chat)
    })
  }

  react({ key, id, emoji, on }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      if (this._statusOf(chat) !== 'open' || !chat.events.has(id)) throw new Error('That message is no longer there')
      this._checkTakes(key)
      emoji = String(emoji || '').slice(0, 32)
      if (!emoji) throw new Error('Choose an emoji')
      this._add(chat, 'react', { of: id, emoji, on: !!on })
      await this._store(chat)
    })
  }

  accept({ key }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      this._checkOwn(key)
      if (this._statusOf(chat) !== 'request') throw new Error('That request is no longer there')
      this._add(chat, 'accept', {})
      this._introduce(chat)
      await this._store(chat)
    })
  }

  // The other person is not told. They only see that their request is waiting.
  decline({ key }) {
    return this._act(key, async () => {
      this._add(this._self, 'decline', { about: key })
      await this._store(this._self)
    })
  }

  // The people whom this person blocked, and those who blocked this person.
  apart() {
    const out = new Set()
    if (this.me === null) return out
    for (const chat of this.chats.values()) {
      if (chat.other !== this.me && (this._about(chat.other).blocked || isApart(chat, chat.other))) out.add(chat.other)
    }
    return out
  }

  // Ends the conversation on all devices of both people. The other person's app has to know, but
  // it does not announce it.
  block({ key, on }) {
    return this._act(key, async () => {
      const { blocked, blockTime } = this._about(key)
      if (blocked === !!on) return
      const chat = this._chat(key)
      this._add(this._self, 'block', on ? { about: key, on: true } : { about: key, on: false, since: blockTime })
      this._add(chat, 'apart', { on: !!on })
      // Whoever is unblocked is not ignored either.
      const told = !on && this._isIgnored(key) ? this._setIgnored(key, false) : []
      await this._store(chat, this._self, ...told)
    })
  }

  // No private messages between the two, until this is taken back. The conversation stays. To the other
  // person it looks as if this one took private messages from nobody.
  ignore({ key, on }) {
    return this._act(key, async () => {
      if (this._about(key).blocked) throw new Error('Unblock this person first')
      if (this._isIgnored(key) === !!on) return
      await this._store(this._self, ...this._setIgnored(key, on))
    })
  }

  _setIgnored(key, on) {
    this._add(this._self, 'ignore', { about: key, on: !!on })
    return this._tellTakes()
  }

  // Erases a conversation from this person's devices. With `both`, what this person wrote also goes
  // from the other person's.
  clear({ key, both }) {
    return this._act(key, async () => {
      const chat = this._chat(key)
      if (chat.events.size === 0) return
      const open = this._isOpen(chat)
      const before = chat.newest
      if (both && this._messages(chat).some((m) => m.own)) this._add(chat, 'wipe', { before })
      this._add(this._self, 'clear', { about: key, before, open })
      await this._store(chat, this._self)
    })
  }

  // Everything up to the message `id`, or everything there is.
  markRead({ key, id }) {
    return this._act(key, async () => {
      const chat = this.chats.get(key)
      const all = chat ? this._messages(chat) : []
      const until = id === undefined ? all.length : all.findIndex((m) => m.id === id) + 1
      const messages = all.slice(0, until).filter((m) => !m.own)
      if (!messages.length) return
      const { ts } = messages[messages.length - 1]
      if (ts <= this._about(key).read) return
      this._add(this._self, 'read', { about: key, before: ts })
      // Only the newest one says anything.
      this._erase(this._self, (e) => e.t === 'read' && e.body.about === key && e.body.before < ts)
      await this._store(this._self)
    })
  }

  // Tells this person's other devices how far they have read in the rooms of a community here:
  // [{ room, id, n }], see letters.js. Rooms where another device said as much stay as they are.
  setSeen({ community, rooms }) {
    return this._change(async () => {
      if (this.me === null || this.signedOut || !this.account.chain) return false
      const known = new Map()
      for (const { body } of this._self.seen.values()) {
        if (body.community !== community) continue
        for (const { room, n } of body.rooms) known.set(room, Math.max(n, known.get(room) || 0))
      }
      if (!rooms.some(({ room, n }) => n > (known.get(room) || 0))) return false
      this._add(this._self, 'seen', { community, rooms: rooms.slice(0, letters.MAX_SEEN) })
      await this._store(this._self)
      return true
    })
  }

  // What this person's other devices said about a community.
  seenIn(community) {
    if (this.me === null) return []
    return [...this._self.seen.values()].filter((e) => e.body.community === community && e.install !== this.install)
  }

  // Whether a place is muted, see letters.js: { until }, which is null if it has no end, or null.
  muteOf(place) {
    const event = this.me === null ? undefined : this._self.mutes.get(place)
    if (!event || !event.body.on) return null
    const { until = null } = event.body
    return until === null || until > this.now() ? { until } : null
  }

  // When the next place stops being muted by itself, or null.
  nextUnmute() {
    if (this.me === null) return null
    const ends = [...this._self.mutes.keys()].map((place) => this.muteOf(place)?.until).filter(Boolean)
    return ends.length ? Math.min(...ends) : null
  }

  // Goes to all of this person's devices. Nobody else is told.
  setMute({ place, on, until }) {
    return this._change(async () => {
      if (this.me === null || this.signedOut) throw new Error('Join a community first')
      if (!letters.isPlace(place) || (until !== undefined && !letters.isTime(until))) throw new Error('That cannot be muted')
      this._add(this._self, 'mute', on && until !== undefined ? { place, on: true, until } : { place, on: !!on })
      await this._store(this._self)
    })
  }

  // Turns all private messages on or off.
  setTakes({ on }) {
    return this._change(async () => {
      if (this.me === null || this.signedOut) throw new Error('Join a community first')
      if (this._self.takesAny === !!on) return
      this._add(this._self, 'takes', { on: !!on })
      await this._store(this._self, ...this._tellTakes())
    })
  }

  // Whether people from this person's communities can ask to talk to them. Before 0.4.1 people could turn
  // only that off. It holds until they choose again.
  setRequests({ on }) {
    return this._change(async () => {
      if (this.me === null) throw new Error('Join a community first')
      this._add(this._self, 'requests', { on: !!on })
      await this._store(this._self)
    })
  }
}

const newChat = (other) => ({
  other,
  events: new Map(), // id -> event
  files: new Map(), // id of a file -> { file, event }, with the message it came with
  delivered: new Set(), // events and files of this person that reached the other one
  erased: new Set(), // person and message, for what its writer took back
  wiped: new Map(), // person -> they took back everything they wrote until then
  infos: new Map(), // installation -> what it said last about where to reach its person
  takes: new Map(), // person -> what they said last about taking private messages
  aparts: new Map(), // person -> whether they blocked the other one, the newest event about that
  gone: new Set(), // which of this person's devices the other one knows to be gone
  newest: 0, // the time of the newest event
  view: null,
  lines: [], // to be written
  untidy: false, // whether the file has to be written again
  // Only in the conversation with oneself:
  abouts: new Map(),
  seen: new Map(), // community and installation -> what was read there
  mutes: new Map(), // place -> the newest decision about it
  ignores: new Map(), // person -> the newest decision about ignoring them
  requests: true,
  requestsTime: 0,
  takesAny: true, // whether this person takes private messages at all
  takesTime: 0
})

const isApart = (chat, by) => !!chat.aparts.get(by)?.body.on

// Until when everything in a conversation is gone, because one of the two blocked the other.
const overAt = (chat) => Math.max(0, ...[...chat.aparts.values()].map((e) => e.ts))

const CLOSED_FORWARD = 'You can forward to people once you have a private conversation with them'

// Lets those who know a person tell that something is by them. For everyone else it is a random number.
const blind = (person, salt) => b4a.toString(crypto.hash(b4a.from(['p2p-community/forward-by/1', person, salt].join('\n'))), 'hex')
const isBy = ({ by, salt }, person) => by === blind(person, salt)

// Which message in a community a forward comes from: { id, from, ts }, or null without the community's key.
// Somebody else's app wrote it.
function openLink(link, key) {
  const origin = box.open(link, key)
  return isObject(origin) && letters.isId(origin.id) && isKey(origin.from) && letters.isTime(origin.ts) ? origin : null
}

const CLOSED = {
  request: 'Accept the request first',
  asked: 'They have not accepted your request yet',
  blocked: 'Unblock this person first',
  none: 'You can only write first to people in your communities'
}

// What to show of a preview, without the picture itself.
function previewOf(event, text) {
  if (!event) return null
  const { image } = event.body
  return readPreview({ ...event.body, image: image && { ...image, size: b4a.from(image.data, 'base64').byteLength } }, text)
}

const filesOf = (event) => (event.t === 'msg' && event.body.files) || []

function checkText(text, canBeEmpty) {
  text = String(text || '').trim()
  if (!text && !canBeEmpty) throw new Error('Write a message first')
  if (text.length > MAX_TEXT) throw new Error(`Messages can have up to ${MAX_TEXT} characters`)
  return text
}

module.exports.openLink = openLink

const line = (entry) => JSON.stringify(entry) + '\n'

function noop() {}
