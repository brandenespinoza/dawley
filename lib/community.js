const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const Autobase = require('./history')
const BlindPairing = require('blind-pairing')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const Protomux = require('protomux')
const Wakeup = require('protomux-wakeup')
const c = require('compact-encoding')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const z32 = require('z32')
const { readJson, writeJson } = require('./account')
const Copies = require('./copies')
const Blocked = require('./blocked')
const box = require('./crypto')
const { findNote, forwardKeyOf, makeNote, onOpened, openChannel, readNote, secretOf } = require('./ended')
const identity = require('./identity')
const { checkPicture, readRef, readSound, readStill, refId, writeFile, CHUNK, MAX_FILE } = require('./pictures')
const { tagsIn, renewTags } = require('./mentions')
const { checkPreview, readPreview, linksIn } = require('./preview')
const rules = require('./rules')
const View = require('./view')

const { keys, range } = rules
const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

const CANNOT_INVITE = 'You cannot make invite codes in this community'
const MAX_TEXT = 8000
const MAX_SECTIONS = 30
const GROUPS = ['channel', 'room'] // where rooms are listed that are in no section
const MAX_BIO = 300
// What the window shows as a picture. Everything else is a file.
const PREVIEWED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_PREVIEW = 20 * 1024 * 1024
const LINK = 'link'
// Telegram's limits for polls.
const MAX_QUESTION = 300
const MAX_OPTION = 100
const MAX_DESCRIPTION = 1024
const MAX_EXPLANATION = 200
const BEFORE_NEW = 20 // how many messages that were read are shown before the first new one
const MAX_NEW = 1000 // how many messages back a room can open, at the first one that is new
const ASK_FOR_VOTES = 14 * 24 * 60 * 60 * 1000 // how long people are asked to vote in a poll without an end
const MENTION_TIME = 30 * 24 * 60 * 60 * 1000 // how long a mention waits to be seen
const MENTIONS_TOLD = 50 // how many of those that were seen this person's other devices hear of
// Where to look for mentions: in this many of the newest messages of a room or comments of a post at
// first, and later only in the last few and what is new. And under this many of a channel's posts.
const LOOK_BACK = 2000
const LOOK_AGAIN = 30
const LOOK_UNDER = 500
const MIN_POLL_TIME = 5 * 1000
const MAX_POLL_TIME = 31 * 24 * 60 * 60 * 1000
// How often to look for content that is past its room's time limit.
const ASK_AGAIN = [1000, 5000, 30000] // after a connection, when to ask for recent history again
const EXPIRE_EVERY = 60 * 60 * 1000
// Just after opening, a device is still catching up, so it looks after every change.
const CATCH_UP_TIME = 2 * 60 * 1000
// While recovering: how often to ask again, and how long to wait after hearing that the person is
// not a member, in case somebody who knows better answers.
const ASK_EVERY = 2000
const NOT_MEMBER_AFTER = 10 * 1000
// While waiting to be let in, look for members again after this long, and then twice as long each
// time. Hyperswarm looks only every 10 to 12 minutes, so somebody who joins in the seconds before
// the first member can be found would wait that long.
const LOOK_AFTER = 3 * 1000
const LOOK_EVERY = 60 * 1000
// The DHT keeps a pointer for two days, or less if the computers that hold it go offline.
const PUBLISH_EVERY = 6 * 60 * 60 * 1000
const PUBLISH_CHECK = 60 * 60 * 1000
const PUBLISH_RETRY = 60 * 1000
// How often to look on the DHT whether the owner deleted the community.
const LOOK_FOR_END = 10 * 60 * 1000
// Sooner after losing a connection, because whoever deletes the community goes away.
const LOOK_AFTER_LOSS = [1000, 5000, 30000]
const MAX_NOTES = 20
// How long a picture has to be out of use before it is erased. A device that is catching up can
// lose sight of the newest changes for a moment, and what it erases may be the only copy.
const ERASE_PICTURE_AFTER = 60 * 1000
// How many devices of the owner and admins hold private messages for the members.
const MAX_KEEPERS = 8

// Raise this when lib/rules.js changes so that existing communities can no longer be read.
const FORMAT = 7

// One community on one device: the shared log, the connections and the file store.
// It has no dependency on Electron and runs on both Bare and Node.js.
//
// The person is an Account, which all their communities on this device share. Keeping those in step
// is up to client.js.
//
// Events: 'found' with other communities of someone who recovers, 'update' when anything visible may have changed, 'error' for background failures, and
// 'crash' when the community has to be closed and opened again. 'ended' when its owner deleted it, with what
// Ended.add in ended.js needs.
module.exports = class Community extends EventEmitter {
  constructor(dir, opts = {}) {
    super()
    const { account, bootstrap, mirror = false, maintainDelay = 3000, deviceName = 'Computer' } = opts
    this.now = opts.now || Date.now
    this.dir = dir
    this.account = account
    this.deviceName = deviceName
    this.bootstrap = bootstrap
    this.mirror = mirror
    this.maintainDelay = maintainDelay
    this.outdated = false
    this.level = opts.level || rules.LEVEL
    this.updateNeeded = false // the community has newer rules than this version of the app
    this.refused = false // whether a member turned down this device's request to join
    this.local = {} // this device's own settings; never shared
    this.base = null
    this.device = null // the key of the log that this device writes to
    this.me = null // the id of the person, shared by all their devices
    this.closed = false
    this._closing = null
    this._keyring = new Map()
    this._cleared = new Set()
    this.apart = new Set(opts.apart) // people who blocked this person, or were blocked by them, see hide
    this._mentioned = new Set() // messages that mention this person
    this._looked = new Map() // room or post -> how many messages it had when they were last looked for
    this._hiddenFiles = new Set() // messages of theirs whose files were erased here
    this._mirrored = new Set() // messages whose files the always-on peer keeps
    this.copies = new Copies(dir, {
      list: () => this._allFiles(),
      settings: () => this._copySettings(),
      changed: () => this.closed || this.emit('update'),
      fail: (err) => this._fail(err),
      options: opts.copies
    })
    this._cores = new Map()
    this._asking = new Set() // connections to ask while recovering
    this.ended = null // the sealed note that says that this community was deleted
    this._notes = new Map() // notes by people who, as far as this device knows, may not delete it
    this._noteChannels = new Set()
    this._checkingNotes = false
    this._checkNotesAgain = false // something changed meanwhile
    this._notMember = null
    this._maintainTimer = null
    this._mirrorTimer = null
    this._histories = new Map() // the parts of the history that this device fetches whole
    this._refreshTimer = null
    this._lookTimer = null
    this._refreshTime = Infinity
    this._nextExpire = 0
    this._publishTimer = null
    this._publishing = false
    this._publishAgain = false
    this._published = new Map() // member -> the last pointer that this device put on the DHT
    this._started = this.now()
    this._pictureTimer = null
    this._pictures = new Map() // the pictures in use -> what points to them
    this._present = new Set() // those of them that are on this device
    this._fetching = new Map() // those that are on their way
    this._sending = new Set() // uploaded, but not in use yet
    this._uploads = Promise.resolve()
    this._saving = Promise.resolve()
  }

  async open() {
    this.local = (await readJson(this._localPath())) || {}
    this.store = new Corestore(path.join(this.dir, 'store'))
    await this.store.ready()
    await this.copies.open()

    const secret = await this.store.createKeyPair('p2p-community/box')
    this.boxKeyPair = box.boxKeyPair(secret.secretKey)
    this.files = this.store.get({ name: 'files' })
    await this.files.ready()

    this.wakeup = new Wakeup()
    this.swarm = new Hyperswarm({
      keyPair: await this.store.createKeyPair('hyperswarm'),
      bootstrap: this.bootstrap
    })
    this.swarm.on('connection', (conn) => {
      conn.on('error', noop)
      // A connection can still arrive while this closes, and the store can't take it any more.
      if (this.closed) return void conn.destroy()
      conn.on('close', () => {
        this._changed()
        this._lookForEnd(LOOK_AFTER_LOSS)
      })
      this.store.replicate(conn)
      this.wakeup.addStream(conn)
      this._openRecovery(conn)
      this._openNotes(conn)
      this._askAgain()
      this.copies.hurry()
      this._changed()
    })
    this.pairing = new BlindPairing(this.swarm)

    // A community made with other rules can't be read, only erased. See FORMAT.
    this.outdated = !!(this.local.key || this.local.joining) && this.local.format !== FORMAT
    if (this.outdated) return

    if (this.local.key) await this._openBase(unhex(this.local.key), unhex(this.local.encryptionKey))
    else if (this.local.joining) this._startJoining()
  }

  close() {
    if (this._closing === null) this._closing = this._close()
    return this._closing
  }

  async _close() {
    this.closed = true
    clearTimeout(this._maintainTimer)
    clearTimeout(this._mirrorTimer)
    clearTimeout(this._pictureTimer)
    clearTimeout(this._refreshTimer)
    clearTimeout(this._lookTimer)
    clearTimeout(this._catchUpTimer)
    clearTimeout(this._askAgainTimer)
    clearTimeout(this._publishTimer)
    clearTimeout(this._endTimer)
    clearInterval(this._askTimer)
    clearTimeout(this._notMemberTimer)
    if (this.candidate) await this.candidate.close().catch(noop)
    await this.copies.close()
    if (this.pairingMember) await this.pairingMember.close().catch(noop)
    await this.pairing.close()
    await this.swarm.destroy()
    if (this.base) await this.base.close()
    await this.store.close()
    await this._saving
  }

  // Work that is still going on while this closes fails, because its storage is gone. That is no
  // news to anybody.
  _fail(err) {
    if (!this.closed) this.emit('error', err)
  }

  // ---- Starting and joining ----

  async create({ community }) {
    community = clean(community, 64, 'Enter a community name')
    this._checkNew()
    if (!this.account.chain) throw new Error(NOT_VOUCHED)
    await this._openBase(null, null)
    const id = box.randomId()
    const key = box.randomBytes(box.KEY)
    const boxKey = hex(this.boxKeyPair.publicKey)
    const op = {
      t: 'init',
      member: this.account.member,
      key: this.device,
      install: this.account.install,
      boxKey,
      files: hex(this.files.key),
      chain: this.account.chain,
      epoch: { id, grants: { [this.device]: box.wrapKey(key, boxKey) } },
      box: box.seal({ name: community }, key),
      profile: box.seal({ name: this.account.name }, key),
      label: box.seal({ name: this.deviceName }, key),
      ts: this.now()
    }
    op.proof = this.account.sign(rules.devicePayload(op))
    await this._append(op)
    await this._save({ key: hex(this.base.key), encryptionKey: hex(this.base.encryptionKey) })
    this._changed()
  }

  // Joins as a new member.
  async join({ invite }) {
    const { code, locator } = parseInvite(invite)
    if (!this.account.chain) throw new Error(NOT_VOUCHED)
    await this._beginJoining({ t: 'join', invite: code, locator, name: this.account.name })
  }

  // Joins as another device of a person who is already a member. `label` is the community's name,
  // if it is known.
  async link({ code, label }) {
    const { member, invite, locator } = parseLink(code)
    await this._beginJoining({ t: 'link', invite, member, locator, label })
  }

  // Joins as another device of a person, using only their recovery phrase.
  async recover({ locator, secret, others, label }) {
    await this._beginJoining({
      t: 'recover',
      locator: hex(locator),
      secret: hex(secret),
      others: !!others,
      label
    })
  }

  // A short public name for the community, which is known before this device has joined it.
  get locator() {
    if (this.base) return hex(identity.locatorOf(this.base.discoveryKey))
    return this.local.joining ? this.local.joining.locator : null
  }

  _checkNew() {
    if (this.base || this.local.joining) throw new Error('This device already has a community')
  }

  async _beginJoining(joining) {
    this._checkNew()
    await this._save({ joining })
    this._startJoining()
    this._changed()
  }

  _startJoining() {
    const { t, invite, locator } = this.local.joining
    this._lookAgain(LOOK_AFTER)
    if (t !== 'recover') return void this._pair(BlindPairing.decodeInvite(z32.decode(invite)))
    // A phrase says who the person is, but only members can say where the community is. Ask them.
    this.swarm.join(identity.recoveryTopic(unhex(locator)), { server: false, client: true })
    this._askTimer = setInterval(() => {
      for (const ask of this._asking) ask()
    }, ASK_EVERY)
  }

  _lookAgain(delay) {
    clearTimeout(this._lookTimer)
    this._lookTimer = setTimeout(async () => {
      const { joining } = this.local
      if (this.closed || !joining || this.refused) return
      const topics = this.candidate ? [this.candidate.discoveryKey] : []
      if (joining.locator) topics.push(identity.recoveryTopic(unhex(joining.locator)))
      for (const topic of topics) {
        const discovery = this.swarm.status(topic)
        if (discovery) await discovery.refresh().catch(noop)
      }
      if (!this.closed && this.local.joining) this._lookAgain(Math.min(delay * 2, LOOK_EVERY))
    }, delay)
  }

  // Someone who knows the community's locator, from a phrase, asks where the community is, and
  // gets the list of their other communities. Only their phrase opens that list, and they still
  // have to prove who they are before they are let in.
  _openRecovery(conn) {
    if (this.locator === null) return
    const channel = Protomux.from(conn).createChannel({
      protocol: 'p2p-community/recovery',
      id: identity.recoveryChannel(unhex(this.locator)),
      messages: [
        {
          encoding: c.fixed32,
          onmessage: (member) =>
            this._recoveryOf(hex(member))
              .then((answer) => answer && !channel.closed && channel.messages[1].send(answer))
              .catch(noop)
        },
        {
          encoding: c.json,
          onmessage: (answer) => this._answered(answer).catch((err) => this._fail(err))
        }
      ],
      onopen: () => {
        if (!this._isRecovering()) return
        this._asking.add(ask)
        ask()
      },
      onclose: () => this._asking.delete(ask)
    })
    const ask = () => {
      if (!this._isRecovering()) return
      const { publicKey } = identity.keyPairOf(unhex(this.local.joining.secret))
      channel.messages[0].send(publicKey)
    }
    if (channel) channel.open()
  }

  _isRecovering() {
    const { joining } = this.local
    return !this.closed && !this.base && !this.candidate && !!joining && joining.t === 'recover'
  }

  async _recoveryOf(key) {
    if (this.closed || !this.base) return null
    const member = await this._get(keys.member(key))
    if (member === null) return null
    const lists = (await this._list(keys.directory(key, ''))).map((d) => d.box)
    return { key: hex(this.base.discoveryKey), active: member.status === 'active', lists }
  }

  // Any member can write anything in an answer, but only the person's own devices know enough to
  // point to a community of theirs.
  async _answered(answer) {
    if (!this._isRecovering() || !isObject(answer) || !isKey(answer.key)) return
    const { joining } = this.local
    const discoveryKey = unhex(answer.key)
    if (hex(identity.locatorOf(discoveryKey)) !== joining.locator) return
    const secret = unhex(joining.secret)
    const found = []
    for (const list of Array.isArray(answer.lists) ? answer.lists : []) {
      const entries = identity.openWithPhrase(list, secret)
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (isObject(entry) && isKey(entry.key)) {
          found.push({ locator: identity.locatorOf(unhex(entry.key)), label: asText(entry.name, 64) })
        }
      }
    }
    if (found.length) this.emit('found', { found, secret, others: joining.others })
    if (answer.active) return this._pair({ discoveryKey, seed: identity.seedOf(secret) })
    if (this._notMember !== null) return
    this._notMember = false
    this._notMemberTimer = setTimeout(() => {
      this._notMember = this._isRecovering()
      this._changed()
    }, NOT_MEMBER_AFTER)
  }

  async _pair(invite) {
    const joining = this.local.joining
    try {
      const core = Autobase.getLocalCore(this.store)
      await core.ready()
      const key = hex(core.key)
      await core.close()

      const signer = crypto.keyPair(invite.seed)
      const request = {
        t: joining.t,
        member: this.account.member,
        key,
        install: this.account.install,
        boxKey: hex(this.boxKeyPair.publicKey),
        files: hex(this.files.key),
        others: !!joining.others
      }
      if (joining.t !== 'recover') request.invite = hex(inviteId(signer.publicKey))
      const payload = rules.devicePayload(request)
      request.sig = hex(crypto.sign(payload, signer.secretKey))
      request.proof = this.account.sign(payload)
      if (joining.t === 'join') request.chain = this.account.chain
      request.name = joining.name
      request.label = this.deviceName

      if (this.closed || this.candidate || this.local.joining !== joining) return
      this.candidate = this.pairing.addCandidate({
        invite,
        userData: b4a.from(JSON.stringify(request)),
        onadd: async (result) => {
          await this._openBase(result.key, result.encryptionKey)
          await this._save({
            key: hex(result.key),
            encryptionKey: hex(result.encryptionKey),
            joining: null
          })
          clearInterval(this._askTimer)
          this._changed()
        }
      })
      this.candidate.on('error', (err) => this._fail(err))
      this.candidate.request.on('rejected', () => {
        this.refused = true
        this._changed()
      })
    } catch (err) {
      this._fail(err)
    }
  }

  // Any online member can let in someone who holds a valid invite, code or phrase. The rules
  // check the signatures again on every peer, so this does not rely on trusting the member.
  async _admit(candidate) {
    const id = hex(candidate.inviteId)
    const invite = await this._get(keys.invite(id))
    let kind = 'join'
    let publicKey = null
    if (invite) {
      kind = invite.link ? 'link' : 'join'
      publicKey = invite.publicKey
    } else {
      const members = await this._members()
      const member = members.find((m) => hex(inviteId(unhex(m.key))) === id)
      if (!member) return
      if (member.status !== 'active') return
      kind = 'recover'
      publicKey = member.key
    }
    candidate.open(unhex(publicKey))
    const req = JSON.parse(b4a.toString(candidate.userData))
    if (req.t !== kind || !/^[0-9a-f]{64}$/.test(req.key)) return candidate.deny()

    if (kind === 'join') {
      const proven = rules.signedBy({ ...req, invite: id }, req.proof, req.install)
      if (!proven || !rules.chainOk(req.chain, req.member, req.install)) return candidate.deny()
      const former = await this._get(keys.member(req.member))
      if (former && former.status === 'removed') return candidate.deny()
      // Nor is a device that the person signed out, here or for good, or one that it vouched for.
      if (former && former.signedOut.includes(req.install)) return candidate.deny()
      if (await this._isBlocked(req.member, req.chain.map((link) => link.install))) return candidate.deny()
    }
    if ((await this._get(keys.device(req.key))) === null) {
      const { epoch } = await this._meta()
      const key = await this._key(epoch)
      if (key === null) return
      const grants = {}
      for (const id of await this._epochIds()) {
        const old = await this._key(id)
        if (old) grants[id] = box.wrapKey(old, req.boxKey)
      }
      const sealName = (name, max) => ({
        epoch,
        box: box.seal({ name: clean(name, max, 'A name is required') }, key)
      })
      const { member, key: device, install, boxKey, files, sig, proof } = req
      const op = { t: kind, member, key: device, install, boxKey, files, sig, proof, grants, ts: this.now() }
      op.label = sealName(req.label, 48)
      if (kind !== 'recover') op.invite = id
      else op.others = !!req.others
      if (kind === 'join') {
        op.chain = req.chain
        op.profile = sealName(req.name, 48)
      }
      await this._append(op)
    }
    const added = await this._get(keys.device(req.key))
    if (!added || added.status !== 'active') return candidate.deny()
    candidate.confirm({ key: this.base.key, encryptionKey: this.base.encryptionKey })
  }

  async _isBlocked(member, installs) {
    const known = await this._get(keys.pointer(member))
    if (known && identity.blockedIn(known, installs).length) return true
    return (await new Blocked().among(this.swarm.dht, member, installs)).length > 0
  }

  // This person's newest record, from the network.
  lookUpRecord() {
    return new Blocked().look(this.swarm.dht, this.me)
  }

  async _openBase(key, encryptionKey) {
    const base = new Autobase(this.store, key, {
      encrypt: true,
      encryptionKey,
      wakeup: this.wakeup,
      valueEncoding: 'binary',
      ackInterval: 1000,
      open: (store) => new View(store.get('view')),
      apply: (nodes, view, host) => rules.apply(nodes, view, host, this.level)
    })
    // See LEVEL in rules.js. Nothing is lost: an updated app goes on from here.
    base.on('interrupt', () => {
      this.updateNeeded = true
      this.emit('update')
    })
    base.on('error', (err) => {
      this._fail(err)
      // Autobase closes itself after an error that it cannot get past. Opening again can.
      if (base.closing && !this.closed) this.emit('crash', err)
    })
    await base.ready()
    this.base = base
    this.device = hex(base.local.key)
    await this._self()
    base.on('update', () => this._changed())
    base.on('writable', () => this._changed())

    this.swarm.join(base.discoveryKey)
    this.swarm.join(identity.recoveryTopic(identity.locatorOf(base.discoveryKey)), {
      server: true,
      client: false
    })
    this.pairingMember = this.pairing.addMember({
      discoveryKey: base.discoveryKey,
      onadd: (candidate) => this._admit(candidate).catch((err) => this._fail(err))
    })
    for (const conn of this.swarm.connections) this._openNotes(conn)
    this._lookForEnd([0])
    this._catchUp()
    this._changed()
  }

  // Peers announce recent history once, when they connect, and Autobase sometimes misses that. Without
  // asking again, what somebody wrote before the last restart would stay away until they write more.
  _askAgain() {
    clearTimeout(this._askAgainTimer)
    const ask = (waits) => {
      if (this.closed || !waits.length) return
      this._askAgainTimer = setTimeout(() => {
        if (this.closed) return
        if (this.base && this.base.wakeupSession) this.base.wakeupSession.broadcastLookup({})
        ask(waits.slice(1))
      }, waits[0])
    }
    ask(ASK_AGAIN)
  }

  // Peers announce recent history once, when they connect, and Autobase drops an announcement
  // that comes at a bad moment. A new device keeps asking until it sees that it was let in.
  _catchUp() {
    const ask = async () => {
      const me = await this._self().catch(noop)
      if (this.closed || me) return
      if (this.base.wakeupSession) this.base.wakeupSession.broadcastLookup({})
      this._catchUpTimer = setTimeout(ask, 1000)
    }
    this._catchUpTimer = setTimeout(ask, 1000)
  }

  // Someone new gets only what is looked at, so without a connection they could not even write, and
  // old messages would be gone once everybody who has them is. So every device fetches all of it. The
  // history moves to another core when another device starts to settle it.
  _keepHistory() {
    for (const { name, core } of this.base._viewStore.getViews()) {
      const last = this._histories.get(name)
      if (!core || (last && last.core === core)) continue
      if (last) last.range.destroy()
      this._histories.set(name, { core, range: core.download({ start: 0, end: -1 }) })
    }
  }

  _changed() {
    if (this.closed || this.updateNeeded) return
    this.emit('update')
    if (!this.base) return
    if (this._notes.size) this._checkNotes()
    this._keepHistory()
    // The always-on peer fetches files at once, because their sender may be about to go offline.
    if (!this._mirrorTimer) {
      this._mirrorTimer = setTimeout(() => {
        this._mirrorTimer = null
        if (!this.mirror) return void this.copies.update()
        this._mirrorFiles().catch((err) => this._fail(err))
      }, this.mirror ? 50 : 1000)
    }
    if (!this._pictureTimer) {
      this._pictureTimer = setTimeout(() => {
        this._picturesAgain = false
        this._keepPictures()
          .catch((err) => this._fail(err))
          .then(() => {
            this._pictureTimer = null
            if (this._picturesAgain) this._changed()
          })
      }, 50)
    } else this._picturesAgain = true
    // A change during housekeeping, which may be its own, is looked at in another round.
    this._maintainAgain = true
    if (!this._maintainTimer) this._scheduleMaintenance()
  }

  _scheduleMaintenance() {
    // A random delay keeps several moderators from all doing the same housekeeping at once.
    const delay = this.maintainDelay * (0.3 + Math.random())
    this._maintainTimer = setTimeout(() => {
      this._maintainAgain = false
      this._maintaining = this._maintain()
        .catch((err) => this._fail(err))
        .then(() => {
          this._maintainTimer = null
          if (this._maintainAgain && !this.closed) this._scheduleMaintenance()
        })
    }, delay)
  }

  // Housekeeping: settle history if no owner's device does, replace a community key that a former
  // device holds, pass keys to devices that miss one, delete what is past its room's time limit,
  // and erase the files of deleted messages.
  async _maintain() {
    const me = await this._self()
    if (me && me.active && me.role === 'owner') {
      await this._settle(me)
      if (rules.levelOf(await this._meta()) < this.level) await this._append({ t: 'level', level: this.level })
    }
    if (me && me.active && rules.canModerate(me)) {
      const meta = await this._meta()
      if (meta.rotate) await this._append({ t: 'rotate', next: await this._nextEpoch() })
      const epochs = await this._epochIds()
      for (const device of await this._devices()) {
        if (device.status !== 'active' || device.grants >= epochs.length) continue
        for (const epoch of epochs) {
          if ((await this._get(keys.grant(device.key, epoch))) !== null) continue
          const key = await this._key(epoch)
          if (key) {
            const sealed = box.wrapKey(key, device.boxKey)
            await this._append({ t: 'grant', key: device.key, epoch, sealed })
          }
        }
      }
    }

    if (this.now() >= this._nextExpire) await this._expire(me)
    this._publish()

    // What this person reported does not stay on their device.
    for (const { id, key } of await this._reports()) {
      const files = key === this.me && (await this._get(keys.file(id)))
      if (files && !(await this._hasOthers(id, files))) await this._clearFiles(id, files)
    }
    await this._eraseHidden()
    for await (const { key, value } of this.base.view.createReadStream(range('gone/'))) {
      await this._clearFiles(key.slice('gone/'.length), value)
    }
  }

  // Puts the members' pointers on the DHT and keeps them there, so that a phrase still leads here
  // after its owner has lost every device, even if they left since: it may be the only way to the
  // list of their other communities. It runs beside the other housekeeping, because the DHT
  // can be slow.
  async _publish() {
    this._publishAgain = this._publishing
    if (this._publishing || this.closed) return
    this._publishing = true
    clearTimeout(this._publishTimer)
    let next = PUBLISH_CHECK
    try {
      for (const { key: member, seq, value, sig } of await this._list('pointer/')) {
        if (this.closed) return
        const last = this._published.get(member)
        const recent = last && Date.now() - last.time < PUBLISH_EVERY
        if (recent && last.seq >= seq) continue
        try {
          await this.swarm.dht.mutablePut({ publicKey: unhex(member) }, b4a.from(value), {
            seq,
            signMutable: () => unhex(sig)
          })
        } catch (err) {
          // The DHT refuses an old one if the person has made a newer one in another community.
          const newest = await new Blocked().look(this.swarm.dht, member)
          if (newest === null || newest.seq < seq) throw err
        }
        this._published.set(member, { seq, time: Date.now() })
      }
    } catch {
      next = PUBLISH_RETRY // most likely offline
    } finally {
      this._publishing = false
      if (this._publishAgain) next = Math.min(next, 1000)
      if (!this.closed) this._publishTimer = setTimeout(() => this._publish(), next)
    }
  }

  // Every device erases expired files by itself. An admin's device also deletes the messages.
  async _expire(me) {
    const next = this.now() + EXPIRE_EVERY
    if (this.now() - this._started > CATCH_UP_TIME) this._nextExpire = next
    for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
      const id = key.slice('file/'.length)
      const msg = await this._stored(id)
      if (msg && (await this._isExpired(msg)) && !(await this._hasOthers(id, value))) await this._clearFiles(id, value)
    }
    let limited = false
    for (const room of await this._list('room/')) {
      if (room.deleted || !room.keep) continue
      limited = true
      if (!me || !me.active || !rules.canRunRooms(me)) continue
      const now = Math.min(this.now(), await rules.newest(this.base.view, room))
      if (await this._hasOlder(room, now - rules.keepTime(room.keep))) {
        await this._append({ t: 'expire', id: room.id, ts: this.now() })
      }
    }
    if (limited) this._refreshAt(next)
  }

  async _hasOlder(room, before) {
    const opts = range('msg/' + room.id + '/')
    for await (const { value } of this.base.view.createReadStream(opts)) {
      if (value.ts < before) return true
    }
    return false
  }

  // Whether another message with the same files still needs them here: a forward, or what was forwarded.
  // This person's own files stay, because no one else may have them.
  async _hasOthers(id, { files }) {
    const msg = files.length ? await this._stored(id) : null
    if (msg === null) return false
    const origin = rules.originOf(msg)
    for (const other of [origin, ...(await rules.listForwards(this.base.view, origin))]) {
      if (other === id || (await this._get(keys.file(other))) === null) continue
      const known = await this._stored(other)
      if (known && !(await this._isExpired(known)) && (known.from === this.me || (await this._isShown(known)))) return true
    }
    return false
  }

  async _clearFiles(id, { device, files, origin }, done = this._cleared) {
    if (done.has(id)) return
    const msg = await this._stored(id)
    this.copies.forget(origin || (msg ? rules.originOf(msg) : id)) // see _allFiles
    const core = await this._filesOf(device)
    for (const f of files) if (core) await core.clear(f.start, f.start + f.count)
    done.add(id)
  }

  // Leaves out everything by these people, and erases their files on this device. That is only for
  // this person, so nothing about it goes into the community. The text stays in the history, which
  // has to be complete on every device, so whoever is let through again has their messages back.
  hide(people) {
    if (people.size === this.apart.size && [...people].every((key) => this.apart.has(key))) return
    this.apart = new Set(people)
    this._changed()
  }

  // Mods, admins and the owner have to see what goes on, and be seen. So for them it makes no
  // difference here, from when they get such a role and for as long as they have it.
  async _hides(key) {
    if (!this.apart.has(key)) return false
    const runs = (m) => m !== null && m.status === 'active' && rules.canModerate(m)
    return !runs(await this._get(keys.member(this.me))) && !runs(await this._get(keys.member(key)))
  }

  // Everybody who is hidden here.
  async _hiding() {
    const out = new Set()
    for (const key of this.apart) if (await this._hides(key)) out.add(key)
    return out
  }

  async _eraseHidden() {
    if (this.apart.size === 0 && this._hiddenFiles.size === 0) return
    for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
      const id = key.slice('file/'.length)
      const msg = await this._stored(id)
      if (msg && (await this._isByHidden(msg)) && !(await this._hasOthers(id, value))) await this._clearFiles(id, value, this._hiddenFiles)
      else if (this._hiddenFiles.delete(id)) this.copies.allow(rules.originOf(msg || { id }))
    }
  }

  // Keeps the job of settling history with one of the owner's devices, see rules.js.
  async _settle(me) {
    const { system } = this.base
    if (!system) return // it is moving to another core, and this is called again after that
    const settlers = system.indexers.map((i) => hex(i.key))
    if (this.base.isIndexer) {
      for (const key of settlers) {
        if (key !== this.device) await this._append({ t: 'retire', key })
      }
      return
    }
    if (settlers.some((key) => me.devices.includes(key))) return
    // A device that was shut out is lost or gone, so it would never hand the job over.
    const current = await this._get(keys.device(settlers[0]))
    if (current.status === 'active') await this._append({ t: 'settle' })
  }

  // Fetches the pictures that are in use, and erases the ones that no longer are.
  async _keepPictures() {
    const me = await this._self()
    if (!me || !me.active) return
    const { used, complete, hidden } = await this._usedPictures()
    this._pictures = used
    const known = this.local.pictures || (this.local.pictures = {})
    let changed = false
    let news = false
    for (const [id, { device, start, count }] of used) {
      if (!known[id] || known[id].unused) {
        known[id] = { device, start, count }
        changed = true
      }
      if (this._present.has(id) || this._fetching.has(id)) continue
      const core = await this._filesOf(device)
      if (await core.has(start, start + count)) {
        this._present.add(id)
        news = true
        continue
      }
      const download = core.download({ start, end: start + count })
      this._fetching.set(id, download)
      download
        .done()
        .catch(noop)
        .then(() => {
          if (this._fetching.get(id) !== download) return
          this._fetching.delete(id)
          this._changed()
        })
    }
    for (const [id, { device, start, count, unused }] of Object.entries(known)) {
      // Without the key to what is new here, it is not certain what is in use.
      if (used.has(id) || this._sending.has(id) || !complete) continue
      if (!unused) {
        known[id].unused = this.now()
        this._present.delete(id)
        if (this._fetching.has(id)) this._fetching.get(id).destroy()
        this._fetching.delete(id)
        changed = true
      }
      const time = hidden.has(id) ? 0 : known[id].unused + ERASE_PICTURE_AFTER
      if (this.now() < time) {
        this._refreshAt(time)
        continue
      }
      const core = await this._filesOf(device)
      if (core) await core.clear(start, start + count)
      delete known[id]
      changed = true
    }
    if (changed) await this._save({ pictures: known })
    if (news) this._changed()
  }

  // The community's icon and the pictures of its members. Those of people who left or were
  // removed are not in use, nor are those of people who are hidden, see hide, which are in `hidden`.
  async _usedPictures() {
    const used = new Map()
    const hidden = new Set()
    const info = await this._info()
    let complete = info !== null && info.complete
    const add = (ref) => ref && used.set(refId(ref), ref)
    add(iconOf(info))
    add(bannerOf(info))
    for (const member of await this._members()) {
      if (member.status !== 'active') continue
      const profile = await this._open(member.profile)
      if (profile === null) complete = false
      const ref = await this._pictureOf(member, profile)
      if (!(await this._hides(member.key))) add(ref)
      else if (ref) hidden.add(refId(ref))
    }
    // A device that is not known here cannot be asked for anything.
    for (const [id, { device }] of used) {
      if ((await this._get(keys.device(device))) === null) used.delete(id)
    }
    return { used, complete, hidden }
  }

  // What points to a member's picture, unless it was removed by a mod, an admin or the owner.
  async _pictureOf(member, profile) {
    const gone = pictureTimeOf(profile) <= (member.noPicture || 0)
    return gone ? null : this._ownRef(member.key, profile)
  }

  // What a member's profile points to. It has to come from one of their own devices. Otherwise
  // someone could point to a file of somebody else, and make everyone erase it.
  async _ownRef(key, profile) {
    const ref = isObject(profile) ? readRef(profile.picture) : null
    const device = ref && (await this._get(keys.device(ref.device)))
    return device && device.member === key ? ref : null
  }

  async _isPictureRemoved(me) {
    const profile = await this._open(me.profile)
    if ((await this._pictureOf({ ...me, key: this.me }, profile)) !== null) return false
    return isObject(profile) && readRef(profile.picture) !== null
  }

  async _isBioRemoved(me) {
    const profile = await this._open(me.profile)
    return bioOf({}, profile) !== '' && bioOf(me, profile) === ''
  }

  // The id of a picture, once it can be shown.
  _shown(ref) {
    const id = ref && refId(ref)
    return this._present.has(id) ? id : null
  }

  // Uploads a picture, and passes what points to it to `use`, which puts it to use.
  async _withPicture(picture, use) {
    if (picture === null) return use(null)
    const data = b4a.from(picture.data, 'base64')
    const { start, count, size, key } = await this._queued(() =>
      this._store(data.byteLength, (buf, at) => data.copy(buf, 0, at, at + buf.byteLength))
    )
    const ref = { device: this.device, start, count, size, key, type: picture.type }
    const id = refId(ref)
    // If this goes wrong from here on, the picture is erased like one that is out of use.
    this._sending.add(id)
    try {
      const known = this.local.pictures || (this.local.pictures = {})
      known[id] = { device: ref.device, start, count }
      await this._save({ pictures: known })
      this._present.add(id)
      return await use(ref)
    } finally {
      this._sending.delete(id)
      this._changed()
    }
  }

  // The bytes of a picture that is in use.
  async picture({ id }) {
    // One that was just put to use is not in `_pictures` yet.
    const file = this._pictures.get(id) || (await this._usedPictures()).used.get(id)
    if (!file) throw new Error('That picture is no longer there')
    return this._readAll({ file, core: await this._filesOf(file.device) })
  }

  // Only the always-on peer does this, which keeps everything.
  async _mirrorFiles() {
    for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
      if (this._mirrored.has(key)) continue
      const msg = await this._stored(key.slice('file/'.length))
      if (msg && (await this._isByHidden(msg))) continue
      this._mirrored.add(key)
      if (!msg || (await this._isExpired(msg)) || (await this._isReported(msg))) continue
      const core = await this._filesOf(value.device)
      for (const f of value.files) core.download({ start: f.start, end: f.start + f.count })
    }
  }

  // All files that people posted, see copies.js.
  async _allFiles() {
    const out = []
    const known = new Map() // a message and its forwards have the same files, which count once
    const me = await this._self()
    if (!me || !me.active) return out
    for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
      const msg = await this._stored(key.slice('file/'.length))
      if (!msg || (await this._isByHidden(msg)) || (await this._isExpired(msg)) || (await this._isReported(msg))) continue
      const id = rules.originOf(msg)
      const same = known.get(id)
      if (same) {
        same.mine = same.mine || msg.from === this.me
        same.ts = Math.max(same.ts, msg.ts)
        continue
      }
      const core = await this._filesOf(value.device)
      if (!core) continue
      const body = await this._bodyOf(msg)
      const hasStill = (i) => !!body && !!body.files[i] && readStill(body.files[i].still) !== null
      const ownFiles = previewFile(msg, body) ? value.files.slice(0, -1) : value.files
      const ranges = ownFiles.map((f, i) => ({ start: f.start, end: f.start + f.count - (hasStill(i) ? 1 : 0) }))
      const files = {
        id,
        mine: msg.from === this.me,
        own: value.device === this.device,
        core,
        ts: msg.ts,
        size: ranges.reduce((n, { start, end }) => n + (end - start) * CHUNK, 0),
        ranges,
        stills: [
          ...ranges.filter((_, i) => hasStill(i)).map(({ end }) => ({ start: end, end: end + 1 })),
          ...value.files.slice(ownFiles.length).map(({ start }) => ({ start, end: start + 1 }))
        ]
      }
      known.set(id, files)
      out.push(files)
    }
    return out
  }

  _copySettings() {
    const { copyOn = false, copyMax = Copies.DEFAULT_MAX, copySeen } = this.local
    return { on: copyOn, max: copyMax, seen: copySeen }
  }

  // Whether this device keeps copies of files for the others, and how many bytes all files of the
  // community may take here, or null for no limit. The other members are not told.
  async setCopies({ on, max = this._copySettings().max }) {
    await this._save({ copyOn: !!on, copyMax: Copies.checkMax(max) })
    this.copies.hurry()
    await this.copies.update()
    this._changed()
  }

  // The person knows that not everything fits. They hear of it again after they change the limit.
  async seenCopiesFull() {
    await this._save({ copySeen: this._copySettings().max })
    this.emit('update')
  }

  // Who is here, as chats.js needs it, or null for someone who is not a member. The devices of the
  // owner and admins hold private messages for the others while the app runs there. Everyone has to
  // pick the same ones.
  async people() {
    if (this.closed || !this.base || this.updateNeeded) return null
    const me = await this._self()
    if (!me || !me.active) return null
    const info = await this._info()
    const members = new Map()
    const ranks = new Map()
    for (const m of await this._members()) {
      if (m.status === 'active' && rules.canRunRooms(m)) ranks.set(m.key, m.role === 'owner' ? 0 : 1)
      const profile = await this._open(m.profile)
      const hides = await this._hides(m.key)
      members.set(m.key, {
        name: await this._nameOf(m),
        picture: hides ? null : this._shown(await this._pictureOf(m, profile)),
        bio: hides ? '' : bioOf(m, profile),
        bioTime: bioTimeOf(profile),
        active: m.status === 'active',
        runs: rules.canModerate(m)
      })
    }
    const devices = (await this._devices()).map(({ install, member, status }) => ({
      install,
      member,
      active: status === 'active',
      signedOut: status === 'signed-out'
    }))
    const keepers = devices
      .filter((d) => d.active && ranks.has(d.member))
      .sort((a, b) => ranks.get(a.member) - ranks.get(b.member) || (a.install < b.install ? -1 : 1))
      .slice(0, MAX_KEEPERS)
      .map((d) => d.install)
    const { install } = this.account
    return {
      locator: this.locator,
      forwardKey: this.forwardKey,
      title: info ? info.name : 'Community',
      members,
      devices,
      keepers: keepers.filter((k) => k !== install),
      keeping: keepers.includes(install)
    }
  }

  // ---- Reading ----

  async state() {
    if (this.outdated) return { status: 'outdated', peers: 0 }
    if (this.updateNeeded) return { status: 'update-needed', peers: 0 }
    if (!this.base) {
      const { joining } = this.local
      if (!joining) return { status: 'new', peers: this._peers() }
      return {
        status: this._notMember ? 'not-member' : this.refused ? 'refused' : 'joining',
        by: joining.t,
        community: joining.label,
        peers: this._peers()
      }
    }
    const meta = await this._meta()
    if (meta && rules.levelOf(meta) > this.level) return { status: 'update-needed', peers: this._peers() }
    const me = await this._self()
    if (!me) return { status: 'syncing', peers: this._peers() }
    const info = await this._info()
    if (!me.active) {
      return {
        status: me.deviceStatus,
        community: info ? info.name : undefined,
        peers: this._peers(),
        purging: await this._isPurging()
      }
    }

    const members = []
    const bans = []
    for (const m of await this._members()) {
      if (m.status === 'removed') bans.push(m)
      if (m.status !== 'active' || (await this._hides(m.key))) continue
      const profile = await this._open(m.profile)
      const picture = await this._pictureOf(m, profile)
      const bio = bioOf(m, profile)
      members.push({
        key: m.key,
        name: await this._nameOf(m),
        picture: this._shown(picture),
        bio,
        // One removal covers both, see removePicture.
        canRemovePicture: (picture !== null || bio !== '') && m.key !== this.me && rules.canRemovePicture(me, m),
        role: m.role,
        joined: m.ts,
        canRemove: m.key !== this.me && rules.canRemove(me, m)
      })
    }

    const devices = []
    for (const key of me.devices) {
      const device = await this._get(keys.device(key))
      const label = await this._open(device.label)
      devices.push({
        key,
        install: device.install,
        name: label ? label.name : 'Unknown device',
        added: device.ts,
        current: key === this.device
      })
    }

    const rooms = []
    const sections = info ? info.sections : []
    for await (const { value: room } of this.base.view.createReadStream(range('room/'))) {
      if (room.deleted) continue
      const details = (await this._open(room)) || {}
      const { last, unread } = await this._activity(room)
      rooms.push({
        id: room.id,
        kind: room.kind,
        name: details.name || 'Locked',
        about: details.about || '',
        section: sections.some((s) => s.id === details.section) ? details.section : null,
        comments: room.comments,
        keep: room.keep,
        created: room.ts,
        ts: last ? last.ts : room.ts,
        last,
        unread,
        canPost: rules.canPost(me, room),
        canPin: room.kind === 'channel' ? rules.canRunRooms(me) : rules.canModerate(me),
        pin: room.pin ? await this.message(room.pin) : null
      })
    }
    rooms.sort((a, b) => b.ts - a.ts)
    placeRooms(rooms, info ? info.rooms : [])

    return {
      // Not `writable`, see _append.
      status: 'ready',
      peers: this._peers(),
      community: info ? info.name : 'Community',
      icon: this._shown(iconOf(info)),
      hasIcon: iconOf(info) !== null,
      banner: this._shown(bannerOf(info)),
      hasBanner: bannerOf(info) !== null,
      sections,
      groups: info ? info.groups : GROUPS,
      // Whether a mod, an admin or the owner removed the picture that this person has now.
      pictureRemoved: await this._isPictureRemoved(me),
      bioRemoved: await this._isBioRemoved(me),
      me: { key: this.me, name: await this._nameOf(me), role: me.role },
      canRunRooms: rules.canRunRooms(me),
      canModerate: rules.canModerate(me),
      isOwner: me.role === 'owner',
      copies: this.copies.state(),
      locked: (await this._key(meta.epoch)) === null,
      members,
      // The ban list, or null for people who may not see it.
      bans: rules.canRunRooms(me) ? await Promise.all(bans.map((m) => this._viewBan(m))) : null,
      // Open reports that this person can act on, or null for people who don't get any.
      reports: rules.canModerate(me) ? await this._openReports(me) : null,
      // The invites that this person manages, or null for people who may not invite.
      invites: rules.canInvite(me, meta) ? await this._ownInvites() : null,
      // Whether admins, and mods and members ("user"), can make invite codes.
      inviteSettings: { admin: meta.invites.admin.on, user: meta.invites.user.on },
      devices,
      votes: await this._votesToMe(),
      openPolls: await this._openPolls(),
      mentions: await this._mentions(),
      rooms
    }
  }

  async _viewBan({ key, profile, ban }) {
    const by = await this._nameOf(await this._get(keys.member(ban.by)))
    return { key, name: await this._nameOf({ profile }), by, role: ban.role, ts: ban.ts }
  }

  // The newest `limit` messages of a room, or of a channel post's comments, oldest first. With `toNew`,
  // it gives as many as it takes to reach the first one that is new, and `firstNew` is that one.
  async messages({ room, parent, limit = 60, toNew = false }) {
    const me = await this._self()
    const firstNew = toNew ? await this._firstNew(room, me) : null
    let isReached = firstNew === null
    const out = []
    let more = false
    const opts = { ...range('msg/' + (parent || room) + '/'), reverse: true }
    for await (const { value } of this.base.view.createReadStream(opts)) {
      if (!(await this._isShown(value))) continue
      if (isReached && out.length >= limit) {
        more = true
        break
      }
      out.push(await this._view(value, me))
      if (value.id !== firstNew) continue
      isReached = true
      limit = Math.max(limit, out.length + BEFORE_NEW)
    }
    return { messages: out.reverse(), more, firstNew }
  }

  // The first message in a room that this person has not read, or null. What was written before they
  // joined is not new to them, and neither is what is too far back to show all that came after it.
  async _firstNew(room, me) {
    const read = (this.local.read && this.local.read[room]) || 0
    const value = await this._get(keys.room(room))
    if (!value || value.deleted || read >= value.n) return null
    const { n } = value
    const opts = { gte: keys.message(room, read), lt: range('msg/' + room + '/').lt }
    for await (const { key, value } of this.base.view.createReadStream(opts)) {
      if (value.from === this.me || value.removed || value.ts < me.ts || !(await this._isShown(value))) continue
      return n - Number(key.slice(key.lastIndexOf('/') + 1)) > MAX_NEW ? null : value.id
    }
    return null
  }

  async message(id) {
    const value = await this._find(id)
    return value && this._view(value, await this._self(), false)
  }

  // A message as it is stored, or null if it is not there. It can be the marker of a removed one.
  async _stored(id) {
    const at = await this._get(keys.id(id))
    return at && this._get(keys.message(at.stream, at.n))
  }

  // A message, or null if this person should no longer see it.
  async _find(id) {
    const msg = await this._stored(id)
    return msg && (await this._isShown(msg)) ? msg : null
  }

  // Expired messages are hidden at once, on time, and without waiting for an admin's app to
  // delete them. A comment goes with its post. Only admins and the owner see the
  // markers of removed messages, and nobody sees those of people who removed their own. What a
  // person reported is hidden from them, and so is everything by people they blocked, or who
  // blocked them.
  async _isShown(msg) {
    if (await this._isExpired(msg)) return false
    if (msg.removed && (removedByAuthor(msg) || !canReview(await this._self()))) return false
    if (msg.parent && (await this._stored(msg.parent)) === null) return false
    return !(await this._isHidden(msg)) && !(await this._isReported(msg))
  }

  // Whether somebody who is hidden wrote a message or passed it on.
  async _isByHidden({ from, forward }) {
    return (await this._hides(from)) || (!!forward && (await this._hides(forward.from)))
  }

  // The same for a message, and for the post that it is a comment on.
  async _isHidden(msg) {
    if (this.apart.size === 0) return false
    if (await this._isByHidden(msg)) return true
    const post = msg.parent ? await this._stored(msg.parent) : null
    return post !== null && (await this._isByHidden(post))
  }

  // Whether this person reported a message, or its original, or the post that it is a comment on.
  async _isReported({ id, forward, parent }) {
    if ((await this._get(keys.report(id, this.me))) !== null) return true
    if (forward && (await this._get(keys.report(forward.id, this.me))) !== null) return true
    return !!parent && (await this._get(keys.report(parent, this.me))) !== null
  }

  // All reports, as { id: message, key: who reported it, ... }.
  async _reports() {
    const out = []
    for (const { key: path, ...report } of await this._list('report/')) {
      const [id, key] = path.split('/')
      out.push({ ...report, id, key })
    }
    return out
  }

  // The messages with reports that this person can act on, the latest report first.
  async _openReports(me) {
    const found = new Map()
    for (const { id, key, ts, dismissed } of await this._reports()) {
      if (dismissed) continue
      if (!found.has(id)) found.set(id, [])
      found.get(id).push({ key, name: await this._nameOf(await this._get(keys.member(key))), ts })
    }
    const out = []
    for (const [id, by] of found) {
      const msg = await this._stored(id)
      if (!msg || msg.removed || (await this._isExpired(msg))) continue
      const author = await this._get(keys.member(msg.from))
      if (!rules.canHandleReport(me, author, msg.from === this.me)) continue
      by.sort((a, b) => a.ts - b.ts)
      // Someone who became a mod can have reported it before that. It stays hidden from them.
      out.push({ by, post: await this._view(msg, me, false), hidden: await this._isReported(msg) })
    }
    return out.sort((a, b) => b.by[b.by.length - 1].ts - a.by[a.by.length - 1].ts)
  }

  async _isExpired(msg) {
    const room = await this._get(keys.room(msg.room))
    if (!room.keep) return false
    const post = msg.parent ? await this._stored(msg.parent) : null
    const expiry = rules.expiryOf(room, Math.min(msg.ts, post ? post.ts : Infinity))
    if (expiry <= this.now()) return true
    this._refreshAt(expiry)
    return false
  }

  async search({ text, limit = 50 }) {
    const needle = String(text || '').trim().toLowerCase()
    if (!needle) return []
    const found = []
    for await (const { value } of this.base.view.createReadStream(range('msg/'))) {
      const room = await this._get(keys.room(value.room))
      if (room.deleted || value.removed || !(await this._isShown(value))) continue
      const body = await this._bodyOf(value)
      if (!body) continue
      const texts = [body.text]
      if (value.poll) {
        const { question, options } = await this._pollTexts(value, body)
        texts.push(question, ...options.values())
      }
      if (texts.some((t) => t.toLowerCase().includes(needle))) found.push(value)
    }
    found.sort((a, b) => b.ts - a.ts)
    const me = await this._self()
    return Promise.all(found.slice(0, limit).map((m) => this._view(m, me, false)))
  }

  // What was shared, comments included, newest first: by everybody in a `room` or channel, or
  // everywhere by the member `from`. `kind` is 'pictures', 'files' or 'links'.
  // This downloads nothing: `here` says whether a file is on this device. The files of polls stay
  // out, because one of them can give away the answer to a quiz.
  async shared({ room, from, kind }) {
    const out = []
    const isWanted = async (msg) => (from ? msg.from === from && !(await this._get(keys.room(msg.room))).deleted : msg.room === room)
    const add = async (msg, more) =>
      out.push({
        id: msg.id,
        room: msg.room,
        parent: msg.parent || null,
        name: await this._nameOf(await this._get(keys.member(msg.from))),
        ts: msg.ts,
        ...more
      })
    if (kind === 'links') {
      for await (const { value: msg } of this.base.view.createReadStream(range('msg/'))) {
        if (msg.removed || !(await isWanted(msg)) || !(await this._isShown(msg))) continue
        const body = await this._bodyOf(msg)
        for (const url of new Set(body ? linksIn(body.text) : [])) await add(msg, { url })
      }
    } else {
      for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
        const msg = await this._find(key.slice('file/'.length))
        if (!msg || msg.poll || !(await isWanted(msg))) continue
        const body = await this._bodyOf(msg)
        const core = body && (await this._filesOf(value.device))
        if (!core) continue
        for (const [index, f] of body.files.entries()) {
          const file = viewFile(f)
          if (isPreviewed(file) !== (kind === 'pictures')) continue
          const stored = value.files[index]
          const here = !!stored && (await core.has(stored.start, stored.start + stored.count))
          await add(msg, { index, file, here, text: body.text })
        }
      }
    }
    return out.sort((a, b) => b.ts - a.ts)
  }

  async _view(msg, me, withReply = true) {
    const author = await this._get(keys.member(msg.from))
    const own = msg.from === this.me
    const body = msg.removed ? null : await this._bodyOf(msg)
    const meta = await this._meta()
    const quoted = msg.reply && withReply ? await this.message(msg.reply) : null
    const reply = quoted && !quoted.removed ? quoted : null
    const target = msg.reply && withReply && !reply ? await this._stored(msg.reply) : null
    const hiding = await this._hiding()
    let comments = msg.comments
    if (comments > 0) {
      const reported = new Set((await this._reports()).filter((r) => r.key === this.me && r.parent === msg.id).map((r) => r.id))
      if (this.apart.size) {
        for await (const { value } of this.base.view.createReadStream(range('msg/' + msg.id + '/'))) {
          if (!value.removed && (await this._hides(value.from))) reported.add(value.id)
        }
      }
      comments -= reported.size
    }
    // The stored count includes comments that their authors removed, which nobody is told about.
    let removedComments = 0
    if (msg.removals > 0 && canReview(me)) {
      for (const comment of await this._list('msg/' + msg.id + '/')) {
        if (comment.removed && !removedByAuthor(comment)) removedComments++
      }
    }
    return {
      id: msg.id,
      room: msg.room,
      parent: msg.parent || null,
      from: msg.from,
      name: await this._nameOf(author),
      role: author.status === 'active' ? author.role : author.status,
      ts: msg.ts,
      own,
      locked: body === null && !msg.removed,
      text: body ? body.text : '',
      mentions: body ? body.mentions : [], // who is tagged in the text, in this order
      files: body ? body.files.map(viewFile) : [],
      preview: viewPreview(msg, body),
      edited: !!msg.edited,
      comments,
      removedComments,
      removed: msg.removed
        ? {
            name: await this._nameOf(await this._get(keys.member(msg.removed.by))),
            role: msg.removed.role,
            ts: msg.removed.ts
          }
        : null,
      reactions: msg.reactions
        .map((r) => ({ emoji: r.emoji, count: r.by.filter((key) => !hiding.has(key)).length, mine: r.by.includes(this.me) }))
        .filter((r) => r.count > 0),
      forward: msg.forward && !msg.removed ? await this._viewForward(msg.forward, me) : null,
      // Where it can go is for the window to find out. Before the community has the rules for it,
      // that is only a private message.
      canForward: body !== null && !msg.poll,
      canForwardHere: body !== null && rules.canForward(msg, meta),
      canDelete: !msg.removed && rules.canDeleteMessage(me, author, msg, this.me),
      canDeleteAll: !msg.removed && rules.canDeleteAll(me, author),
      canReport: !msg.removed && rules.canReport(me, author, own, meta),
      poll: msg.poll && body ? await this._viewPoll(msg, body, me) : null,
      reply,
      replyGone: !!msg.reply && withReply && reply === null,
      replyReported: target !== null && !target.removed && (await this._isReported(target)),
      replyHidden: target !== null && !target.removed && (await this._isHidden(target))
    }
  }

  // Who wrote what a forward passes on, and where the original is, if this person can still see it.
  async _viewForward({ id, from }, me) {
    const writer = await this._get(keys.member(from))
    const original = await this._find(id)
    return {
      from,
      name: await this._nameOf(writer),
      original: original && !original.removed ? { id, room: original.room, parent: original.parent || null } : null,
      canDelete: rules.canDelete(me, writer, from === this.me) // the original
    }
  }

  // A poll's texts. Another member's app wrote them, so nothing about their shape is certain.
  async _pollTexts(msg, body) {
    const content = isObject(body.poll) ? body.poll : {}
    const listed = Array.isArray(content.options) ? content.options : []
    const options = new Map()
    for (const [i, option] of msg.poll.options.entries()) {
      const source = option.by ? await this._open(option) : listed[i]
      const text = option.by && (await this._hides(option.by)) ? 'Hidden option' : asText(source && source.text, MAX_OPTION)
      options.set(option.id, text || 'Unreadable option')
    }
    return { question: asText(content.question, MAX_QUESTION) || 'Poll', options }
  }

  // What this person may see of a poll. Results that are still hidden from them, and the answers
  // of a quiz they have not taken, stay out of it altogether.
  async _viewPoll(msg, body, me) {
    const { poll } = msg
    const content = isObject(body.poll) ? body.poll : {}
    const { question, options } = await this._pollTexts(msg, body)
    const own = msg.from === this.me
    const room = await this._get(keys.room(msg.room))
    const vote = await this._get(keys.vote(msg.id, this.me))
    const chosen = vote ? vote.choices : []
    const now = this.now()
    const closed = rules.pollEnded(poll, now)
    if (!closed && poll.closes !== undefined) this._refreshAt(poll.closes + 1)

    const results = closed || own || (vote !== null && !poll.hide)
    const answers = poll.quiz && (closed || own || vote !== null)
    const correct = Array.isArray(content.correct) ? content.correct : []
    const fileAt = (i) => (Number.isInteger(i) && body.files[i] ? i : null)

    const list = []
    for (const [i, option] of poll.options.entries()) {
      const voted = chosen.includes(option.id)
      const listed = !option.by && Array.isArray(content.options) ? content.options[i] : null
      const adder = option.by ? await this._get(keys.member(option.by)) : null
      list.push({
        id: option.id,
        text: options.get(option.id),
        file: fileAt(listed && listed.file),
        votes: results ? option.n : null,
        chosen: voted,
        correct: answers ? correct.includes(option.id) : null,
        addedBy: adder && !(await this._hides(option.by)) ? await this._nameOf(adder) : null,
        canDelete: !closed && rules.canDropOption(me, msg, option, adder, this.me, voted)
      })
    }
    // Everyone gets their own order, which stays the same each time they look.
    if (poll.shuffle) {
      const place = (o) => hex(crypto.hash(b4a.from([msg.id, this.me, o.id].join('/'))))
      const places = new Map(list.map((o) => [o, place(o)]))
      list.sort((a, b) => (places.get(a) < places.get(b) ? -1 : 1))
    }

    return {
      question,
      file: fileAt(content.file),
      quiz: poll.quiz,
      multiple: poll.multiple,
      revote: poll.revote,
      hide: poll.hide,
      closed,
      closes: poll.closes || null,
      voters: poll.voters,
      voted: vote !== null,
      options: list,
      results,
      explanation: answers ? asText(content.explanation, MAX_EXPLANATION) : '',
      explanationFile: answers ? fileAt(content.explanationFile) : null,
      canVote: !closed && (vote === null || poll.revote),
      canAdd:
        !closed && rules.canAddOption(msg, room) && poll.options.length < rules.MAX_OPTIONS,
      canClose: !closed && rules.canClosePoll(me, msg, room, own)
    }
  }

  // Shows a poll as ended, or a message as gone, when its time is up, even if nothing else happens.
  _refreshAt(ts) {
    if (this.closed || (this._refreshTime > this.now() && this._refreshTime <= ts)) return
    this._refreshTime = ts
    clearTimeout(this._refreshTimer)
    // Longer waits do not fit a timer. Each one looks again when it is over.
    const wait = Math.min(Math.max(ts - this.now(), 0), 24 * 60 * 60 * 1000)
    this._refreshTimer = setTimeout(() => {
      this._refreshTime = Infinity
      this._changed()
    }, wait)
  }

  // The polls of a room or channel and its comments, newest first.
  async polls({ room }) {
    const found = []
    const prefix = keys.poll(room, '')
    for await (const { key, value } of this.base.view.createReadStream(range(prefix))) {
      found.push({ id: key.slice(prefix.length), ts: value.ts })
    }
    found.sort((a, b) => b.ts - a.ts)
    const out = []
    for (const { id } of found) {
      const message = await this.message(id)
      if (message) out.push(message)
    }
    return out
  }

  // Who voted for what, for anyone who can see the results.
  async pollVoters({ id }) {
    const msg = await this._pollOf(id)
    const view = await this._viewPoll(msg, await this._bodyOf(msg), await this._self())
    if (!view.results) throw new Error('The votes of this poll are not shown yet')
    const votes = await this._votesOf(id)
    const hiding = await this._hiding()
    return view.options.map((option) => {
      const all = votes.filter((v) => v.choices.includes(option.id))
      const voters = all.filter((v) => !hiding.has(v.key))
      return {
        id: option.id,
        text: option.text,
        voters: voters.map(({ key, name, ts }) => ({ key, name, ts })),
        // Votes of people who are hidden still count, but without a name.
        hidden: all.length - voters.length,
        // Votes that stay in the results of an ended poll after the voter erased their content.
        erased: option.votes - all.length
      }
    })
  }

  async _votesOf(id) {
    const votes = []
    const prefix = keys.vote(id, '')
    for await (const { key, value } of this.base.view.createReadStream(range(prefix))) {
      const member = key.slice(prefix.length)
      votes.push({ key: member, name: await this._nameOf(await this._get(keys.member(member))), ...value })
    }
    return votes.sort((a, b) => b.ts - a.ts)
  }

  // Votes by others in this person's own open polls, for notifications.
  async _votesToMe() {
    const out = []
    for await (const { key } of this.base.view.createReadStream(range('poll/'))) {
      const id = key.slice(key.lastIndexOf('/') + 1)
      const msg = await this._find(id)
      if (!msg) continue
      const { poll } = msg
      const room = await this._get(keys.room(msg.room))
      if (room.deleted) continue
      if (msg.from !== this.me || rules.pollEnded(poll, this.now())) continue
      const body = await this._open(msg)
      if (!body) continue
      const { question, options } = await this._pollTexts(msg, body)
      for (const vote of await this._votesOf(id)) {
        if (vote.key === this.me || (await this._hides(vote.key))) continue
        out.push({
          key: [id, vote.key, ...vote.choices].join('/'),
          room: msg.room,
          parent: msg.parent || null,
          poll: id,
          question,
          name: vote.name,
          choices: vote.choices.map((c) => options.get(c) || '')
        })
      }
    }
    return out
  }

  async _activity(room) {
    const read = (this.local.read && this.local.read[room.id]) || 0
    let last = null
    let unread = 0
    const opts = { ...range('msg/' + room.id + '/'), reverse: true }
    for await (const { value, key } of this.base.view.createReadStream(opts)) {
      const isUnread = Number(key.slice(key.lastIndexOf('/') + 1)) >= read
      if (last && (!isUnread || unread >= 99)) break
      if (value.removed || !(await this._isShown(value))) continue
      if (!last) {
        const body = await this._bodyOf(value)
        last = {
          id: value.id,
          ts: value.ts,
          own: value.from === this.me,
          name: await this._nameOf(await this._get(keys.member(value.from))),
          forwarded: value.forward ? await this._nameOf(await this._get(keys.member(value.forward.from))) : null,
          text: body ? body.text : '',
          files: body ? body.files.length : 0,
          poll: value.poll && body ? { question: (await this._pollTexts(value, body)).question } : null
        }
      }
      if (isUnread && value.from !== this.me) unread++
    }
    return { last, unread }
  }

  // Everything in a room up to the message `id`, or everything there is.
  markRead({ room, id }) {
    return this.markAllRead({ rooms: [{ room, id }] })
  }

  // The same for several rooms: [{ room, id }].
  async markAllRead({ rooms }) {
    const found = []
    for (const { room, id } of rooms) {
      const value = await this._get(keys.room(room))
      if (!value || value.deleted) continue
      const at = id === undefined ? null : await this._get(keys.id(id))
      if (id === undefined) found.push([room, value.n])
      else if (at && at.stream === room) found.push([room, at.n + 1])
    }
    await this._readUntil(found)
  }

  // What counts is how many messages there were up to the last one that was read. So one that somebody
  // wrote offline, and that ends up between older ones, still counts as new.
  async _readUntil(found) {
    const read = { ...this.local.read }
    const news = found.filter(([room, n]) => n > (read[room] || 0))
    if (!news.length) return
    for (const [room, n] of news) read[room] = Math.max(n, read[room] || 0)
    await this._save({ read })
    this._changed()
  }

  // How far this person has read on this device, for their others: [{ room, id, n }], with the last
  // message that is still there, and how many there were. The latest come first.
  async readPositions() {
    if (this.closed || !this.base || this.updateNeeded) return []
    const out = []
    const mentions = [] // that were seen, see _mentions
    for (const [room, n] of Object.entries(this.local.read || {})) {
      const value = await this._get(keys.room(room))
      if (!value) {
        const msg = await this._stored(room)
        if (msg && msg.ts > this.now() - MENTION_TIME) mentions.push({ room, id: room, n: 1, ts: msg.ts })
      }
      if (!value || value.deleted || !n) continue
      const opts = { gt: keys.message(room, 0).slice(0, -12), lt: keys.message(room, n), reverse: true, limit: 1 }
      for await (const { value: msg } of this.base.view.createReadStream(opts)) out.push({ room, id: msg.id, n, ts: msg.ts })
    }
    const newest = (list) => list.sort((a, b) => b.ts - a.ts)
    return newest([...out, ...newest(mentions).slice(0, MENTIONS_TOLD)]).map(({ room, id, n }) => ({ room, id, n }))
  }

  // Takes over how far this person has read on another device. That can include messages that have not
  // arrived here yet. Until they have, this device can't tell which ones here are new.
  async takeRead(positions) {
    if (this.closed || !this.base || this.updateNeeded) return
    const found = []
    for (const { room, id, n } of positions) {
      if (n <= ((this.local.read && this.local.read[room]) || 0)) continue
      const value = await this._get(keys.room(room))
      if (!value && room === id && (await this._stored(id))) found.push([id, 1])
      const at = value && !value.deleted && value.n >= n ? await this._get(keys.id(id)) : null
      if (at && at.stream === room) found.push([room, n])
    }
    await this._readUntil(found)
  }

  // Messages by others that mention this person and that they have not seen yet, the oldest first. A
  // mention can be above what counts as read, or in a comment. So each is marked for itself, in the same
  // place as how far rooms were read, and goes to the person's other devices with that.
  async _mentions() {
    const since = this.now() - MENTION_TIME
    const look = async (stream, n) => {
      const last = this._looked.get(stream)
      const limit = last === undefined ? LOOK_BACK : LOOK_AGAIN + Math.max(0, n - last)
      for await (const { value } of this.base.view.createReadStream({ ...range('msg/' + stream + '/'), reverse: true, limit })) {
        if (value.from === this.me || value.removed || value.ts < since) continue
        if (await this._mentionsMe(value)) this._mentioned.add(value.id)
      }
      this._looked.set(stream, n)
    }
    for (const room of await this._list('room/')) {
      if (room.deleted) continue
      await look(room.id, room.n)
      if (room.kind !== 'channel') continue
      let i = 0
      for await (const { value } of this.base.view.createReadStream({ ...range('msg/' + room.id + '/'), reverse: true, limit: LOOK_UNDER })) {
        if (value.n > 0 && (i++ < LOOK_AGAIN || this._looked.get(value.id) !== value.n)) await look(value.id, value.n)
      }
    }
    const out = []
    for (const id of this._mentioned) {
      const msg = await this._find(id)
      if (!msg || msg.removed || msg.ts < since || (this.local.read && this.local.read[id])) continue
      if ((await this._get(keys.room(msg.room))).deleted || !(await this._mentionsMe(msg))) continue
      const body = await this._bodyOf(msg)
      const author = await this._get(keys.member(msg.from))
      out.push({
        id,
        room: msg.room,
        parent: msg.parent || null,
        from: msg.from,
        name: await this._nameOf(author),
        picture: this._shown(await this._pictureOf(author, await this._open(author.profile))),
        ts: msg.ts,
        text: body.text,
        files: body.files.length
      })
    }
    return out.sort((a, b) => a.ts - b.ts)
  }

  // A forwarded message has the tags of the original, whose writer told people already.
  async _mentionsMe(msg) {
    if (msg.forward) return false
    const body = await this._open(msg)
    if (!isObject(body) || !Array.isArray(body.mentions)) return false
    return (await this._bodyOf(msg)).mentions.some((t) => t.key === this.me)
  }

  // These mentions were on screen.
  async markMentions({ ids }) {
    const found = []
    for (const id of ids) if (await this._stored(id)) found.push([id, 1])
    await this._readUntil(found)
  }

  // Open polls of others that this person has not voted in, the newest first. Old ones without an end
  // are left out, because nobody is waiting for those any more.
  async _openPolls() {
    const out = []
    const now = this.now()
    for await (const { key, value } of this.base.view.createReadStream(range('poll/'))) {
      if (value.ts < now - ASK_FOR_VOTES) continue
      const id = key.slice(key.lastIndexOf('/') + 1)
      const msg = await this._find(id)
      if (!msg || !msg.poll || msg.from === this.me || rules.pollEnded(msg.poll, now)) continue
      if ((await this._get(keys.room(msg.room))).deleted || (await this._get(keys.vote(id, this.me))) !== null) continue
      const body = await this._open(msg)
      if (!body) continue
      if (msg.poll.closes !== undefined) this._refreshAt(msg.poll.closes + 1)
      out.push({
        id,
        room: msg.room,
        parent: msg.parent || null,
        from: msg.from,
        name: await this._nameOf(await this._get(keys.member(msg.from))),
        ts: msg.ts,
        question: (await this._pollTexts(msg, body)).question,
        closes: msg.poll.closes || null
      })
    }
    return out.sort((a, b) => b.ts - a.ts)
  }

  // ---- Writing ----

  async send({ room, parent, reply, text = '', files = [], preview, mentions }) {
    text = String(text).trim()
    if (!text && files.length === 0) throw new Error('Write a message first')
    if (text.length > MAX_TEXT) throw new Error(`Messages can have up to ${MAX_TEXT} characters`)
    if (files.length > rules.MAX_FILES) {
      throw new Error(`You can attach up to ${rules.MAX_FILES} files`)
    }
    return this._post({ room, parent, reply, files, preview: checkPreview(preview, text) }, { text, mentions: await this._tagsFor(text, mentions) })
  }

  // Posts a poll. `options` are { text, file, correct }, and every file is optional.
  async createPoll({
    room, parent, reply, question, description = '', file, options, quiz, explanation = '',
    explanationFile, multiple, revote, open, shuffle, hide, closes
  }) {
    question = within(question, MAX_QUESTION, 'The question')
    if (!question) throw new Error('Write a question first')
    description = within(description, MAX_DESCRIPTION, 'The description')
    explanation = within(explanation, MAX_EXPLANATION, 'The explanation')
    options = (options || [])
      .map((o) => ({ ...o, text: within(o.text, MAX_OPTION, 'An option') }))
      .filter((o) => o.text || o.file)
    if (options.length === 0) throw new Error('Add an option')
    if (options.length > rules.MAX_OPTIONS) {
      throw new Error(`A poll can have up to ${rules.MAX_OPTIONS} options`)
    }
    if (options.some((o) => !o.text)) throw new Error('Give every option a text')
    if (new Set(options.map((o) => o.text.toLowerCase())).size !== options.length) {
      throw new Error('Two options are the same')
    }
    const correct = options.flatMap((o, i) => (o.correct ? [String(i)] : []))
    if (quiz && correct.length === 0) throw new Error('Mark the correct answer')
    if (quiz && correct.length > 1 && !multiple) {
      throw new Error('Allow multiple answers, or mark only one as correct')
    }
    if (closes !== undefined) {
      const left = closes - this.now()
      if (!Number.isSafeInteger(closes) || left < MIN_POLL_TIME) {
        throw new Error('Choose an end time in the future')
      }
      if (left > MAX_POLL_TIME) throw new Error('A poll can stay open for up to 31 days')
    }

    const files = []
    const attach = (f) => (f ? files.push(f) - 1 : undefined)
    const poll = {
      question,
      file: attach(file),
      options: options.map((o) => ({ text: o.text, file: attach(o.file) }))
    }
    if (quiz) {
      Object.assign(poll, { correct, explanation, explanationFile: attach(explanationFile) })
    }
    const settings = { options: options.length, closes }
    for (const [name, on] of Object.entries({ quiz, multiple, revote, open, shuffle, hide })) {
      settings[name] = !!on
    }
    return this._post({ room, parent, reply, files, poll: settings }, { text: description, poll })
  }

  async _post({ room, parent, reply, files, poll, preview }, body) {
    // Up to version 0.4.0 this was possible, so what was sent then still shows its quote.
    if (parent && reply) throw new Error('You can comment on the post, but not reply to a comment')
    const uploaded = []
    for (const file of files) uploaded.push(await this._upload(file))
    const id = box.randomId()
    const op = { t: 'message', id, room, ts: this.now() }
    if (parent) op.parent = parent
    if (reply) op.reply = reply
    if (uploaded.length) op.files = uploaded.map(({ start, count, still }) => ({ start, count: still ? count + 1 : count }))
    if (poll) op.poll = poll
    if (preview) {
      const { image, ...rest } = preview
      body.preview = rest
      // The picture is stored like a file, after all others. So it is erased and passed on like one,
      // and version 0.2.1, which doesn't know previews, does not show it.
      if (image && uploaded.length < rules.MAX_FILES) {
        const plain = b4a.from(image.data, 'base64')
        const { start, count, key } = await this._queued(() => this._store(plain.byteLength, (buf) => buf.set(plain)))
        op.files = [...(op.files || []), { start, count }]
        rest.image = { type: image.type, size: plain.byteLength, width: image.width, height: image.height, key }
      }
    }
    await this._appendSealed(op, { ...body, files: uploaded })
    await this._expect(keys.id(id), (v) => v !== null, 'You cannot post here')
    return id
  }

  async edit({ id, text, mentions }) {
    text = String(text).trim()
    const msg = await this._find(id)
    const body = msg && (await this._open(msg))
    if (!body) throw new Error('That message is no longer there')
    if (msg.poll) throw new Error('A poll cannot be edited')
    if (msg.forward) throw new Error('A forwarded message cannot be edited')
    if (!text && body.files.length === 0) throw new Error('A message cannot be empty')
    if (text.length > MAX_TEXT) throw new Error(`Messages can have up to ${MAX_TEXT} characters`)
    await this._appendSealed({ t: 'edit', id }, { ...body, text, mentions: await this._tagsFor(text, mentions) })
  }

  // With `original`, removing a forward also removes what it is a forward of, and all other forwards.
  remove({ id, original }) {
    return this._append({ t: 'delete', id, ts: this.now(), ...(original ? { original: true } : {}) })
  }

  // Passes a message on to another room or channel here. For private messages, see Client.forward.
  async forward({ id, room }) {
    const msg = await this._find(id)
    if (!msg || msg.removed) throw new Error('That message is no longer there')
    if (msg.poll) throw new Error('A poll cannot be forwarded')
    if (!rules.canForward(msg, await this._meta())) throw new Error(OLD_RULES)
    const copy = box.randomId()
    await this._append({ t: 'forward', id: copy, of: id, room, ts: this.now() })
    await this._expect(keys.id(copy), (v) => v !== null, 'You cannot post here')
    return copy
  }

  // ---- Forwards in private messages, see Client.forward ----

  // What a copy of a message in a private message says about where it comes from: who wrote it, for
  // everyone, and a reference that only members of this community can read.
  async originFor(id) {
    const msg = await this._find(id)
    if (!msg || msg.removed) throw new Error('That message is no longer there')
    if (msg.poll) throw new Error('A poll cannot be forwarded')
    const body = await this._bodyOf(msg)
    if (body === null) throw new Error('This message cannot be read yet')
    const { from, ts } = msg.forward || msg
    const name = await this._nameOf(await this._get(keys.member(from)))
    // The picture of a link goes along if it is here, or if somebody has it.
    let preview = viewPreview(msg, body)
    if (preview && preview.image) {
      const image = await this.readPreview({ id }).catch(noop)
      preview = { ...preview, image: image ? { ...preview.image, data: image.data } : null }
    }
    return { body: { ...body, text: await this._writtenText(msg) }, preview, origin: { from, name: name.slice(0, 48), link: box.seal({ id: rules.originOf(msg), from, ts }, this.forwardKey) } }
  }

  // Only somebody who was let in can work it out.
  get forwardKey() {
    return this.base && forwardKeyOf(secretOf(this.base.encryptionKey))
  }

  // What became of the original of a copy: null if it is gone for everyone, and otherwise { text }, or {} if
  // this person can't see it, or not any more. One that is only past the time limit of its room is not gone.
  async originalOf({ id, from, ts }) {
    const all = await this._get(keys.taken(from))
    if ((all !== null && all.ts >= ts) || (await this._get(keys.taken(id))) !== null) return null
    const msg = await this._find(id)
    const text = msg && !msg.removed ? await this._writtenText(msg) : null
    return text === null ? {} : { text }
  }

  // The files of a message, for storing them again: { name, type, size, chunks }.
  async filesFor(id, body) {
    const out = []
    for (const [index, f] of body.files.entries()) {
      const { name, type, size } = viewFile(f)
      if (size > MAX_FILE) throw new Error(`${name} is larger than 20 MB`)
      const source = await this._fileOf(id, index)
      out.push({ name, type, size, chunks: this._chunks(source) })
    }
    return out
  }

  // How many people would hear about a report of this message.
  async countReviewers({ id }) {
    const msg = await this._find(id)
    if (!msg) throw new Error('That message is no longer there')
    const author = await this._get(keys.member(msg.from))
    const members = await this._members()
    return members.filter((m) => m.status === 'active' && rules.canHandleReport(m, author, m.key === msg.from)).length
  }

  // Reports a message to the people who can remove it, and hides it from this person.
  async report({ id }) {
    if (!(await this._find(id))) throw new Error('That message is no longer there')
    await this._append({ t: 'report', id, ts: this.now() })
    await this._expect(keys.report(id, this.me), (v) => v !== null, 'You cannot report that message')
  }

  // Settles the reports by `reporters`, the ones that this person has seen. The message stays.
  async dismissReports({ id, reporters }) {
    reporters = reporters.slice(0, rules.MAX_DISMISSED)
    await this._append({ t: 'report-dismiss', id, reporters, ts: this.now() })
    // The report is gone if somebody removed the message meanwhile.
    for (const key of reporters) {
      await this._expect(keys.report(id, key), (v) => v === null || !!v.dismissed, 'You cannot dismiss that report')
    }
  }

  react({ id, emoji, on }) {
    return this._append({ t: 'react', id, emoji, on: !!on })
  }

  // Votes for all of `choices`, which are option ids. An empty list takes the vote back.
  async vote({ id, choices }) {
    const { poll } = await this._pollOf(id)
    if (rules.pollEnded(poll, this.now())) throw new Error('This poll has ended')
    await this._append({ t: 'vote', id, choices, ts: this.now() })
    const counted = (vote) => {
      const now = vote ? vote.choices : []
      return now.length === choices.length && now.every((c) => choices.includes(c))
    }
    await this._expect(keys.vote(id, this.me), counted, 'Your vote could not be counted')
  }

  async closePoll({ id }) {
    await this._append({ t: 'poll-close', id })
    await this._expectPoll(id, (poll) => poll.closed, 'You cannot end this poll')
  }

  async addOption({ id, text: value }) {
    value = within(value, MAX_OPTION, 'An option')
    if (!value) throw new Error('Write an option first')
    const msg = await this._pollOf(id)
    const { options } = await this._pollTexts(msg, await this._bodyOf(msg))
    if ([...options.values()].some((o) => o.toLowerCase() === value.toLowerCase())) {
      throw new Error('That option is already there')
    }
    const option = box.randomId()
    await this._appendSealed({ t: 'option-add', id, option, ts: this.now() }, { text: value })
    const added = (poll) => poll.options.some((o) => o.id === option)
    await this._expectPoll(id, added, 'You cannot add options to this poll')
    return option
  }

  async deleteOption({ id, option }) {
    await this._append({ t: 'option-delete', id, option })
    const gone = (poll) => !poll.options.some((o) => o.id === option)
    await this._expectPoll(id, gone, 'Somebody has already voted for that option')
  }

  async _expectPoll(id, ok, message) {
    const at = await this._get(keys.id(id))
    if (at === null) throw new Error('That poll is no longer there')
    const accepted = (msg) => msg && !msg.removed && ok(msg.poll)
    await this._expect(keys.message(at.stream, at.n), accepted, message)
  }

  async _pollOf(id) {
    const msg = await this._find(id)
    if (!msg || !msg.poll) throw new Error('That poll is no longer there')
    return msg
  }

  pin({ id, on }) {
    return this._append({ t: 'pin', id, on: !!on })
  }

  // `keep` is how long content stays, { n, unit } with 'day', 'week' or 'month', or null for ever.
  async createRoom({ kind, name, about, comments, keep = null, section = null }) {
    checkKeep(keep)
    const id = box.randomId()
    const op = { t: 'room', id, kind, comments: comments !== false, keep, ts: this.now() }
    await this._appendSealed(op, roomDetails(name, about, section))
    await this._expect(keys.room(id), (v) => v !== null, 'Only admins can do that')
    return id
  }

  // Without `keep` or `section`, that stays as it is.
  async editRoom({ id, name, about, comments, keep, section }) {
    const op = { t: 'room-edit', id, comments: comments !== false, ts: this.now() }
    if (keep !== undefined) {
      checkKeep(keep)
      op.keep = keep
    }
    if (section === undefined) {
      const room = await this._get(keys.room(id))
      const details = room && !room.deleted ? await this._open(room) : null
      section = isObject(details) ? details.section : null
    }
    await this._appendSealed(op, roomDetails(name, about, section))
  }

  // How many posts and comments people still see that a time limit would delete at once.
  async countOlder({ room, keep }) {
    checkKeep(keep)
    const before = this.now() - rules.keepTime(keep)
    let count = 0
    for await (const { value } of this.base.view.createReadStream(range('msg/'))) {
      if (value.room !== room || value.removed || !(await this._isShown(value))) continue
      const post = value.parent ? await this._stored(value.parent) : value
      if (post && Math.min(value.ts, post.ts) <= before) count++
    }
    return count
  }

  deleteRoom({ id }) {
    return this._append({ t: 'room-delete', id })
  }

  setCommunity({ name }) {
    return this._setInfo({ name: clean(name, 64, 'Enter a community name') })
  }

  // Sets the community's icon, or removes it if `picture` is null.
  async setIcon({ picture }) {
    picture = checkPicture(picture)
    await this._checkRunsRooms()
    await this._withPicture(picture, (icon) => this._setInfo({ icon }))
  }

  // The same for the wide picture above the list of rooms.
  async setBanner({ picture }) {
    picture = checkPicture(picture)
    await this._checkRunsRooms()
    await this._withPicture(picture, (banner) => this._setInfo({ banner }))
  }

  // Sections put the list of rooms and channels in order, for everybody. The community has their
  // names and order, and each room says which one it is in. One that is not in any, or in one that was
  // deleted, is listed with the other rooms or channels.
  async addSection({ name }) {
    const section = { id: box.randomId(), name: clean(name, 64, 'Enter a name') }
    await this._changeSections((sections) => {
      if (sections.length >= MAX_SECTIONS) throw new Error(`You can have up to ${MAX_SECTIONS} sections`)
      return [...sections, section]
    }, { part: 'section', id: section.id }, { name: section.name })
    return section.id
  }

  renameSection({ id, name }) {
    name = clean(name, 64, 'Enter a name')
    const change = (sections) => sections.map((s) => (s.id === id ? { id, name } : s))
    return this._changeSections(change, { part: 'section', id }, { name })
  }

  // Moves a section, or the place for channels or rooms without one ('channel' or 'room'), so that it
  // comes right before another. Without `before`, it comes last.
  async moveSection({ id, before = null }) {
    await this._checkRunsRooms()
    const { groups, rooms } = await this._known()
    if (!groups.includes(id)) throw new Error('It was deleted')
    const order = moved(groups, id, before)
    if (String(order) !== String(groups)) await this._setOrder({ order, rooms })
  }

  // Moves a room or channel into a section, or out of all of them with null, right before another one
  // there. With null as `before`, it comes last. Without `before`, it has no place of its own there,
  // unless that section was put in order already.
  //
  // Whoever moves the first one in a section puts all of it in the order that they see. That is `seen`,
  // because it can change while they drag.
  async moveRoom({ id, section = null, before, seen = [] }) {
    await this._checkRunsRooms()
    const { rooms, sections } = await this.state()
    const room = rooms.find((r) => r.id === id)
    if (!room || (section !== null && !sections.some((s) => s.id === section))) throw new Error('It was deleted')
    const group = rooms
      .filter((r) => r.id !== id && groupOf(r) === groupOf({ kind: room.kind, section }))
      .sort((a, b) => a.place - b.place)
      .map((r) => r.id)
    const at = (other) => (seen.includes(other) ? seen.indexOf(other) : Infinity)
    group.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)))
    if (section !== room.section) {
      const details = await this._open(await this._get(keys.room(id)))
      if (!isObject(details)) throw new Error(NO_KEY)
      await this.editRoom({ id, name: details.name, about: details.about, comments: room.comments, section })
    }
    const info = await this._known()
    const inOrder = group.some((other) => info.rooms.includes(other))
    const arranged = before === undefined && !inOrder ? [] : moved([...group, id], id, before)
    const others = info.rooms.filter((other) => other !== id && !group.includes(other) && rooms.some((r) => r.id === other))
    const next = [...others, ...arranged]
    if (String(next) !== String(info.rooms)) await this._setOrder({ order: info.groups, rooms: next })
  }

  // Both orders are one detail. The rules only see that it was changed. Versions before 0.4.2 know
  // only the order of the sections, and drop the one of the rooms when they move a section.
  async _setOrder({ order, rooms }) {
    order = placed(order)
    if (await this._hasParts()) return this._appendSealed({ t: 'community-part', part: 'order' }, { order, rooms })
    const { sections } = await this._known()
    const place = new Map(order.map((id, i) => [id, i]))
    return this._setInfo({ sections: sections.sort((a, b) => place.get(a.id) - place.get(b.id)), order, rooms })
  }

  async _known() {
    const info = await this._info()
    if (info === null) throw new Error(NO_KEY)
    return info
  }

  // Its rooms and channels stay.
  deleteSection({ id }) {
    const change = (sections) => sections.filter((s) => s.id !== id)
    return this._changeSections(change, { part: 'section', id, gone: true })
  }

  // `change` makes the new list. `op` and `body` say the same as one part, see _setInfo.
  async _changeSections(change, op, body) {
    await this._checkRunsRooms()
    const sections = change([...(await this._known()).sections])
    if (!(await this._hasParts())) return this._setInfo({ sections })
    op = { t: 'community-part', ...op }
    return op.gone ? this._append(op) : this._appendSealed(op, body)
  }

  async _hasParts() {
    return rules.levelOf(await this._meta()) >= rules.PARTS
  }

  async _checkRunsRooms() {
    const me = await this._self()
    if (!me || !me.active || !rules.canRunRooms(me)) {
      throw new Error('Only admins and the owner can do that')
    }
  }

  // Each detail is stored on its own, so that admins who change different ones at once do not undo
  // each other. Until the community has the rules for that, they are all sealed together, and
  // changing one repeats the others.
  async _setInfo(changes) {
    if (await this._hasParts()) {
      for (const [part, value] of Object.entries(changes)) {
        await this._appendSealed({ t: 'community-part', part }, { [part]: value })
      }
      return
    }
    const { name, icon, banner, sections, groups, rooms } = await this._known()
    await this._appendSealed({ t: 'community' }, { name, icon, banner, sections, order: placed(groups), rooms, ...changes })
  }

  // The community's name, pictures and sections, or null if this device has no key for them yet.
  // `complete` tells whether it could read all of them.
  async _info() {
    const first = await this._open((await this._meta()).info)
    const info = isObject(first) ? { ...first } : {}
    let complete = isObject(first)
    const listed = sectionsOf(first)
    const sections = new Map(listed.map((s, i) => [s.id, { ...s, at: i }]))
    let order = first
    for await (const { key, value } of this.base.view.createReadStream(range('info/'))) {
      const part = key.slice('info/'.length)
      const id = part.startsWith('section/') ? part.slice('section/'.length) : null
      if (value.gone) {
        sections.delete(id)
        continue
      }
      const body = await this._open(value)
      if (!isObject(body)) {
        complete = false
      } else if (id !== null) {
        const name = asText(body.name, 64)
        const old = sections.get(id)
        if (name.trim()) sections.set(id, { id, name, at: old ? old.at : listed.length + value.n })
      } else if (part === 'order') {
        order = body
      } else {
        info[part] = body[part]
      }
    }
    if (!isObject(first) && info.name === undefined) return null
    // Sections that were added while someone else moved others come last.
    const place = new Map(idsIn(order, 'order').map((id, i) => [id, i]))
    const placeOf = (s) => (place.has(s.id) ? place.get(s.id) : Infinity)
    GROUPS.forEach((id, i) => sections.set(id, { id, at: MAX_SECTIONS * 1000 + i }))
    const sorted = [...sections.values()].sort((a, b) => {
      const [x, y] = [placeOf(a), placeOf(b)]
      return x === y ? a.at - b.at : x - y
    })
    const shown = sorted.filter((s) => !GROUPS.includes(s.id)).slice(0, MAX_SECTIONS)
    return {
      name: asText(info.name, 64) || 'Community',
      icon: iconOf(info),
      banner: bannerOf(info),
      sections: shown.map(({ id, name }) => ({ id, name })),
      // The ids of the sections, with the places for channels and rooms that are in none.
      groups: sorted.filter((s) => GROUPS.includes(s.id) || shown.includes(s)).map((s) => s.id),
      // The rooms that somebody put in order. The order counts within each section.
      rooms: idsIn(order, 'rooms'),
      complete
    }
  }

  // Sets the person's name, and their picture and what they wrote about themselves if those here
  // are older. Each has its own time, because they can be changed on two devices at once.
  async setProfile({ name, ts, picture = null, pictureTime = 0, bio = '', bioTime = 0 }) {
    const me = await this._self()
    if (!me || !me.active) throw new Error('You are not a member of this community')
    const profile = await this._open(me.profile)
    if (bioTimeOf(profile) >= bioTime) {
      bio = bioOf({}, profile)
      bioTime = bioTimeOf(profile)
    }
    const write = (ref, time) =>
      this._appendSealed({ t: 'profile', ts }, { name, picture: ref, pictureTime: time, bio, bioTime })
    const time = pictureTimeOf(profile)
    if (time >= pictureTime) return write(await this._ownRef(this.me, profile), time)
    return this._withPicture(picture, (ref) => write(ref, pictureTime))
  }

  async setRole({ key, role }) {
    await this._append({ t: 'role', key, role })
    await this._expect(keys.member(key), (v) => v && v.role === role, 'That role could not be changed')
  }

  async transferOwnership({ key }) {
    await this._append({ t: 'transfer', key })
    await this._expect(keys.member(key), (v) => v && v.role === 'owner', 'Ownership could not be transferred')
  }

  // Makes somebody else the owner, so that this person can leave. That has to wait until a device of the new
  // owner settles the history, see _settle.
  async handOver({ key }) {
    if (this._peers() === 0) throw new Error('Nobody else is online to take over. Try again when you are connected')
    await this.transferOwnership({ key })
    for (let i = 0; i < 40 && this.base.isIndexer && !this.closed; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  // Removes and bans a person. With `posts`, also removes everything that they posted.
  async removeMember({ key, posts }) {
    const next = await this._nextEpoch((d) => d.member === key)
    await this._append({ t: 'remove', key, posts: !!posts, next, ts: this.now() })
    await this._expect(keys.member(key), (v) => v && v.status === 'removed', 'You cannot remove that member')
  }

  // Removes everything by a person who is no longer a member.
  async deleteAll({ key }) {
    const target = await this._get(keys.member(key))
    if (!target || !rules.canDeleteAll(await this._self(), target)) {
      throw new Error('You cannot delete everything by that person')
    }
    await this._append({ t: 'delete-all', key, ts: this.now() })
  }

  // Removes somebody's picture and what they wrote about themselves from this community. The rules
  // know one time for both, so it is not possible to remove only one. They can set both again.
  async removePicture({ key }) {
    const target = await this._get(keys.member(key))
    const profile = target && (await this._open(target.profile))
    const time = Math.max(pictureTimeOf(profile), bioTimeOf(profile))
    if (time > 0) await this._append({ t: 'picture-remove', key, time })
    await this._expect(keys.member(key), (v) => v && time > 0 && v.noPicture >= time, 'You cannot remove that picture')
  }

  // How many posts and comments by one person people still see, forwards of them included.
  async countPosts({ key }) {
    let count = 0
    for await (const { value } of this.base.view.createReadStream(range('msg/'))) {
      if ((value.from === key || value.forward?.from === key) && !value.removed && (await this._isShown(value))) count++
    }
    return count
  }

  async unban({ key }) {
    await this._append({ t: 'unban', key })
    await this._expect(keys.member(key), (v) => v && v.status !== 'removed', 'Only admins and the owner can do that')
  }

  // Leaves on all of this person's devices. With `purge`, also erases everything they ever posted.
  async leave({ purge = false } = {}) {
    const me = await this._self()
    if (me && me.role === 'owner') throw new Error('Hand the community over before you leave, or delete it')
    // Leaving with this job undone would slow the community down for good.
    if (this.base.isIndexer) {
      throw new Error('Ownership is still moving over. Try again after the new owner has been online')
    }
    if (!me || !me.active) return
    if (purge && this._peers() === 0) {
      throw new Error('Nobody else is online to erase your content. Try again when you are connected')
    }
    if (purge) await this._save({ purging: true })
    await this._append({ t: 'leave', purge: !!purge, ts: this.now() })
  }

  // ---- Deleting the community, see ended.js ----

  // Deletes the community for everyone. This only makes the note that says so. The caller stores it, has it
  // announced, and erases the community here.
  async end() {
    const me = await this._self()
    if (!me || !me.active || me.role !== 'owner') throw new Error('Only the owner can delete the community')
    if (!this.account.chain) throw new Error(NOT_VOUCHED)
    const { key, secret } = this._endKeys()
    return this._endedBy(makeNote(key, secret, this.account, this.now()), this.me)
  }

  // Tells everyone who is connected.
  announceEnd(note) {
    this.ended = note
    for (const channel of this._noteChannels) channel.send()
  }

  _endKeys() {
    return { key: hex(this.base.discoveryKey), secret: secretOf(this.base.encryptionKey) }
  }

  async _endedBy(note, member) {
    const { key, secret } = this._endKeys()
    const info = await this._info()
    return { key, secret: hex(secret), note, name: info ? info.name : 'Community', own: member === this.me }
  }

  _openNotes(conn) {
    if (!this.base) return
    const key = hex(this.base.discoveryKey)
    const open = () => {
      if (this.closed) return
      const channel = openChannel(conn, key, {
        note: () => this.ended,
        onnote: (sealed) => this._heardEnd(sealed),
        onclose: (channel) => this._noteChannels.delete(channel)
      })
      if (channel) this._noteChannels.add(channel)
    }
    onOpened(conn, key, open)
    open()
  }

  // Finds out also when no other member is online any more, or when the note got lost on its way. Waits as
  // long as the first of `waits` says, and after the last of them for LOOK_FOR_END each time.
  _lookForEnd(waits) {
    if (this.closed || !this.base || this.ended) return
    clearTimeout(this._endTimer)
    const [wait = LOOK_FOR_END, ...later] = waits
    this._endTimer = setTimeout(async () => {
      this._lookForEnd(later)
      const note = await findNote(this.swarm.dht, this._endKeys().secret).catch(noop)
      if (note) this._heardEnd(note)
    }, wait)
  }

  _heardEnd(sealed) {
    if (this.closed || this.ended) return
    const { key, secret } = this._endKeys()
    const note = readNote(sealed, key, secret)
    if (note === null) return
    // One for each person, and the newest few, so that nobody can fill this up. A note by somebody who is not
    // known here yet stays, because this device can still be catching up.
    this._notes.delete(note.member)
    this._notes.set(note.member, { ...note, sealed })
    if (this._notes.size > MAX_NOTES) this._notes.delete(this._notes.keys().next().value)
    this._checkNotes()
  }

  // Looks whether one of the notes is by the owner. This device may not know yet that somebody became the
  // owner, so it looks again after every change.
  async _checkNotes() {
    this._checkNotesAgain = this._checkingNotes
    if (this._checkingNotes) return
    this._checkingNotes = true
    try {
      for (const { member, install, installs, sealed } of this._notes.values()) {
        const owner = await this._get(keys.member(member))
        if (owner === null || owner.role !== 'owner') continue
        // A device that the owner signed out can't do this, nor one that it vouched for later.
        const devices = await Promise.all(owner.devices.map((key) => this._get(keys.device(key))))
        const isKnown = devices.some((device) => device.install === install)
        if (!isKnown && installs.some((i) => owner.signedOut.includes(i))) continue
        // The owner may have lost that device while this one was offline.
        if (await this._isBlocked(member, installs)) continue
        if (this.closed || this.ended) return
        await this._self()
        const ended = await this._endedBy(sealed, member)
        this.announceEnd(sealed)
        this.emit('ended', ended)
        return
      }
    } catch (err) {
      this._fail(err)
    } finally {
      this._checkingNotes = false
      if (this._checkNotesAgain && !this.closed && !this.ended) this._checkNotes()
    }
  }

  // Whether this device left with a purge that no other device has received yet. Until one has,
  // wiping this device would leave everything in place for the others.
  async _isPurging() {
    if (!this.local.purging) return false
    if (await this._isSent()) await this._save({ purging: false })
    else this._refreshAt(this.now() + 1000)
    return this.local.purging
  }

  // Whether another device has everything that this one wrote.
  async _isSent() {
    const { local, system, indexedLength } = this.base
    const settled = await system.checkout(indexedLength)
    const known = await settled.get(local.key).finally(() => settled.close())
    const from = known ? known.length : 0
    if (from >= local.length) return true
    return local.peers.some((peer) => {
      for (let i = from; i < local.length; i++) {
        if (i >= peer.remoteContiguousLength && !peer.remoteBitfield.get(i)) return false
      }
      return true
    })
  }

  // ---- This person's devices ----

  // A one-time code that adds a device to this person. Making one cancels the one before it.
  async createLinkCode() {
    await this.cancelLinkCode()
    return (await this._newLinkCode()).code
  }

  async cancelLinkCode() {
    for (const invite of await this._list('invite/')) {
      if (invite.link === this.me && !invite.for) await this._append({ t: 'revoke', id: invite.key })
    }
  }

  async _newLinkCode(install) {
    const { id, invite, publicKey } = BlindPairing.createInvite(this.base.key)
    const op = { t: 'link-code', id: hex(id), publicKey: hex(publicKey) }
    if (install) op.for = install
    await this._append(op)
    return { id: op.id, code: [LINK, this.me, z32.encode(invite)].join('.') }
  }

  // A code that only the given installation can use, or null if it needs none: because it is in
  // this community already, or was signed out of it.
  async linkCodeFor(install) {
    const me = await this._self()
    let isKnown = me.signedOut.includes(install)
    for (const key of me.devices) {
      if ((await this._get(keys.device(key))).install === install) isKnown = true
    }
    if (isKnown) {
      // Another of the person's devices can have made a code just as this one was let in.
      for (const invite of await this._list('invite/')) {
        if (invite.link === this.me && invite.for === install) await this._append({ t: 'revoke', id: invite.key })
      }
      return null
    }
    const codes = this.local.codes || {}
    const old = codes[install]
    // The code is gone once it was used. Just after making it, it may only be out of sight.
    if (old && (this.now() - old.ts < 10000 || (await this._get(keys.invite(old.id))) !== null)) {
      return old.code
    }
    const { id, code } = await this._newLinkCode(install)
    await this._save({ codes: { ...codes, [install]: { id, code, ts: this.now() } } })
    return code
  }

  // What client.js needs to keep a person's communities in step, or null if this device cannot
  // write here at the moment.
  async personal() {
    if (this.closed || !this.base || !this.base.writable) return null
    const me = await this._self()
    if (!me || !me.active) return null
    const info = await this._info()
    const profile = await this._open(me.profile)
    if (!info || !profile) return null
    const picture = await this._ownRef(this.me, profile)
    const others = []
    for (const key of me.devices) {
      if (key !== this.device) others.push({ key, install: (await this._get(keys.device(key))).install })
    }
    const offers = []
    for (const offer of await this._list(keys.offer(this.device, ''))) {
      const body = box.openFor(offer.box, this.boxKeyPair)
      if (isObject(body)) offers.push(body)
    }
    return {
      key: hex(this.base.discoveryKey),
      title: info.name,
      name: asText(profile.name, 48),
      nameTime: me.profile.ts,
      hasPicture: picture !== null,
      picture: this._shown(picture),
      pictureTime: pictureTimeOf(profile),
      bio: bioOf({}, profile),
      bioTime: bioTimeOf(profile),
      others,
      offers,
      signedOut: me.signedOut,
      record: await this._get(keys.pointer(this.me))
    }
  }

  // Writes something for another device of this person, unless it is what was written last time.
  async offer(key, body) {
    const offered = this.local.offered || {}
    const text = JSON.stringify(body)
    if (offered[key] === text) return
    const { boxKey } = await this._get(keys.device(key))
    await this._append({ t: 'offer', key, box: box.sealFor(body, unhex(boxKey)) })
    await this._save({ offered: { ...offered, [key]: text } })
  }

  // Writes the list of this person's communities, for recovery.
  async setDirectory(entries) {
    const text = JSON.stringify(entries)
    if (this.local.directory === text) return
    await this._append({ t: 'directory', box: identity.sealForPhrase(entries, this.me) })
    await this._save({ directory: text })
  }

  // Hands the members what leads this person's recovery phrase here.
  async setPointer({ seq, value, sig }) {
    const old = await this._get(keys.pointer(this.me))
    if (!old || old.seq < seq) await this._append({ t: 'pointer', seq, value, sig })
  }

  async signOut({ key }) {
    const me = await this._self()
    const op = { t: 'sign-out', key }
    if (rules.canModerate(me)) op.next = await this._nextEpoch((d) => d.key === key)
    await this._append(op)
    await this._expect(keys.device(key), (v) => v && v.status !== 'active', 'That device could not be signed out')
  }

  // ---- Invites ----

  // A code that any number of people can join with, until it is deleted. The label is for whoever
  // manages it.
  async createInvite({ label } = {}) {
    label = clean(label, 48, 'A label is required')
    const { id, invite, publicKey } = BlindPairing.createInvite(this.base.key)
    const op = { t: 'invite', id: hex(id), publicKey: hex(publicKey), ts: this.now() }
    const me = await this._self()
    if (!me || !me.active) throw new Error('You are not a member of this community')
    const { invites } = await this._meta()
    if (!rules.canInvite(me, { invites })) throw new Error(CANNOT_INVITE)
    op.group = rules.inviteGroup(me)
    if (op.group !== 'owner') op.turn = invites[op.group].turn
    const code = z32.encode(invite)
    await this._appendSealed(op, { invite: code, label })
    await this._expect(keys.invite(op.id), (v) => v !== null, CANNOT_INVITE)
    return code
  }

  async editInvite({ id, label }) {
    label = clean(label, 48, 'A label is required')
    const invite = await this._get(keys.invite(id))
    const body = invite && !invite.link && invite.by === this.me && (await this._open(invite))
    if (!body) throw new Error('That invite code is not yours, or no longer exists')
    await this._appendSealed({ t: 'invite-edit', id }, { ...body, label })
  }

  async deleteInvite({ id }) {
    await this._append({ t: 'revoke', id })
    await this._expect(keys.invite(id), (v) => v === null, 'That invite code is not yours')
  }

  // Lets a group, "admin" or "user" (mods and members), make invite codes, or stops that and deletes
  // all their codes.
  async setInvites({ group, on }) {
    await this._append({ t: 'invite-setting', group, on: !!on })
    const message = group === 'admin' ? 'Only the owner can do that' : 'Only admins and the owner can do that'
    await this._expect(keys.meta, (v) => v.invites[group].on === !!on, message)
  }

  // How many codes turning that off would delete.
  async countInvites({ group }) {
    let count = 0
    for (const invite of await this._list('invite/')) {
      if (invite.link) continue
      if (rules.inviteGroup(await this._get(keys.member(invite.by))) === group) count++
    }
    return count
  }

  // The invites that this person manages, oldest first.
  async _ownInvites() {
    const out = []
    for (const invite of await this._list('invite/')) {
      if (invite.link || invite.by !== this.me) continue
      const body = await this._open(invite)
      if (!isObject(body)) continue
      out.push({
        id: invite.key,
        code: asText(body.invite, 1000),
        label: asText(body.label, 48),
        ts: invite.ts
      })
    }
    return out.sort((a, b) => a.ts - b.ts)
  }

  // ---- Files ----

  // Encrypts a file with its own key and adds it to this member's file store.
  _upload(file) {
    return this._queued(() => this._uploadNow(file))
  }

  // Uploads happen one after another, so that the chunks of each stay together.
  _queued(upload) {
    const run = this._uploads.then(upload)
    this._uploads = run.catch(noop)
    return run
  }

  // The still picture of a video, or the cover of a sound, is one more chunk, right after those of the file. So whatever erases
  // or passes on the file does the same with its picture, without having to know about it.
  async _uploadNow({ path: file, name, type, still, sound }) {
    const picture = still ? checkPicture(still, CHUNK) : null
    const handle = await fs.promises.open(file, 'r')
    try {
      const { size } = await handle.stat()
      if (size > MAX_FILE) throw new Error(`${name} is larger than 20 MB`)
      const stored = await this._store(size, async (buf, at) => {
        let filled = 0
        while (filled < buf.byteLength) {
          const { bytesRead } = await handle.read(buf, filled, buf.byteLength - filled, at + filled)
          if (bytesRead === 0) throw new Error(`${name} changed while it was being read`)
          filled += bytesRead
        }
      })
      const out = {
        ...stored,
        name: String(name).slice(0, 255),
        type: String(type || 'application/octet-stream').slice(0, 100)
      }
      if (sound) out.sound = readSound(sound)
      if (picture) {
        const plain = b4a.from(picture.data, 'base64')
        const { width, height, length } = still
        out.still = readStill({ type: picture.type, size: plain.byteLength, width, height, length })
        if (!out.still) throw new Error('The picture of that file is not valid')
        await this.files.append(box.sealChunk(plain, unhex(stored.key), stored.count))
      }
      return out
    } finally {
      await handle.close()
    }
  }

  // Encrypts `size` bytes with a key of their own and adds them to the file store. `read` fills a
  // buffer with what is at a position.
  async _store(size, read) {
    const key = box.randomBytes(box.KEY)
    const start = this.files.length
    const count = Math.max(1, Math.ceil(size / CHUNK))
    const buf = b4a.alloc(CHUNK)
    for (let i = 0; i < count; i++) {
      const part = buf.subarray(0, Math.min(CHUNK, size - i * CHUNK))
      await read(part, i * CHUNK)
      await this.files.append(box.sealChunk(part, key, i))
    }
    return { start, count, key: hex(key), size }
  }

  async _fileOf(id, index) {
    const msg = await this._find(id)
    const body = msg && (await this._open(msg))
    const file = body && body.files[index]
    if (!file) throw new Error('That file is no longer there')
    this.copies.use(rules.originOf(msg))
    return { file, core: await this._filesOf(msg.device) }
  }

  async *_chunks({ file, core }) {
    const key = unhex(file.key)
    let left = file.size
    core.download({ start: file.start, end: file.start + file.count })
    for (let i = 0; i < file.count; i++) {
      const block = await core.get(file.start + i, { timeout: 30000 }).catch(() => {
        throw new Error('Nobody who has this file is online right now')
      })
      const plain = box.openChunk(block, key, i)
      left -= plain.byteLength
      yield plain
    }
    if (left !== 0) throw new Error('This file is damaged')
  }

  async saveFile({ id, index, to }) {
    return writeFile(to, this._chunks(await this._fileOf(id, index)))
  }

  // The bytes of a picture, a video or a sound, for showing it in the app.
  async readImage({ id, index }) {
    const source = await this._fileOf(id, index)
    if (source.file.size > MAX_PREVIEW) throw new Error('This file is too large to show')
    return this._readAll(source)
  }

  // The still picture of a video or the cover of a sound. It is fetched without the file, and does not count as opening it.
  async readStill({ id, index }) {
    const msg = await this._find(id)
    const body = msg && (await this._bodyOf(msg))
    const file = body && body.files[index]
    const still = file && readStill(file.still)
    if (!still) throw new Error('That picture is no longer there')
    const core = await this._filesOf(msg.device)
    const block = await core.get(file.start + file.count, { timeout: 30000 }).catch(() => {
      throw new Error('Nobody who has this file is online right now')
    })
    const plain = box.openChunk(block, unhex(file.key), file.count)
    return { type: still.type, data: b4a.toString(plain, 'base64') }
  }

  // The picture of the preview of a link.
  async readPreview({ id }) {
    const msg = await this._find(id)
    const body = msg && (await this._bodyOf(msg))
    const file = body && viewPreview(msg, body) && previewFile(msg, body)
    if (!file) throw new Error('That picture is no longer there')
    const { type, key } = body.preview.image
    const core = await this._filesOf(msg.device)
    const block = await core.get(file.start, { timeout: 30000 }).catch(() => {
      throw new Error('Nobody who has this picture is online right now')
    })
    return { type, data: b4a.toString(box.openChunk(block, unhex(key), 0), 'base64') }
  }

  async _readAll(source) {
    const parts = []
    for await (const chunk of this._chunks(source)) parts.push(chunk)
    return { type: source.file.type, data: b4a.toString(b4a.concat(parts), 'base64') }
  }

  // Files are always read from the store that their device registered on joining, so a message can
  // never point at, or erase, somebody else's files.
  async _filesOf(device) {
    if (device === this.device) return this.files
    if (!this._cores.has(device)) {
      const record = await this._get(keys.device(device))
      if (!record) return null
      const core = this.store.get({ key: unhex(record.files) })
      this._cores.set(device, core)
    }
    const core = this._cores.get(device)
    await core.ready()
    return core
  }

  // ---- Keys and storage ----

  // The person this device belongs to, or null while that is not known yet. `active` tells
  // whether this device may still act for them.
  async _self() {
    const device = await this._get(keys.device(this.device))
    if (device === null) return null
    this.me = device.member
    const member = await this._get(keys.member(device.member))
    return { ...member, active: device.status === 'active', deviceStatus: device.status }
  }

  // Fails if the rules did not accept what was just written. A device that is catching up can
  // lose sight of its own latest writes for a moment, so this looks more than once.
  async _expect(key, ok, message) {
    for (let i = 0; i < 20; i++) {
      if (ok(await this._get(key))) return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(message)
  }

  async _append(op) {
    const me = this.base && (await this._self())
    // While Autobase puts the history in a new order, it takes back that this device was let in, and
    // for that moment `writable` is false. So wait until it is done.
    if (me && me.active) {
      for (let i = 0; i < 10 && !this.base.writable; i++) await this.base.update()
    }
    // The very first operation is the one that creates the community and its owner.
    if (!this.base || !this.base.writable || (op.t !== 'init' && (!me || !me.active))) {
      throw new Error('You are not a member of this community')
    }
    await this.base.append(rules.encode(op))
    await this.base.update()
  }

  async _appendSealed(op, body) {
    const me = await this._self()
    if (!me || !me.active) throw new Error('You are not a member of this community')
    const { epoch } = await this._meta()
    const key = await this._key(epoch)
    if (key === null) throw new Error(NO_KEY)
    return this._append({ ...op, epoch, box: box.seal(body, key) })
  }

  // A fresh community key for every active device, except those that `without` picks out.
  async _nextEpoch(without = () => false) {
    const key = box.randomBytes(box.KEY)
    const grants = {}
    for (const d of await this._devices()) {
      if (d.status === 'active' && !without(d)) grants[d.key] = box.wrapKey(key, d.boxKey)
    }
    return { id: box.randomId(), grants }
  }

  async _key(epoch) {
    if (this._keyring.has(epoch)) return this._keyring.get(epoch)
    const sealed = await this._get(keys.grant(this.device, epoch))
    const key = sealed && box.unwrapKey(sealed, this.boxKeyPair)
    if (!key) return null
    this._keyring.set(epoch, key)
    return key
  }

  async _open(record) {
    const key = await this._key(record.epoch)
    return key && box.open(record.box, key)
  }

  // The content of a message, or null without its key. Another member's app wrote it, and a
  // broken one must not stop the rest of the room from showing.
  async _bodyOf(msg) {
    const body = await this._open(msg)
    if (!isObject(body)) return null
    const files = Array.isArray(body.files) ? body.files : []
    return {
      ...body,
      ...(await renewTags(asText(body.text, MAX_TEXT), body.mentions, (key) => this._tagName(key))),
      files: files.map((f) => (isObject(f) ? f : {}))
    }
  }

  // The text with the names in tags as its writer put them. Copies of a message have these, because otherwise
  // each new name of somebody in it would look like an edit.
  async _writtenText(msg) {
    const body = await this._open(msg)
    return isObject(body) ? asText(body.text, MAX_TEXT) : null
  }

  // The name to show in a tag, or null for somebody who is not shown here. Their name then stays the text
  // that it is.
  async _tagName(key) {
    const member = await this._get(keys.member(key))
    if (member === null || (await this._hides(key))) return null
    const profile = await this._open(member.profile)
    return (profile && profile.name) || null
  }

  // Who is tagged in a text, of the people that its writer `picked`. The name of anybody else, such as
  // somebody who was blocked meanwhile, is only text.
  async _tagsFor(text, picked) {
    const out = []
    for (const tag of tagsIn(text, picked)) {
      const member = await this._get(keys.member(tag.key))
      if (member && member.status === 'active' && tag.key !== this.me && !(await this._hides(tag.key))) out.push(tag)
    }
    return out.length ? out : undefined
  }

  async _nameOf(member) {
    const profile = member && (await this._open(member.profile))
    return (profile && profile.name) || 'Unknown'
  }

  _members() {
    return this._list('member/')
  }

  _devices() {
    return this._list('device/')
  }

  async _list(prefix) {
    const out = []
    for await (const { key, value } of this.base.view.createReadStream(range(prefix))) {
      out.push({ key: key.slice(prefix.length), ...value })
    }
    return out
  }

  async _epochIds() {
    const out = []
    for await (const { key } of this.base.view.createReadStream(range('epoch/'))) {
      out.push(key.slice('epoch/'.length))
    }
    return out
  }

  _meta() {
    return this._get(keys.meta)
  }

  async _get(key) {
    const node = await this.base.view.get(key)
    return node === null ? null : node.value
  }

  _peers() {
    return this.swarm ? this.swarm.connections.size : 0
  }

  _localPath() {
    return path.join(this.dir, 'local.json')
  }

  _save(changes) {
    this.local = { ...this.local, ...changes, format: FORMAT }
    const { local } = this
    const run = this._saving.then(() => writeJson(this._localPath(), local))
    this._saving = run.catch(noop)
    return run
  }
}

function inviteId(publicKey) {
  const [, , NS_INVITE_ID] = crypto.namespace('blind-pairing', 8)
  return crypto.hash([NS_INVITE_ID, publicKey])
}

const OLD_RULES = 'This works here once the owner of the community has updated the app'
const NO_KEY = 'Waiting for a moderator to come online and share the new key'
const NOT_VOUCHED =
  'This device is still being linked. Open the app on a device you already use, and try again'

const locatorOfInvite = (invite) =>
  hex(identity.locatorOf(BlindPairing.decodeInvite(z32.decode(invite)).discoveryKey))

// Reads an invite code. The locator says which community it is for.
function parseInvite(code) {
  code = String(code || '').trim()
  if (code.startsWith(LINK + '.')) {
    throw new Error('That is a code for linking a device. Use "Link this device" instead')
  }
  try {
    return { code, locator: locatorOfInvite(code) }
  } catch {
    throw new Error('That invite code is not valid')
  }
}

// Reads a code that links a device.
function parseLink(code) {
  const [kind, member, invite] = String(code || '').trim().split('.')
  try {
    if (kind === LINK && isKey(member)) return { member, invite, locator: locatorOfInvite(invite) }
  } catch {}
  throw new Error('That device code is not valid')
}

const iconOf = (info) => (isObject(info) ? readRef(info.icon) : null)
const bannerOf = (info) => (isObject(info) ? readRef(info.banner) : null)
// Another member's app wrote them, so nothing about their shape is certain.
function sectionsOf(info) {
  const sections = new Map()
  for (const s of isObject(info) && Array.isArray(info.sections) ? info.sections : []) {
    if (!isObject(s) || !isId(s.id) || !asText(s.name, 64).trim()) continue
    if (sections.size < MAX_SECTIONS) sections.set(s.id, { id: s.id, name: asText(s.name, 64) })
  }
  return [...sections.values()]
}
const idsIn = (body, name) => [...new Set(isObject(body) && Array.isArray(body[name]) ? body[name].filter((id) => typeof id === 'string') : [])]
// The places without a section are last until somebody moves them, also below sections added later.
const placed = (order) => (String(order.slice(-GROUPS.length)) === String(GROUPS) ? order.slice(0, -GROUPS.length) : order)
const groupOf = ({ kind, section }) => section || kind
// The list with `id` right before another one, or at the end.
function moved(list, id, before) {
  if (before === id) return list
  const rest = list.filter((other) => other !== id)
  const at = rest.indexOf(before)
  rest.splice(at < 0 ? rest.length : at, 0, id)
  return rest
}

// Gives each room its `place` in the list. A section keeps the order that somebody gave it, with rooms
// from later at its end. The others have what was active last first, and channels before rooms.
function placeRooms(rooms, order) {
  const at = new Map(order.map((id, i) => [id, i]))
  const inOrder = new Set(rooms.filter((r) => at.has(r.id)).map(groupOf))
  const compare = (a, b) => {
    if (!inOrder.has(groupOf(a))) return a.kind === b.kind ? b.ts - a.ts : a.kind === 'channel' ? -1 : 1
    const [x, y] = [a, b].map((r) => (at.has(r.id) ? at.get(r.id) : Infinity))
    return x === y ? a.created - b.created : x - y
  }
  const groups = new Map()
  for (const r of rooms) groups.set(groupOf(r), [...(groups.get(groupOf(r)) || []), r])
  for (const group of groups.values()) group.sort(compare).forEach((r, i) => (r.place = i))
}
const timeOf = (time) => (Number.isSafeInteger(time) ? Math.max(time, 0) : 0)
const pictureTimeOf = (profile) => (isObject(profile) ? timeOf(profile.pictureTime) : 0)
const bioTimeOf = (profile) => (isObject(profile) ? timeOf(profile.bioTime) : 0)
// What a member wrote about themselves, unless it was removed by a mod, an admin or the owner.
const bioOf = (member, profile) =>
  bioTimeOf(profile) > (member.noPicture || 0) ? asText(profile.bio, MAX_BIO).trim() : ''
const checkBio = (bio) => within(bio, MAX_BIO, 'The text')

// Whether a removed message was removed by the person who wrote it, or a forward went together with an
// original that was.
const removedByAuthor = (msg) => msg.removed.by === msg.from || msg.removed.own === true

// Whether someone sees that a mod, an admin or the owner removed a message, and who it was.
const canReview = (me) => !!me && me.active && rules.canRunRooms(me)

function roomDetails(name, about, section) {
  const details = { name: clean(name, 64, 'Enter a name'), about: String(about || '').trim().slice(0, 300) }
  if (isId(section)) details.section = section
  return details
}

const viewFile = ({ name, type, size, still, sound }) => ({
  name: asText(name, 255) || 'File',
  type: asText(type, 100),
  size: Number(size) || 0,
  still: readStill(still),
  sound: readSound(sound)
})
const isPreviewed = ({ type, size }) => PREVIEWED.includes(type) && size <= MAX_PREVIEW

// Where the picture of a message's preview is stored, or null if it has none.
function previewFile(msg, body) {
  const image = !msg.poll && body && isObject(body.preview) ? body.preview.image : null
  if (!isObject(image) || !isKey(image.key) || msg.files.length !== body.files.length + 1) return null
  const file = msg.files[body.files.length]
  return file.count === 1 ? file : null
}

function viewPreview(msg, body) {
  const preview = !msg.poll && body ? readPreview(body.preview, body.text) : null
  if (!preview || !preview.image || previewFile(msg, body)) return preview
  return preview.title ? { ...preview, image: null } : null
}

function checkKeep(keep) {
  if (rules.newKeep(keep) === undefined) throw new Error('Choose a time limit from 1 to 999')
}

function clean(value, max, message) {
  value = String(value || '').replace(/\s+/g, ' ').trim()
  if (!value) throw new Error(message)
  return value.slice(0, max)
}

// Text that another member wrote: always a string, whatever they sent.
const asText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')

function within(value, max, what) {
  value = String(value || '').trim()
  if (value.length > max) throw new Error(`${what} can have up to ${max} characters`)
  return value
}

const isObject = (v) => typeof v === 'object' && v !== null
const isKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const isId = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)

function noop() {}

Object.assign(module.exports, { parseInvite, parseLink, clean, checkBio, NOT_VOUCHED })
