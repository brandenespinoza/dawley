// Everything one device holds: the person who uses it and all the communities they are in.
//
// Each community has its own folder, storage and connections, so one can be erased, or fail,
// without touching the others. This file starts and stops them, and keeps the person's name,
// picture, devices and recovery list the same in all of them.
//
// Events: 'update' when anything visible may have changed, and 'error' for background failures.

const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const Hyperswarm = require('hyperswarm')
const b4a = require('b4a')
const Account = require('./account')
const Blocked = require('./blocked')
const Chats = require('./chats')
const Community = require('./community')
const { Ended, forwardKeyOf } = require('./ended')
const identity = require('./identity')
const Keeper = require('./keeper')
const { checkPicture } = require('./pictures')
const Post = require('./post')
const { fetchPreview } = require('./preview')
const { randomBytes } = require('./crypto')

const { readJson, writeJson } = Account
const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

const MAX_CRASHES = 3
const ERASE_AGAIN = [100, 300, 1000]
const TELL_READ = 3000
const MAX_WAIT = 24 * 60 * 60 * 1000 // longer than about 24 days is too much for a timer
const STEP_TIME = 5000
const LOOKUP_TIME = 20 * 1000
const NOT_FOUND =
  'Nothing was found for these words. Check them and your connection, and that another member is online. You can also add an invite code'
const PURGING = 'Nobody has received your request to erase your content yet. Try again later'

// Whether joining a community again may replace what is left of it here.
function canReplace({ status, purging }) {
  if (purging) throw new Error(PURGING)
  return ['removed', 'left', 'not-member', 'refused', 'outdated', 'failed'].includes(status)
}

module.exports = class Client extends EventEmitter {
  // `linger` is how long to stay connected after leaving, so that the news reaches somebody.
  constructor(dir, { linger = 1500, syncDelay = 300, ...options } = {}) {
    super()
    this.dir = dir
    this.linger = linger
    this.syncDelay = syncDelay
    this.options = options
    this.account = new Account(path.join(dir, 'account.json'), options)
    // Private messages, see "Private messages" in docs/technical-notes.md.
    const lost = new Blocked()
    this.chats = new Chats(path.join(dir, 'private'), {
      account: this.account,
      now: options.now,
      blocked: async (member, installs) => (this.post.install ? lost.among(this.post.dht, member, installs) : [])
    })
    this.keeper = new Keeper(path.join(dir, 'kept'), { now: options.now })
    // The communities that were deleted, see ended.js.
    this.ended = new Ended(path.join(dir, 'ended.json'), options)
    const { account, chats, keeper } = this
    this.post = new Post({ account, chats, keeper, bootstrap: options.bootstrap, times: options.postTimes })
    this.chats.on('update', () => {
      if (this.closed) return
      this._awaitUnmute()
      this._hideBlocked()
      this.emit('update')
    })
    this.chats.on('send', () => this.post.hurry())
    this.chats.on('again', (installs) => this.post.again(installs))
    this.chats.on('seen', () => this._scheduleSync())
    this.entries = [] // see newEntry
    this.leftovers = new Set() // ids of communities that are gone, but maybe not yet from the disk
    this.exposed = 0 // how many signed-out devices are not blocked yet
    this.closed = false
    this._changing = Promise.resolve()
    this._syncTimer = null
    this._syncing = null
    this._seen = null
    this._readTimer = null
    this._muteTimer = null
    this._toldRead = 0
    this._lookups = new Set() // connections to the DHT while looking for a pointer
    this._busy = new Set() // communities with a step that is not done yet
  }

  async open() {
    await this.account.open()
    await this.chats.open()
    this._awaitUnmute()
    await this.keeper.open()
    const saved = (await readJson(this._listPath())) || { communities: [] }
    this.entries = saved.communities.map((id) => newEntry(id))
    for (const id of saved.leftovers || []) {
      this.leftovers.add(id)
      await this._erase(id)
    }
    await this.ended.open()
    await Promise.all(this.entries.map((entry) => this._openEntry(entry)))
    // The app stopped before it had erased these.
    for (const entry of [...this.entries]) {
      if (entry.community && this.ended.has(entry.community.locator)) await this._drop(entry)
    }
    for (const ended of this.ended.list) if (ended.id) this.entries.push({ ...newEntry(ended.id), ended })
    // The app stopped before these got as far as joining.
    for (const entry of [...this.entries]) {
      if (!entry.failed && !entry.ended && (await this._stateOf(entry)).status === 'new') await this._drop(entry)
    }
    this._scheduleSync()
  }

  async close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this._syncTimer)
    clearTimeout(this._readTimer)
    clearTimeout(this._muteTimer)
    for (const swarm of this._lookups) swarm.destroy().catch(noop)
    // Work in progress can be waiting for a peer that is offline. Closing its community ends that.
    const closeAll = () => Promise.all(this.entries.map((e) => e.community && e.community.close()))
    await closeAll()
    await this._changing
    await this._syncing
    await Promise.all(this.entries.map((entry) => entry.opening))
    await closeAll()
    await this.ended.close()
    await this.post.close()
    await this.chats.close()
    await this.keeper.close()
    await this.account.close()
  }

  // One community, for reading and writing in it.
  get(id) {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry || !entry.community) throw new Error('That community is no longer on this device')
    return entry.community
  }

  // Whether the community that an invite is for is on this device, or was until its owner deleted it.
  has({ invite }) {
    const { locator } = Community.parseInvite(invite)
    return this._find(locator) !== null || this.ended.has(locator)
  }

  // ---- What the interface shows ----

  // All communities. Only the `selected` one comes with its members, because there can be many.
  async state({ selected } = {}) {
    const communities = []
    const devices = new Map()
    for (const entry of [...this.entries]) {
      const state = await this._stateOf(entry)
      for (const d of state.devices || []) {
        const known = devices.get(d.install)
        if (!known) devices.set(d.install, { ...d })
        else known.added = Math.min(known.added, d.added)
      }
      const { members, devices: _, ...rest } = state
      const key = entry.community && entry.community.locator
      const shown = { ...(entry.id === selected ? state : rest), id: entry.id, key: key || entry.id }
      // Whether the recovery phrase leads here, and can't be changed any more.
      shown.isHome = !!key && this._isHome(key)
      shown.mute = key ? this.chats.muteOf(key) : null
      if (shown.rooms) shown.rooms = shown.rooms.map((room) => ({ ...room, mute: this.chats.muteOf(key + '/' + room.id) }))
      communities.push(shown)
    }
    return {
      name: this.account.name,
      hasPicture: this.account.picture !== null,
      bio: this.account.bio,
      exposed: this.exposed,
      unsavedPhrase: this.account.unsaved && communities.some((c) => c.status === 'ready'),
      home: this.account.data.home || null,
      devices: [...devices.values()].sort((a, b) => a.added - b.added),
      ...this.chats.state(),
      communities
    }
  }

  _isHome(locator) {
    const { pointer } = this.account.data
    return !!pointer && pointer.locator === locator && !this.account.unsaved
  }

  async _stateOf(entry) {
    if (entry.ended) {
      const { name, own, home } = entry.ended
      return { status: 'ended', community: name, own, home, peers: 0 }
    }
    if (entry.failed) return { status: 'failed', message: entry.failed, peers: 0 }
    if (entry.state) return entry.state
    const { community } = entry
    if (!community) return { status: 'syncing', peers: 0 }
    const change = entry.change
    let state
    try {
      state = await community.state()
    } catch (err) {
      if (community === entry.community && !community.closed) throw err
      return { status: 'syncing', peers: 0 } // it is being opened again
    }
    if (change === entry.change && community === entry.community) entry.state = state
    return state
  }

  // ---- Joining and leaving ----

  // Each of these returns the id of the community, which stays the same on this device.

  create({ community, name }) {
    return this._change(async () => {
      community = Community.clean(community, 64, 'Enter a community name')
      await this._start(name)
      return this._add((c) => c.create({ community }))
    })
  }

  join({ invite, name }) {
    return this._change(async () => {
      const { locator } = Community.parseInvite(invite)
      this._checkNotEnded(locator)
      const old = this._find(locator)
      const state = old && (await this._stateOf(old))
      if (old && state.status === 'signed-out') {
        throw new Error('You signed this device out of that community')
      }
      if (old && state.status !== 'joining' && !canReplace(state)) {
        throw new Error('You are already in that community')
      }
      await this._start(name)
      if (old) await this._drop(old)
      return this._add((c) => c.join({ invite }))
    })
  }

  // Makes this device one of the person's devices. The code is for one community, and the device
  // that made it then passes on the others, see _sync.
  link({ code }) {
    return this._change(async () => {
      const { member, locator } = Community.parseLink(code)
      this._checkNotEnded(locator)
      await this._checkPerson(member)
      const old = this._find(locator)
      if (old) {
        const state = await this._stateOf(old)
        if (state.status !== 'joining' && !canReplace(state)) {
          throw new Error('That community is already on this device')
        }
        await this._drop(old)
      }
      await this.account.adopt(member)
      return this._add((c) => c.link({ code }))
    })
  }

  // Finds the person's communities with their recovery phrase. It leads to one of them, and that
  // one to the others. An invite to another of them can stand in for the first.
  async recover({ phrase, others, invite }) {
    const secret = identity.fromPhrase(phrase)
    const member = hex(identity.keyPairOf(secret).publicKey)
    await this._checkPerson(member)
    const locator = String(invite || '').trim()
      ? Community.parseInvite(invite).locator
      : await this._lookUp(secret)
    this._checkNotEnded(locator)
    return this._change(async () => {
      await this._checkPerson(member)
      const old = this._find(locator)
      if (old && !canReplace(await this._stateOf(old))) {
        throw new Error('That community is already on this device')
      }
      await this.account.recover(secret)
      // Kept until all communities are back, to block the devices that this signs out there.
      if (others) await this.account.save({ blocking: hex(secret) })
      if (old) await this._drop(old)
      return this._add((c) => c.recover({ locator: unhex(locator), secret, others }))
    })
  }

  // Finds the community that a phrase leads to, see identity.js. Its members may have come online
  // just now, so this tries for a while.
  async _lookUp(secret) {
    const { publicKey } = identity.keyPairOf(secret)
    const swarm = new Hyperswarm({ bootstrap: this.options.bootstrap })
    this._lookups.add(swarm)
    try {
      const end = Date.now() + LOOKUP_TIME
      while (!this.closed && Date.now() < end) {
        const found = await swarm.dht.mutableGet(publicKey).catch(noop)
        const locator = found && identity.openPointer(b4a.toString(found.value), secret)
        if (locator) return locator
        await wait(1000)
      }
      throw new Error(this.closed ? 'The app is closing' : NOT_FOUND)
    } finally {
      this._lookups.delete(swarm)
      swarm.destroy().catch(noop)
    }
  }

  _checkNotEnded(locator) {
    if (this.ended.has(locator)) throw new Error('That community was deleted by its owner')
  }

  async _checkPerson(member) {
    if (this.account.member === null || this.account.member === member) return
    if (this.entries.length) {
      throw new Error('This device is in use by somebody else. Sign it out or leave its communities first')
    }
  }

  async _start(name) {
    if (this.account.member && !this.account.chain) throw new Error(Community.NOT_VOUCHED)
    if (!this.account.name) name = Community.clean(name, 48, 'Enter your name')
    await this.account.start(name)
  }

  // Leaves a community on all of this person's devices, and erases it here. With `purge`, it stays
  // until another device has received the request to erase everything that the person posted. If
  // that takes too long, it goes on in the background, and the person erases the community later.
  // An owner names their `heir`, who becomes the owner first.
  async leave({ id, purge, heir }) {
    const community = this.get(id)
    if (heir) await community.handOver({ key: heir })
    await community.leave({ purge })
    await this._removeForwards(community.forwardKey)
    for (let i = 0; (await community.state()).purging; i++) {
      if (i === 20 || this.closed) return
      await wait(500)
    }
    await wait(this.linger)
    await this._change(async () => {
      const entry = this.entries.find((e) => e.id === id)
      if (entry) await this._drop(entry)
    })
  }

  // Deletes a community for everyone in it, which only its owner can do. Others don't have to be online.
  async deleteCommunity({ id }) {
    const community = this.get(id)
    const entry = this._entry(id)
    // From here on it is deleted, also if the app stops now.
    const ended = await community.end()
    await this._keepNote(entry, { ...ended, id: null })
    community.announceEnd(ended.note)
    if (community.swarm.connections.size) await wait(this.linger)
    await this._change(() => (this.entries.includes(entry) ? this._drop(entry) : null))
  }

  _keepNote({ community }, ended) {
    return this.ended.add({ ...ended, home: this._isHome(community.locator) })
  }

  // The owner deleted a community. Erases it here, and leaves a word about that until the person has seen it.
  async _onEnded(entry, ended) {
    await this._keepNote(entry, { ...ended, id: entry.id })
    await wait(this.linger) // others who are connected may hear it only from here
    await this._change(async () => {
      if (!this.entries.includes(entry)) return this.ended.seen(entry.id) // the person left meanwhile
      const kept = this.ended.list.find((e) => e.id === entry.id)
      await this._drop(entry, kept && { ...newEntry(entry.id), ended: kept })
    })
  }

  // Erases a community that this device is not, or not yet, part of.
  forget({ id }) {
    return this._change(async () => {
      const entry = this._entry(id)
      const { status } = await this._stateOf(entry)
      if (['ready', 'syncing'].includes(status)) throw new Error('Leave the community first')
      await this._drop(entry)
      await this.ended.seen(id)
      // Without any community left, a device that was signed out, or that never got in, belongs to
      // nobody. Someone who only left stays the same person, with the same recovery phrase.
      if (this.entries.length === 0 && (status === 'signed-out' || !this.account.data.joined)) {
        await this.account.erase()
      }
    })
  }

  // Somebody who has a lost device can use it to join new communities as this person, or to write to new
  // people, because those can't know that it was signed out. The recovery phrase puts an end to that for
  // all devices that were signed out so far, see blocked.js. It is not kept.
  async block({ phrase }) {
    const secret = identity.fromPhrase(phrase)
    if (hex(identity.keyPairOf(secret).publicKey) !== this.account.member) {
      throw new Error('Those are not the words of this account')
    }
    const run = (this._syncing || Promise.resolve()).then(async () => {
      const active = await this._active()
      if (active.length === 0) throw new Error('Join a community first')
      await this._block(active, secret)
    })
    this._syncing = run.catch(noop)
    await run
    this._scheduleSync()
  }

  // The installations that were signed out of some community, but are not blocked yet.
  _exposed(active) {
    const inUse = new Set([this.account.install, ...active.flatMap((a) => a.others.map((o) => o.install))])
    const out = new Set(active.flatMap((a) => a.signedOut))
    return [...out].filter((install) => !inUse.has(install) && !this.account.isBlocked(install))
  }

  async _block(active, secret) {
    // The new record has to come after every older one.
    const newest = await active[0].community.lookUpRecord()
    if (newest) await this.account.learn(newest)
    const installs = this._exposed(active)
    if (installs.length) {
      const old = this.account.record && identity.openPointer(this.account.record.value, secret)
      const home = active.find((a) => a.community.locator === old) || active[0]
      await this.account.block(installs, home.community.locator, secret)
      await this._passOnRecord(active)
    }
    this._setExposed(0)
  }

  // Everybody in these communities then keeps the record on the DHT.
  async _passOnRecord(active) {
    const { record } = this.account
    if (!record || identity.blockedOf(record).length === 0) return
    for (const { community, record: known } of active) {
      if (!known || known.seq < record.seq) await this._step(community, () => community.setPointer(record))
    }
  }

  _setExposed(count) {
    if (this.exposed === count) return
    this.exposed = count
    this._changed()
  }

  // Signs out one of this person's devices everywhere. Doing that to this one erases it.
  signOut({ install }) {
    return this._change(async () => {
      const own = install === this.account.install
      const found = []
      for (const entry of this.entries) {
        const { status, devices, community, purging } = await this._stateOf(entry)
        if (own && purging) throw new Error(PURGING)
        const device = status === 'ready' && devices.find((d) => d.install === install)
        if (!device) continue
        if (devices.length === 1) {
          throw new Error(`This is your only device in ${community}. Open the app on another one first`)
        }
        found.push([entry.community, device.key])
      }
      for (const [community, key] of found) await community.signOut({ key })
      if (!own) return this.chats.signOut({ install })
      await wait(this.linger)
      for (const entry of [...this.entries]) await this._drop(entry)
      await this.account.erase()
    })
  }

  // ---- The person ----

  async setProfile({ name }) {
    await this.account.rename(Community.clean(name, 48, 'Enter your name'))
    this._changed()
  }

  // Sets the picture that all communities show for this person, or removes it if it is null.
  async setPicture({ picture }) {
    picture = checkPicture(picture)
    if (this.account.member === null) throw new Error('Join a community first')
    await this.account.setPicture(picture)
    this._changed()
  }

  // Sets what all communities show about this person, or removes it if it is empty.
  async setBio({ bio }) {
    bio = Community.checkBio(bio)
    if (this.account.member === null) throw new Error('Join a community first')
    await this.account.setBio(bio)
    this._changed()
  }

  // What this device knows about somebody, whichever community they are in.
  person(args) {
    return this.chats.person(args)
  }

  async recoveryPhrase() {
    if (!(await this._home())) throw new Error('Join a community first')
    return { phrase: this.account.phrase() }
  }

  async confirmPhrase() {
    const home = await this._home()
    const name = home && (await this._stateOf(home)).community
    await this.account.save({ home: name || null })
    await this.account.confirmPhrase()
    this._changed()
  }

  // The community that the phrase leads to. Until the phrase is erased from this device, that is
  // the one the person has been in for longest, and it changes if they are no longer in it.
  async _home() {
    const { pointer } = this.account.data
    const old = pointer && this._find(pointer.locator)
    if (old && ['ready', 'syncing'].includes((await this._stateOf(old)).status)) return old
    for (const entry of [...this.entries]) {
      if ((await this._stateOf(entry)).status !== 'ready' || !entry.community) continue
      await this.account.point(entry.community.locator)
      return entry
    }
    return null
  }

  // ---- Private messages, see chats.js ----

  chat(args) {
    return this.chats.chat(args)
  }

  // Passes a message from a community on in a private message to the person `chat`. It is a copy, also of the
  // files, because that person may not be in the community. For the way back, see _pullForwards.
  // `text`, `files` and `preview` are what the person adds.
  async forward({ community, id, chat, text = '', files: more = [], preview: link }) {
    const from = this.get(community)
    const { body, preview, origin } = await from.originFor(id)
    const files = await from.filesFor(id, body)
    const sent = await this.chats.send({ key: chat, text: body.text, files, preview, forward: origin, added: String(text).trim() || more.length ? { text, files: more, preview: link } : undefined })
    this._scheduleSync() // the original can have been removed meanwhile
    return sent
  }

  // Private messages can't be reached from a community. So the app of whoever forwarded something there
  // removes it when the original is removed, or when it can no longer find that out, because the person left or
  // the community was deleted. If the original was edited, the copy follows.
  async _pullForwards() {
    for (const { secret } of this.ended.list) await this._removeForwards(forwardKeyOf(unhex(secret)))
    for (const entry of [...this.entries]) {
      const { community, change } = entry
      const key = community && community.forwardKey
      if (!key) continue
      const { status } = await this._stateOf(entry)
      if (['left', 'removed'].includes(status)) await this._removeForwards(key)
      if (status !== 'ready') continue
      const forwards = this.chats.forwardsFrom(key)
      const seen = [change, ...forwards.map((f) => f.id)].join()
      if (entry.pulledAt === seen) continue
      let complete = true
      for (const { key, id, text, origin } of forwards) {
        const original = await this._step(community, async () => ({ found: await community.originalOf(origin) }))
        if (original === null) complete = false
        else if (original.found === null) await this.chats.remove({ key, id })
        else if (original.found.text && original.found.text !== text) await this.chats.updateForward({ key, id, text: original.found.text })
      }
      if (complete) entry.pulledAt = seen
    }
  }

  async _removeForwards(community) {
    for (const { key, id } of this.chats.forwardsFrom(community)) await this.chats.remove({ key, id })
  }

  chatSend(args) {
    return this.chats.send(args)
  }

  chatFile(args) {
    return this.chats.askForFile(args)
  }

  chatSaveFile(args) {
    return this.chats.saveFile(args)
  }

  chatReadImage(args) {
    return this.chats.readImage(args)
  }

  chatEdit(args) {
    return this.chats.edit(args)
  }

  chatRemove(args) {
    return this.chats.remove(args)
  }

  chatReact(args) {
    return this.chats.react(args)
  }

  chatAccept(args) {
    return this.chats.accept(args)
  }

  chatDecline(args) {
    return this.chats.decline(args)
  }

  chatBlock(args) {
    return this.chats.block(args)
  }

  chatClear(args) {
    return this.chats.clear(args)
  }

  chatRead(args) {
    return this.chats.markRead(args)
  }

  chatReadPreview(args) {
    return this.chats.readPreview(args)
  }

  // What the page behind a link says about itself, see preview.js, or null.
  linkPreview({ url }) {
    return fetchPreview(url)
  }

  setRequests(args) {
    return this.chats.setRequests(args)
  }

  // Whether anybody can write to this person in private, and they to others.
  setTakes(args) {
    return this.chats.setTakes(args)
  }

  // Turns notifications off, until a time or for good, or on again: for the conversation with the person
  // `chat`, for a `community`, or for a `room` in it.
  setMute({ chat, community, room, on, until }) {
    const place = chat || [this.get(community).locator, room].filter(Boolean).join('/')
    return this.chats.setMute({ place, on, until })
  }

  // Whoever blocked this person, or was blocked by them, is hidden in the communities too.
  _hideBlocked() {
    const apart = this.chats.apart()
    for (const { community } of this.entries) if (community) community.hide(apart)
  }

  // Shows when a place stops being muted by itself.
  _awaitUnmute() {
    clearTimeout(this._muteTimer)
    const end = this.chats.nextUnmute()
    if (end === null || this.closed) return
    this._muteTimer = setTimeout(() => {
      this._awaitUnmute()
      this.emit('update')
    }, Math.min(Math.max(end - this.chats.now(), 0) + 1, MAX_WAIT))
  }

  // Marks as read what the window showed, in communities and in private conversations:
  // { rooms: [{ community, room, id }], mentions: [{ community, id }], chats: [{ key, id }] }. Whatever came
  // later stays new.
  async markAllRead({ rooms = [], mentions = [], chats = [] }) {
    const byCommunity = new Map()
    for (const { community, room, id } of rooms) {
      if (!byCommunity.has(community)) byCommunity.set(community, [])
      byCommunity.get(community).push({ room, id })
    }
    for (const [id, found] of byCommunity) {
      const entry = this.entries.find((e) => e.id === id)
      if (entry && entry.community) await entry.community.markAllRead({ rooms: found })
    }
    for (const { community, id } of mentions) {
      const entry = this.entries.find((e) => e.id === community)
      if (entry && entry.community) await entry.community.markMentions({ ids: [id] })
    }
    for (const { key, id } of chats) await this.chats.markRead({ key, id })
  }

  // ---- Keeping the communities in step ----

  _scheduleSync() {
    if (this.closed || this._syncTimer !== null) return
    this._syncTimer = setTimeout(() => {
      this._syncTimer = null
      this._syncNow()
    }, this.syncDelay)
  }

  // Only one runs at a time.
  _syncNow() {
    const run = (this._syncing || Promise.resolve()).then(async () => {
      if (this.closed) return
      try {
        await this._sync()
      } catch (err) {
        if (!this.closed) this.emit('error', err)
      }
    })
    this._syncing = run
    return run
  }

  // Tells the private messages who is who, and whom this device holds letters for.
  async _syncPeople() {
    await this.chats.follow()
    const world = []
    let complete = true
    for (const entry of [...this.entries]) {
      const { community, change } = entry
      if (entry.peopleAt !== change && community) {
        const people = await this._step(community, () => community.people())
        // If that did not work out, what was known before is better than nothing.
        if (people) Object.assign(entry, { people, peopleAt: change })
      }
      const gone = ['left', 'removed', 'signed-out', 'ended'].includes((await this._stateOf(entry)).status)
      if (gone) entry.people = null
      if (entry.people) world.push({ id: entry.id, ...entry.people })
      // While one is still being opened, nothing that is kept for its members may go.
      else if (!gone) complete = false
    }
    // Nothing to do if all is as it was.
    const seen = [this.account.member, !!this.account.chain, this.account.nameTime, complete, ...world.map((c) => c.id + '/' + this.entries.find((e) => e.id === c.id)?.peopleAt)].join()
    if (seen === this._seen) return
    this._seen = seen
    await this.chats.setWorld(world)
    await this.keeper.serve(world.filter((c) => c.keeping), { complete, everywhere: world })
    await this.post.refresh()
  }

  // Everything here only writes what is not there yet, so it settles after a round or two.
  async _sync() {
    await this._syncPeople()
    await this._pullForwards()

    // Lists for recovery can be old. Drop what they led to if the person is no longer in it.
    for (const entry of [...this.entries]) {
      if (!entry.listed || (await this._stateOf(entry)).status !== 'not-member') continue
      await this._change(() => this._drop(entry))
    }

    const active = await this._active()
    if (active.length === 0) return
    await this._syncRead(active)
    if (!this.account.data.joined) await this.account.save({ joined: true })

    // The name that the person chose last, on whichever device, goes to all communities.
    for (const { name, nameTime } of active) {
      if (nameTime > this.account.nameTime || !this.account.name) {
        await this.account.rename(name, nameTime)
        this._changed()
      }
    }
    // The same goes for the picture, once it has arrived.
    for (const { community, hasPicture, picture: id, pictureTime } of active) {
      if (pictureTime <= this.account.pictureTime || (hasPicture && id === null)) continue
      const picture = hasPicture ? await this._step(community, () => community.picture({ id })) : null
      if (hasPicture && picture === null) continue
      await this.account.setPicture(picture, pictureTime)
      this._changed()
    }
    for (const { bio, bioTime } of active) {
      if (bioTime <= this.account.bioTime) continue
      await this.account.setBio(bio, bioTime)
      this._changed()
    }
    for (const { community, nameTime, pictureTime, bioTime } of active) {
      const { account } = this
      if (nameTime < account.nameTime || pictureTime < account.pictureTime || bioTime < account.bioTime) {
        const { name, nameTime: ts, picture, pictureTime: time, bio } = account
        const profile = { name, ts, picture, pictureTime: time, bio, bioTime: account.bioTime }
        await this._step(community, () => community.setProfile(profile))
      }
    }

    for (const { record } of active) if (record) await this.account.learn(record)
    await this._blockLost(active)
    await this._passOnRecord(active)
    if (this.account.unsaved) await this._home()
    const { pointer } = this.account.data
    for (const { community } of active) {
      if (!pointer || community.locator !== pointer.locator) continue
      await this._step(community, () => community.setPointer(pointer))
    }

    // The list that a recovery phrase opens.
    const directory = active.map(({ key, title }) => ({ key, name: title }))
    directory.sort((a, b) => (a.key < b.key ? -1 : 1))
    // While one of the communities cannot be reached, the old list is more complete.
    let ready = 0
    for (const entry of [...this.entries]) {
      if (['ready', 'syncing'].includes((await this._stateOf(entry)).status)) ready++
    }
    if (ready === active.length) {
      for (const { community } of active) {
        await this._step(community, () => community.setDirectory(directory))
      }
    }

    // What the person's other devices passed on.
    for (const { offers } of active) {
      for (const { chain, links } of offers) {
        await this.account.trust(chain)
        for (const link of Array.isArray(links) ? links : []) await this._accept(link)
      }
    }

    // Each of the person's other devices gets proof that it is theirs, and a code for every
    // community that it is not in yet. One shared community is enough to pass that on.
    const served = new Set()
    for (const { community, others } of active) {
      for (const { key, install } of others) {
        if (served.has(install)) continue
        served.add(install)
        const links = []
        for (const a of active) {
          const code = await this._step(a.community, () => a.community.linkCodeFor(install))
          if (code) links.push({ code, name: a.title })
        }
        const body = { chain: this.account.vouch(install), links }
        await this._step(community, () => community.offer(key, body))
      }
    }
  }

  // Reads what this person's other devices have read, and tells them the same from here. While somebody
  // reads on, that is only every few seconds.
  async _syncRead(active) {
    const tell = Date.now() - this._toldRead >= TELL_READ
    for (const { community } of active) {
      const seen = this.chats.seenIn(community.locator)
      await this._step(community, () => community.takeRead(seen.flatMap((e) => e.body.rooms)))
      if (!tell) continue
      const rooms = await this._step(community, () => community.readPositions())
      if (rooms && rooms.length && (await this.chats.setSeen({ community: community.locator, rooms }))) this._toldRead = Date.now()
    }
    if (tell || this._readTimer !== null || this.closed) return
    this._readTimer = setTimeout(() => {
      this._readTimer = null
      this._scheduleSync()
    }, TELL_READ)
  }

  async _active() {
    const active = []
    for (const { id, community } of [...this.entries]) {
      const personal = community && (await this._step(community, () => community.personal()))
      if (personal) active.push({ id, community, ...personal })
    }
    return active
  }

  // Without asking, while this device still has the phrase.
  async _blockLost(active) {
    const { secret, blocking } = this.account.data
    const count = this._exposed(active).length
    if (count && (secret || blocking)) await this._block(active, unhex(secret || blocking))
    else this._setExposed(count)
    if (!blocking) return
    for (const entry of [...this.entries]) {
      if (['joining', 'syncing'].includes((await this._stateOf(entry)).status)) return
    }
    await this.account.save({ blocking: null })
  }

  // Runs one step in one community, and returns null if that did not work out. A device can be shut
  // out of a community at any moment, and a step can wait for a peer that is offline. Neither may
  // hold up the other communities, so after a while they go on without it.
  async _step(community, run) {
    if (this._busy.has(community)) return null
    this._busy.add(community)
    let late = false
    const done = run()
      .catch(async (err) => {
        if (!this.closed && !community.closed && (await community.personal())) throw err
        return null
      })
      .finally(() => {
        this._busy.delete(community)
        if (late) this._scheduleSync()
      })
    done.catch(noop)
    let timer
    const giveUp = new Promise((resolve) => {
      timer = setTimeout(() => {
        late = true
        resolve(null)
      }, STEP_TIME)
    })
    return Promise.race([done, giveUp]).finally(() => clearTimeout(timer))
  }

  // Joins a community that another of the person's devices is in.
  async _accept(link) {
    let parsed
    try {
      parsed = Community.parseLink(link.code)
    } catch {
      return
    }
    // Each code is tried once, so a community that the person gave up on here stays away.
    const used = this.account.data.used || []
    if (parsed.member !== this.account.member || used.includes(parsed.invite) || this.ended.has(parsed.locator)) return
    await this._change(async () => {
      const old = this._find(parsed.locator)
      if (old) {
        const state = await this._stateOf(old)
        if (state.purging || state.status === 'syncing') return
        const waiting = state.status === 'joining' && state.by === 'join'
        if (!waiting && !canReplace(state)) {
          // Another device's code was faster. Nor may this one bring the community back later.
          if (state.status === 'ready') await this._markUsed(parsed.invite)
          return
        }
      }
      await this._markUsed(parsed.invite)
      if (old) await this._drop(old)
      await this._add((c) => c.link({ code: link.code, label: String(link.name || '').slice(0, 64) }))
    })
  }

  _markUsed(invite) {
    return this.account.save({ used: [...(this.account.data.used || []), invite].slice(-200) })
  }

  // More communities of someone who is recovering.
  _found({ found, secret, others }) {
    return this._change(async () => {
      for (const { locator, label } of found) {
        if (this.closed || this._find(hex(locator)) || this.ended.has(hex(locator))) continue
        const id = await this._add((c) => c.recover({ locator, secret, others, label }))
        this._entry(id).listed = true
      }
    })
  }

  // ---- Communities on this device ----

  // Changes to the list happen one after another.
  _change(run) {
    const result = this._changing.then(() => {
      if (this.closed) throw new Error('The app is closing')
      return run()
    })
    this._changing = result.catch(noop)
    return result
  }

  _entry(id) {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) throw new Error('That community is no longer on this device')
    return entry
  }

  _find(locator) {
    return this.entries.find((e) => e.community && e.community.locator === locator) || null
  }

  async _add(begin) {
    const entry = newEntry(hex(randomBytes(8)))
    this.entries.push(entry)
    await this._saveList()
    try {
      await this._openEntry(entry)
      if (entry.failed) throw new Error(entry.failed)
      await begin(entry.community)
    } catch (err) {
      await this._drop(entry)
      throw err
    }
    this._changed(entry)
    return entry.id
  }

  // Erases a community from this device. `instead` takes its place at once: if it was off the list for only a
  // moment, the window would go to another one.
  async _drop(entry, instead) {
    await entry.opening
    // Whoever was ever let in anywhere stays the same person on this device, see forget. Without
    // this, someone who is banned right after joining could come back as a new person.
    const { community } = entry
    if (!this.account.data.joined && (!community || !community.local || community.local.key)) {
      await this.account.save({ joined: true })
    }
    this.leftovers.add(entry.id)
    this.entries = this.entries.flatMap((e) => (e !== entry ? [e] : instead ? [instead] : []))
    await this._saveList()
    if (entry.community) await entry.community.close()
    await this._erase(entry.id)
    this._changed()
  }

  // Windows can refuse to delete files for a moment after they were closed, for example while a virus scanner
  // reads them. The community is off the list by now, so that is no reason to stop. What is still there
  // after a few tries is erased at the next start.
  async _erase(id) {
    for (const time of [...ERASE_AGAIN, null]) {
      try {
        await fs.promises.rm(this._dirOf({ id }), { recursive: true, force: true })
        this.leftovers.delete(id)
        return await this._saveList()
      } catch {
        if (time === null) return
        await wait(time)
      }
    }
  }

  _openEntry(entry) {
    entry.opening = this._tryOpen(entry).catch((err) => {
      entry.failed = err.message
      this._changed(entry)
    })
    return entry.opening
  }

  async _tryOpen(entry) {
    const community = new Community(this._dirOf(entry), { ...this.options, account: this.account, apart: this.chats.apart() })
    community.on('update', () => this._changed(entry))
    community.on('error', (err) => this.emit('error', err))
    community.on('found', (more) => this._found(more).catch((err) => this.emit('error', err)))
    community.on('ended', (ended) => {
      this._onEnded(entry, ended).catch((err) => this.closed || this.emit('error', err))
    })
    community.once('crash', (err) => {
      entry.crashes++
      entry.community = null
      entry.opening = community.close().then(() => {
        if (this.closed || !this.entries.includes(entry)) return
        if (entry.crashes <= MAX_CRASHES) return this._openEntry(entry)
        entry.failed = err.message
      })
      this._changed(entry)
    })
    try {
      await community.open()
    } catch (err) {
      await community.close().catch(noop)
      throw err
    }
    entry.community = community
    this._hideBlocked() // it can have changed meanwhile
    this._changed(entry)
  }

  _changed(entry) {
    if (this.closed) return
    if (entry) {
      entry.change++
      entry.state = null
    }
    this.emit('update')
    this._scheduleSync()
  }

  _dirOf(entry) {
    return path.join(this.dir, 'communities', entry.id)
  }

  _listPath() {
    return path.join(this.dir, 'communities.json')
  }

  _saveList() {
    return writeJson(this._listPath(), {
      communities: this.entries.filter((e) => !e.ended).map((e) => e.id),
      leftovers: [...this.leftovers]
    })
  }
}

const newEntry = (id) => ({
  id,
  community: null,
  opening: null,
  crashes: 0,
  failed: null, // why it cannot be used
  ended: null, // what is kept of it after its owner deleted it, see ended.js
  listed: false, // whether it comes from a list for recovery
  state: null, // the last known state, until something changes
  people: null, // its members, see Community.people
  peopleAt: null, // and the change that they were up to date with
  pulledAt: null, // what its forwards in private messages were last checked against
  change: 0
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function noop() {}
