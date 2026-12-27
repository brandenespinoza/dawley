const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const Autobase = require('autobase')
const BlindPairing = require('blind-pairing')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const Hyperswarm = require('hyperswarm')
const Wakeup = require('protomux-wakeup')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const z32 = require('z32')
const box = require('./crypto')
const rules = require('./rules')

const { keys, range } = rules
const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')

const CHUNK = 64 * 1024
const MAX_FILE = 100 * 1024 * 1024
const MAX_TEXT = 8000

// One community on one device: the shared log, the connections and the file store.
// It has no dependency on Electron and runs on both Bare and Node.js.
//
// Events: 'update' when anything visible may have changed, 'error' for background failures.
module.exports = class Community extends EventEmitter {
  constructor(dir, { bootstrap, mirror = false, maintainDelay = 3000 } = {}) {
    super()
    this.dir = dir
    this.bootstrap = bootstrap
    this.mirror = mirror
    this.maintainDelay = maintainDelay
    this.local = {} // this device's own settings; never shared
    this.base = null
    this.closed = false
    this._keyring = new Map()
    this._cleared = new Set()
    this._mirrored = new Set()
    this._cores = new Map()
    this._maintainTimer = null
    this._mirrorTimer = null
    this._uploads = Promise.resolve()
    this._saving = Promise.resolve()
  }

  async open() {
    await fs.promises.mkdir(this.dir, { recursive: true })
    try {
      this.local = JSON.parse(await fs.promises.readFile(this._localPath(), 'utf8'))
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    this.store = new Corestore(path.join(this.dir, 'store'))
    await this.store.ready()

    const secret = await this.store.createKeyPair('aavant/box')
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
      conn.on('close', () => this._changed())
      this.store.replicate(conn)
      this.wakeup.addStream(conn)
      this._changed()
    })
    this.pairing = new BlindPairing(this.swarm)

    if (this.local.key) await this._openBase(unhex(this.local.key), unhex(this.local.encryptionKey))
    else if (this.local.joining) this._pair(this.local.joining)
  }

  async close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this._maintainTimer)
    clearTimeout(this._mirrorTimer)
    if (this.candidate) await this.candidate.close().catch(noop)
    if (this.member) await this.member.close().catch(noop)
    await this.pairing.close()
    await this.swarm.destroy()
    if (this.base) await this.base.close()
    await this.store.close()
    await this._saving
  }

  // ---- Starting and joining ----

  async create({ community, name }) {
    if (this.base || this.local.joining) throw new Error('This device already has a community')
    community = clean(community, 64, 'Enter a community name')
    name = clean(name, 48, 'Enter your name')
    await this._openBase(null, null)
    const id = box.randomId()
    const key = box.randomBytes(box.KEY)
    await this._append({
      t: 'init',
      boxKey: hex(this.boxKeyPair.publicKey),
      files: hex(this.files.key),
      epoch: { id, grants: { [this.me]: box.wrapKey(key, hex(this.boxKeyPair.publicKey)) } },
      box: box.seal({ name: community }, key),
      profile: box.seal({ name }, key),
      ts: Date.now()
    })
    await this._save({
      key: hex(this.base.key),
      encryptionKey: hex(this.base.encryptionKey)
    })
    this._changed()
  }

  async join({ invite, name }) {
    if (this.base) throw new Error('This device already has a community')
    name = clean(name, 48, 'Enter your name')
    invite = String(invite || '').trim()
    try {
      BlindPairing.decodeInvite(z32.decode(invite))
    } catch {
      throw new Error('That invite code is not valid')
    }
    await this.cancelJoin()
    await this._save({ joining: { invite, name } })
    this._pair(this.local.joining)
    this._changed()
  }

  async cancelJoin() {
    if (this.base) return
    if (this.candidate) await this.candidate.close().catch(noop)
    this.candidate = null
    await this._save({ joining: null })
    this._changed()
  }

  async _pair({ invite, name }) {
    try {
      const core = Autobase.getLocalCore(this.store)
      await core.ready()
      const key = hex(core.key)
      await core.close()

      const decoded = BlindPairing.decodeInvite(z32.decode(invite))
      const signer = crypto.keyPair(decoded.seed)
      const request = {
        invite: hex(inviteId(signer.publicKey)),
        key,
        boxKey: hex(this.boxKeyPair.publicKey),
        files: hex(this.files.key)
      }
      request.sig = hex(crypto.sign(rules.joinPayload(request), signer.secretKey))
      request.name = name

      if (this.closed || !this.local.joining || this.local.joining.invite !== invite) return
      this.candidate = this.pairing.addCandidate({
        invite: z32.decode(invite),
        userData: b4a.from(JSON.stringify(request)),
        onadd: async (result) => {
          await this._openBase(result.key, result.encryptionKey)
          await this._save({
            key: hex(result.key),
            encryptionKey: hex(result.encryptionKey),
            joining: null
          })
          this._changed()
        }
      })
      this.candidate.on('error', (err) => this.emit('error', err))
    } catch (err) {
      this.emit('error', err)
    }
  }

  // Any online member can let in someone who holds a valid invite. The community's rules check
  // the invite signature again on every peer, so this does not rely on trusting the member.
  async _admit(candidate) {
    const invite = await this._get(keys.invite(hex(candidate.inviteId)))
    if (invite === null) return
    candidate.open(unhex(invite.publicKey))
    const req = JSON.parse(b4a.toString(candidate.userData))
    const existing = /^[0-9a-f]{64}$/.test(req.key) && (await this._get(keys.member(req.key)))
    if (existing && existing.status !== 'active') return candidate.deny()

    if (!existing) {
      const meta = await this._meta()
      const key = await this._key(meta.epoch)
      if (key === null) return
      const grants = {}
      for (const id of await this._epochIds()) {
        const old = await this._key(id)
        if (old) grants[id] = box.wrapKey(old, req.boxKey)
      }
      await this._append({
        t: 'join',
        invite: hex(candidate.inviteId),
        key: req.key,
        boxKey: req.boxKey,
        files: req.files,
        sig: req.sig,
        grants,
        profile: {
          epoch: meta.epoch,
          box: box.seal({ name: clean(req.name, 48, 'A name is required') }, key)
        },
        ts: Date.now()
      })
      const added = await this._get(keys.member(req.key))
      if (!added || added.status !== 'active') return candidate.deny()
    }
    candidate.confirm({ key: this.base.key, encryptionKey: this.base.encryptionKey })
  }

  async _openBase(key, encryptionKey) {
    const base = new Autobase(this.store, key, {
      encrypt: true,
      encryptionKey,
      wakeup: this.wakeup,
      valueEncoding: 'binary',
      ackInterval: 1000,
      open: (store) =>
        new Hyperbee(store.get('view'), {
          extension: false,
          keyEncoding: 'utf-8',
          valueEncoding: 'json'
        }),
      apply: rules.apply
    })
    base.on('error', (err) => this.emit('error', err))
    await base.ready()
    this.base = base
    this.me = hex(base.local.key)
    base.on('update', () => this._changed())
    base.on('writable', () => this._changed())

    this.swarm.join(base.discoveryKey)
    this.member = this.pairing.addMember({
      discoveryKey: base.discoveryKey,
      onadd: (candidate) => this._admit(candidate).catch((err) => this.emit('error', err))
    })
    this._changed()
  }

  _changed() {
    if (this.closed) return
    this.emit('update')
    if (!this.base) return
    // The always-on peer fetches files at once, because their sender may be about to go offline.
    if (this.mirror && !this._mirrorTimer) {
      this._mirrorTimer = setTimeout(() => {
        this._mirrorTimer = null
        this._mirrorFiles().catch((err) => {
          if (!this.closed) this.emit('error', err)
        })
      }, 50)
    }
    if (this._maintainTimer) return
    // A random delay keeps several moderators from all doing the same housekeeping at once.
    const delay = this.maintainDelay * (0.3 + Math.random())
    this._maintainTimer = setTimeout(() => {
      this._maintaining = this._maintain()
        .catch((err) => {
          if (!this.closed) this.emit('error', err)
        })
        .then(() => {
          this._maintainTimer = null
        })
    }, delay)
  }

  // Housekeeping: replace a community key that a former member holds, pass keys to members who
  // are missing one, and erase the files of deleted messages.
  async _maintain() {
    const meta = await this._meta()
    if (meta === null) return
    const me = await this._get(keys.member(this.me))
    if (me && me.role === 'owner' && meta.settling.length && this.base.isIndexer) {
      await this._append({ t: 'settle' })
    }
    if (this.base.writable && me && me.status === 'active' && rules.canModerate(me)) {
      if (meta.rotate) await this._append({ t: 'rotate', next: await this._nextEpoch() })
      const epochs = await this._epochIds()
      for (const member of await this._members()) {
        if (member.status !== 'active' || member.grants >= epochs.length) continue
        for (const epoch of epochs) {
          if ((await this._get(keys.grant(member.key, epoch))) !== null) continue
          const key = await this._key(epoch)
          if (key) {
            const sealed = box.wrapKey(key, member.boxKey)
            await this._append({ t: 'grant', key: member.key, epoch, sealed })
          }
        }
      }
    }

    for await (const { key, value } of this.base.view.createReadStream(range('gone/'))) {
      if (this._cleared.has(key)) continue
      const core = await this._filesOf(value.from)
      for (const f of value.files) if (core) await core.clear(f.start, f.start + f.count)
      this._cleared.add(key)
    }
  }

  async _mirrorFiles() {
    for await (const { key, value } of this.base.view.createReadStream(range('file/'))) {
      if (this._mirrored.has(key)) continue
      this._mirrored.add(key)
      const core = await this._filesOf(value.from)
      for (const f of value.files) core.download({ start: f.start, end: f.start + f.count })
    }
  }

  // ---- Reading ----

  async state() {
    if (!this.base) {
      return { status: this.local.joining ? 'joining' : 'new', peers: this._peers() }
    }
    const meta = await this._meta()
    const me = meta && (await this._get(keys.member(this.me)))
    if (!me) return { status: 'syncing', peers: this._peers() }
    if (me.status !== 'active') return { status: me.status, peers: this._peers() }

    const info = await this._open(meta.info)
    const members = []
    for (const m of await this._members()) {
      if (m.status !== 'active') continue
      members.push({
        key: m.key,
        name: await this._nameOf(m),
        role: m.role,
        joined: m.ts,
        canRemove: m.key !== this.me && rules.canRemove(me, m)
      })
    }

    const rooms = []
    for await (const { value: room } of this.base.view.createReadStream(range('room/'))) {
      if (room.deleted) continue
      const details = (await this._open(room)) || {}
      const { last, unread } = await this._activity(room)
      rooms.push({
        id: room.id,
        kind: room.kind,
        name: details.name || 'Locked',
        about: details.about || '',
        comments: room.comments,
        ts: last ? last.ts : room.ts,
        last,
        unread,
        canPost: rules.canPost(me, room),
        canPin: room.kind === 'channel' ? rules.canRunRooms(me) : rules.canModerate(me),
        pin: room.pin ? await this.message(room.pin) : null
      })
    }
    rooms.sort((a, b) => b.ts - a.ts)

    return {
      status: this.base.writable ? 'ready' : 'syncing',
      peers: this._peers(),
      community: info ? info.name : 'Community',
      me: { key: this.me, name: await this._nameOf(me), role: me.role },
      canRunRooms: rules.canRunRooms(me),
      canModerate: rules.canModerate(me),
      isOwner: me.role === 'owner',
      locked: (await this._key(meta.epoch)) === null,
      members,
      rooms
    }
  }

  // The newest `limit` messages of a room, or of a channel post's comments, oldest first.
  async messages({ room, parent, limit = 60 }) {
    const me = await this._get(keys.member(this.me))
    const out = []
    let more = false
    const opts = { ...range('msg/' + (parent || room) + '/'), reverse: true }
    for await (const { value } of this.base.view.createReadStream(opts)) {
      if (value.deleted) continue
      if (out.length === limit) {
        more = true
        break
      }
      out.push(await this._view(value, me))
    }
    return { messages: out.reverse(), more }
  }

  async message(id) {
    const at = await this._get(keys.id(id))
    const value = at && (await this._get(keys.message(at.stream, at.n)))
    if (!value || value.deleted) return null
    return this._view(value, await this._get(keys.member(this.me)), false)
  }

  async search({ text, limit = 50 }) {
    const needle = String(text || '').trim().toLowerCase()
    if (!needle) return []
    const found = []
    for await (const { value } of this.base.view.createReadStream(range('msg/'))) {
      if (value.deleted) continue
      const room = await this._get(keys.room(value.room))
      if (!room || room.deleted) continue
      const body = await this._open(value)
      if (body && body.text.toLowerCase().includes(needle)) found.push(value)
    }
    found.sort((a, b) => b.ts - a.ts)
    const me = await this._get(keys.member(this.me))
    return Promise.all(found.slice(0, limit).map((m) => this._view(m, me, false)))
  }

  async _view(msg, me, withReply = true) {
    const author = await this._get(keys.member(msg.from))
    const own = msg.from === this.me
    const body = await this._open(msg)
    return {
      id: msg.id,
      room: msg.room,
      parent: msg.parent || null,
      from: msg.from,
      name: await this._nameOf(author),
      role: author.status === 'active' ? author.role : author.status,
      ts: msg.ts,
      own,
      locked: body === null,
      text: body ? body.text : '',
      files: body
        ? body.files.map(({ name, type, size }) => ({ name, type, size }))
        : [],
      edited: !!msg.edited,
      comments: msg.comments,
      reactions: msg.reactions.map((r) => ({
        emoji: r.emoji,
        count: r.by.length,
        mine: r.by.includes(this.me)
      })),
      canDelete: rules.canDelete(me, author, own),
      reply: msg.reply && withReply ? await this.message(msg.reply) : null,
      replyGone: !!msg.reply && withReply && (await this.message(msg.reply)) === null
    }
  }

  async _activity(room) {
    const read = (this.local.read && this.local.read[room.id]) || 0
    let last = null
    let unread = 0
    const opts = { ...range('msg/' + room.id + '/'), reverse: true }
    for await (const { value, key } of this.base.view.createReadStream(opts)) {
      const isUnread = Number(key.slice(key.lastIndexOf('/') + 1)) >= read
      if (last && (!isUnread || unread >= 99)) break
      if (value.deleted) continue
      if (!last) {
        const body = await this._open(value)
        last = {
          id: value.id,
          ts: value.ts,
          own: value.from === this.me,
          name: await this._nameOf(await this._get(keys.member(value.from))),
          text: body ? body.text : '',
          files: body ? body.files.length : 0
        }
      }
      if (isUnread && value.from !== this.me) unread++
    }
    return { last, unread }
  }

  async markRead({ room }) {
    const value = await this._get(keys.room(room))
    if (!value || value.deleted) return
    const read = this.local.read || {}
    if (read[room] === value.n) return
    await this._save({ read: { ...read, [room]: value.n } })
    this._changed()
  }

  // ---- Writing ----

  async send({ room, parent, reply, text = '', files = [] }) {
    text = String(text).trim()
    if (!text && files.length === 0) throw new Error('Write a message first')
    if (text.length > MAX_TEXT) throw new Error(`Messages can have up to ${MAX_TEXT} characters`)
    if (files.length > rules.MAX_FILES) {
      throw new Error(`You can attach up to ${rules.MAX_FILES} files`)
    }
    const uploaded = []
    for (const file of files) uploaded.push(await this._upload(file))
    const id = box.randomId()
    const op = { t: 'message', id, room, ts: Date.now() }
    if (parent) op.parent = parent
    if (reply) op.reply = reply
    if (uploaded.length) op.files = uploaded.map(({ start, count }) => ({ start, count }))
    await this._appendSealed(op, { text, files: uploaded })
    if ((await this._get(keys.id(id))) === null) throw new Error('You cannot post here')
    return id
  }

  async edit({ id, text }) {
    text = String(text).trim()
    const at = await this._get(keys.id(id))
    const msg = at && (await this._get(keys.message(at.stream, at.n)))
    const body = msg && !msg.deleted ? await this._open(msg) : null
    if (!body) throw new Error('That message is no longer there')
    if (!text && body.files.length === 0) throw new Error('A message cannot be empty')
    if (text.length > MAX_TEXT) throw new Error(`Messages can have up to ${MAX_TEXT} characters`)
    await this._appendSealed({ t: 'edit', id }, { ...body, text })
  }

  remove({ id }) {
    return this._append({ t: 'delete', id })
  }

  react({ id, emoji, on }) {
    return this._append({ t: 'react', id, emoji, on: !!on })
  }

  pin({ id, on }) {
    return this._append({ t: 'pin', id, on: !!on })
  }

  async createRoom({ kind, name, about, comments }) {
    const id = box.randomId()
    const op = { t: 'room', id, kind, comments: comments !== false, ts: Date.now() }
    await this._appendSealed(op, roomDetails(name, about))
    if ((await this._get(keys.room(id))) === null) throw new Error('Only admins can do that')
    return id
  }

  editRoom({ id, name, about, comments }) {
    const op = { t: 'room-edit', id, comments: comments !== false }
    return this._appendSealed(op, roomDetails(name, about))
  }

  deleteRoom({ id }) {
    return this._append({ t: 'room-delete', id })
  }

  setCommunity({ name }) {
    return this._appendSealed(
      { t: 'community' },
      { name: clean(name, 64, 'Enter a community name') }
    )
  }

  setProfile({ name }) {
    return this._appendSealed({ t: 'profile' }, { name: clean(name, 48, 'Enter your name') })
  }

  async setRole({ key, role }) {
    await this._append({ t: 'role', key, role })
    const member = await this._get(keys.member(key))
    if (!member || member.role !== role) throw new Error('That role could not be changed')
  }

  async transferOwnership({ key }) {
    await this._append({ t: 'transfer', key })
    const member = await this._get(keys.member(key))
    if (!member || member.role !== 'owner') throw new Error('Ownership could not be transferred')
  }

  async removeMember({ key }) {
    await this._checkSettled(key)
    await this._append({ t: 'remove', key, next: await this._nextEpoch(key) })
    const member = await this._get(keys.member(key))
    if (!member || member.status !== 'removed') throw new Error('You cannot remove that member')
  }

  async leave() {
    const me = await this._get(keys.member(this.me))
    if (me && me.role === 'owner') throw new Error('Transfer ownership before you leave')
    await this._checkSettled(this.me)
    if (me && me.status === 'active' && this.base.writable) await this._append({ t: 'leave' })
  }

  // A former owner has to stay until the new owner's device has taken over.
  async _checkSettled(key) {
    if ((await this._meta()).settling.includes(key)) {
      throw new Error('Ownership is still moving over. Try again after the new owner has been online')
    }
  }

  // The community's current invite. It can be used many times, until someone cancels it.
  async invite() {
    for await (const { value } of this.base.view.createReadStream(range('invite/'))) {
      const body = await this._open(value)
      if (body) return body.invite
    }
    return null
  }

  async createInvite() {
    const existing = await this.invite()
    if (existing) return existing
    const { id, invite, publicKey } = BlindPairing.createInvite(this.base.key)
    const code = z32.encode(invite)
    await this._appendSealed(
      { t: 'invite', id: hex(id), publicKey: hex(publicKey) },
      { invite: code }
    )
    if ((await this._get(keys.invite(hex(id)))) === null) {
      throw new Error('Only moderators and admins can invite people')
    }
    return code
  }

  async revokeInvites() {
    const ids = []
    for await (const { key } of this.base.view.createReadStream(range('invite/'))) {
      ids.push(key.slice('invite/'.length))
    }
    for (const id of ids) await this._append({ t: 'revoke', id })
  }

  // ---- Files ----

  // Encrypts a file with its own key and adds it to this member's file store.
  _upload(file) {
    const run = this._uploads.then(() => this._uploadNow(file))
    this._uploads = run.catch(noop)
    return run
  }

  async _uploadNow({ path: file, name, type }) {
    const handle = await fs.promises.open(file, 'r')
    try {
      const { size } = await handle.stat()
      if (size > MAX_FILE) throw new Error(`${name} is larger than 100 MB`)
      const key = box.randomBytes(box.KEY)
      const start = this.files.length
      const count = Math.max(1, Math.ceil(size / CHUNK))
      const buf = b4a.alloc(CHUNK)
      for (let i = 0; i < count; i++) {
        let filled = 0
        const want = Math.min(CHUNK, size - i * CHUNK)
        while (filled < want) {
          const { bytesRead } = await handle.read(buf, filled, want - filled, i * CHUNK + filled)
          if (bytesRead === 0) throw new Error(`${name} changed while it was being read`)
          filled += bytesRead
        }
        await this.files.append(box.sealChunk(buf.subarray(0, want), key, i))
      }
      return {
        start,
        count,
        key: hex(key),
        size,
        name: String(name).slice(0, 255),
        type: String(type || 'application/octet-stream').slice(0, 100)
      }
    } finally {
      await handle.close()
    }
  }

  async _fileOf(id, index) {
    const at = await this._get(keys.id(id))
    const msg = at && (await this._get(keys.message(at.stream, at.n)))
    const body = msg && !msg.deleted ? await this._open(msg) : null
    const file = body && body.files[index]
    if (!file) throw new Error('That file is no longer there')
    return { file, core: await this._filesOf(msg.from) }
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
    const source = await this._fileOf(id, index)
    // Write beside the target first, so a failed download never leaves a broken file there.
    const partial = to + '.aavant-part'
    const handle = await fs.promises.open(partial, 'w')
    try {
      let at = 0
      for await (const chunk of this._chunks(source)) {
        await handle.write(chunk, 0, chunk.byteLength, at)
        at += chunk.byteLength
      }
      await handle.close()
      await fs.promises.rename(partial, to)
    } catch (err) {
      await handle.close().catch(noop)
      await fs.promises.unlink(partial).catch(noop)
      throw err
    }
  }

  // The bytes of a picture, for showing it in the app.
  async readImage({ id, index }) {
    const source = await this._fileOf(id, index)
    if (source.file.size > 20 * 1024 * 1024) throw new Error('This picture is too large to preview')
    const parts = []
    for await (const chunk of this._chunks(source)) parts.push(chunk)
    return { type: source.file.type, data: b4a.toString(b4a.concat(parts), 'base64') }
  }

  // Files are always read from the store that their author registered on joining, so a message
  // can never point at, or erase, somebody else's files.
  async _filesOf(member) {
    if (member === this.me) return this.files
    if (!this._cores.has(member)) {
      const record = await this._get(keys.member(member))
      if (!record) return null
      const core = this.store.get({ key: unhex(record.files) })
      this._cores.set(member, core)
    }
    const core = this._cores.get(member)
    await core.ready()
    return core
  }

  // ---- Keys and storage ----

  async _append(op) {
    const me = this.base && (await this._get(keys.member(this.me)))
    // The very first operation is the one that creates the community and its owner.
    if (!this.base || !this.base.writable || (op.t !== 'init' && (!me || me.status !== 'active'))) {
      throw new Error('You are not a member of this community')
    }
    await this.base.append(rules.encode(op))
    await this.base.update()
  }

  async _appendSealed(op, body) {
    const { epoch } = await this._meta()
    const me = await this._get(keys.member(this.me))
    if (!me || me.status !== 'active') throw new Error('You are not a member of this community')
    const key = await this._key(epoch)
    if (key === null) throw new Error('Waiting for a moderator to come online and share the new key')
    return this._append({ ...op, epoch, box: box.seal(body, key) })
  }

  // A fresh community key for every active member except `without`.
  async _nextEpoch(without = null) {
    const key = box.randomBytes(box.KEY)
    const grants = {}
    for (const m of await this._members()) {
      if (m.status === 'active' && m.key !== without) grants[m.key] = box.wrapKey(key, m.boxKey)
    }
    return { id: box.randomId(), grants }
  }

  async _key(epoch) {
    if (this._keyring.has(epoch)) return this._keyring.get(epoch)
    const sealed = await this._get(keys.grant(this.me, epoch))
    const key = sealed && box.unwrapKey(sealed, this.boxKeyPair)
    if (!key) return null
    this._keyring.set(epoch, key)
    return key
  }

  async _open(record) {
    const key = await this._key(record.epoch)
    return key && box.open(record.box, key)
  }

  async _nameOf(member) {
    const profile = member && (await this._open(member.profile))
    return (profile && profile.name) || 'Unknown'
  }

  async _members() {
    const out = []
    for await (const { key, value } of this.base.view.createReadStream(range('member/'))) {
      out.push({ key: key.slice('member/'.length), ...value })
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
    this.local = { ...this.local, ...changes }
    const data = JSON.stringify(this.local)
    const run = this._saving.then(async () => {
      const tmp = this._localPath() + '.tmp'
      await fs.promises.writeFile(tmp, data, { mode: 0o600 })
      await fs.promises.rename(tmp, this._localPath())
    })
    this._saving = run.catch(noop)
    return run
  }
}

function inviteId(publicKey) {
  const [, , NS_INVITE_ID] = crypto.namespace('blind-pairing', 8)
  return crypto.hash([NS_INVITE_ID, publicKey])
}

function roomDetails(name, about) {
  return { name: clean(name, 64, 'Enter a name'), about: String(about || '').trim().slice(0, 300) }
}

function clean(value, max, message) {
  value = String(value || '').replace(/\s+/g, ' ').trim()
  if (!value) throw new Error(message)
  return value.slice(0, max)
}

function noop() {}
