// The community's rules. Every peer runs this over the same ordered log of operations, and an
// operation that breaks a rule is ignored by everyone. The interface hides what a person may not
// do, but this file is what enforces it.
//
// It must stay deterministic: no clocks, no randomness, no local state. It must also never throw
// on bad input, because any member can append anything to their own log.

const b4a = require('b4a')
const crypto = require('hypercore-crypto')

const RANK = { user: 1, mod: 2, admin: 3, owner: 4 }
const MAX_BOX = 64 * 1024
const MAX_FILES = 10

const HEX32 = /^[0-9a-f]{64}$/
const HEX16 = /^[0-9a-f]{32}$/
const SEALED = /^[0-9a-f]{160}$/
const SIG = /^[0-9a-f]{128}$/

const isKey = (v) => typeof v === 'string' && HEX32.test(v)
const isId = (v) => typeof v === 'string' && HEX16.test(v)
const isBox = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_BOX
const isCount = (v) => Number.isSafeInteger(v) && v >= 0
const isTime = (v) => Number.isSafeInteger(v) && v > 0
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

const seqKey = (n) => String(n).padStart(12, '0')

const keys = {
  meta: 'meta',
  member: (k) => 'member/' + k,
  room: (id) => 'room/' + id,
  invite: (id) => 'invite/' + id,
  epoch: (id) => 'epoch/' + id,
  grant: (member, epoch) => 'grant/' + member + '/' + epoch,
  message: (stream, n) => 'msg/' + stream + '/' + seqKey(n),
  id: (id) => 'id/' + id,
  // Messages that have files, and the files of deleted messages, so peers can find them quickly.
  file: (id) => 'file/' + id,
  gone: (id) => 'gone/' + id
}

const range = (prefix) => ({ gt: prefix, lt: prefix + '~' })

function decode(buf) {
  try {
    const op = JSON.parse(b4a.toString(buf))
    return isObject(op) ? op : null
  } catch {
    return null
  }
}

const encode = (op) => b4a.from(JSON.stringify(op))

// What a joiner signs with the invite's secret. Any member can admit them, because everyone can
// check this signature against the public half of the invite.
function joinPayload(op) {
  return b4a.from(['aavant/join/1', op.invite, op.key, op.boxKey, op.files].join('\n'))
}

const canRunRooms = (m) => RANK[m.role] >= RANK.admin
const canModerate = (m) => RANK[m.role] >= RANK.mod
const canRemove = (actor, target) =>
  target.role !== 'owner' &&
  (canRunRooms(actor) || (actor.role === 'mod' && target.role === 'user'))
const canPost = (actor, room) => room.kind === 'room' || canRunRooms(actor)
const canDelete = (actor, author, own) =>
  own || canRunRooms(actor) || (actor.role === 'mod' && RANK[author.role] <= RANK.mod)

async function apply(nodes, view, host) {
  const b = view.batch({ update: false })
  for (const node of nodes) {
    if (node.value === null) continue
    const op = decode(node.value)
    if (op === null || !Object.hasOwn(ops, op.t)) continue
    const from = b4a.toString(node.from.key, 'hex')
    const meta = await read(b, keys.meta)

    if (op.t === 'init') {
      if (meta === null && b4a.equals(node.from.key, host.key)) await ops.init({ b, op, from, host })
      continue
    }

    const me = meta && (await read(b, keys.member(from)))
    if (!me || me.status !== 'active') continue
    await ops[op.t]({ b, op, from, me, meta, host })
  }
  await b.flush()
}

async function read(b, key) {
  const node = await b.get(key)
  return node === null ? null : node.value
}

async function getMessage(b, id) {
  if (!isId(id)) return null
  const at = await read(b, keys.id(id))
  if (at === null) return null
  const key = keys.message(at.stream, at.n)
  const msg = await read(b, key)
  if (msg === null || msg.deleted) return null
  const room = await getRoom(b, msg.room)
  return room && { key, msg, room }
}

async function getRoom(b, id) {
  if (!isId(id)) return null
  const room = await read(b, keys.room(id))
  return room && !room.deleted ? room : null
}

async function sealedOk(b, op) {
  return isBox(op.box) && isId(op.epoch) && (await read(b, keys.epoch(op.epoch))) !== null
}

// Records a new community key. If anyone who holds it is no longer a member, the community is
// marked as needing another one. That covers two moderators removing different people at once.
async function addEpoch(b, meta, epoch, by) {
  if (!isObject(epoch) || !isId(epoch.id) || !isObject(epoch.grants)) return false
  if ((await read(b, keys.epoch(epoch.id))) !== null) return false
  meta.epoch = epoch.id
  meta.epochs++
  meta.rotate = false
  await b.put(keys.epoch(epoch.id), { by })
  for (const [key, sealed] of Object.entries(epoch.grants)) {
    if (isKey(key)) await addGrant(b, meta, key, epoch.id, sealed)
  }
  return true
}

async function addGrant(b, meta, key, epoch, sealed) {
  if (!isId(epoch) || typeof sealed !== 'string' || !SEALED.test(sealed)) return
  const member = await read(b, keys.member(key))
  if (member === null) return
  if (member.status !== 'active') {
    if (epoch === meta.epoch) meta.rotate = true
    return
  }
  if ((await read(b, keys.epoch(epoch))) === null) return
  if ((await read(b, keys.grant(key, epoch))) !== null) return
  await b.put(keys.grant(key, epoch), sealed)
  member.grants++
  await b.put(keys.member(key), member)
}

async function dropInvites(b) {
  const all = []
  for await (const { key } of b.createReadStream(range('invite/'))) all.push(key)
  for (const key of all) await b.del(key)
}

const ops = {
  async init({ b, op, from }) {
    if (!isKey(op.boxKey) || !isKey(op.files) || !isObject(op.epoch) || !isId(op.epoch.id)) return
    if (!isBox(op.box) || !isBox(op.profile) || !isTime(op.ts)) return
    const meta = { epoch: null, epochs: 0, rotate: false, settling: [], info: { epoch: op.epoch.id, box: op.box } }
    await b.put(keys.member(from), {
      role: 'owner',
      status: 'active',
      boxKey: op.boxKey,
      files: op.files,
      profile: { epoch: op.epoch.id, box: op.profile },
      grants: 0,
      ts: op.ts
    })
    await addEpoch(b, meta, op.epoch, from)
    await b.put(keys.meta, meta)
  },

  async community({ b, op, me, meta }) {
    if (!canRunRooms(me) || !(await sealedOk(b, op))) return
    meta.info = { epoch: op.epoch, box: op.box }
    await b.put(keys.meta, meta)
  },

  async invite({ b, op, me, from }) {
    if (!canModerate(me) || !isKey(op.id) || !isKey(op.publicKey) || !(await sealedOk(b, op))) return
    await b.put(keys.invite(op.id), {
      publicKey: op.publicKey,
      epoch: op.epoch,
      box: op.box,
      by: from
    })
  },

  async revoke({ b, op, me }) {
    if (canModerate(me) && isKey(op.id)) await b.del(keys.invite(op.id))
  },

  async join({ b, op, from, meta, host }) {
    if (!isKey(op.invite) || !isKey(op.key) || !isKey(op.boxKey) || !isKey(op.files)) return
    if (typeof op.sig !== 'string' || !SIG.test(op.sig) || !isObject(op.grants)) return
    if (!isObject(op.profile) || !(await sealedOk(b, op.profile)) || !isTime(op.ts)) return
    const invite = await read(b, keys.invite(op.invite))
    if (invite === null) return
    const signer = b4a.from(invite.publicKey, 'hex')
    if (!crypto.verify(joinPayload(op), b4a.from(op.sig, 'hex'), signer)) return
    // A key that was ever a member is not admitted again, so a removed member stays removed.
    if ((await read(b, keys.member(op.key))) !== null) return

    await b.put(keys.member(op.key), {
      role: 'user',
      status: 'active',
      boxKey: op.boxKey,
      files: op.files,
      profile: { epoch: op.profile.epoch, box: op.profile.box },
      grants: 0,
      ts: op.ts,
      by: from
    })
    for (const [epoch, sealed] of Object.entries(op.grants)) {
      await addGrant(b, meta, op.key, epoch, sealed)
    }
    await b.put(keys.meta, meta)
    // Only the owner is an indexer. Removing a member therefore never takes away a device that the
    // community needs in order to settle its history. Ownership moves the job, see transfer.
    await host.addWriter(b4a.from(op.key, 'hex'), { indexer: false })
  },

  async profile({ b, op, from, me }) {
    if (!(await sealedOk(b, op))) return
    me.profile = { epoch: op.epoch, box: op.box }
    await b.put(keys.member(from), me)
  },

  async role({ b, op, me }) {
    if (!canRunRooms(me) || !isKey(op.key) || !['user', 'mod', 'admin'].includes(op.role)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || target.role === 'owner') return
    target.role = op.role
    await b.put(keys.member(op.key), target)
  },

  async transfer({ b, op, from, me, meta, host }) {
    if (me.role !== 'owner' || !isKey(op.key) || op.key === from) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active') return
    await b.put(keys.member(op.key), { ...target, role: 'owner' })
    await b.put(keys.member(from), { ...me, role: 'admin' })
    await host.addWriter(b4a.from(op.key, 'hex'), { indexer: true })
    if (!meta.settling.includes(from)) meta.settling.push(from)
    meta.settling = meta.settling.filter((k) => k !== op.key)
    await b.put(keys.meta, meta)
  },

  // Second half of a transfer. The former owner stops being an indexer only once the new owner
  // has taken over: swapping both in one step makes Autobase fail.
  async settle({ b, me, meta, host }) {
    if (me.role !== 'owner' || meta.settling.length === 0) return
    for (const key of meta.settling) {
      const member = await read(b, keys.member(key))
      if (member.status === 'active') await host.addWriter(b4a.from(key, 'hex'), { indexer: false })
    }
    meta.settling = []
    await b.put(keys.meta, meta)
  },

  async remove({ b, op, from, me, meta, host }) {
    if (!isKey(op.key) || op.key === from) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || !canRemove(me, target)) return
    if (meta.settling.includes(op.key)) return
    await b.put(keys.member(op.key), { ...target, status: 'removed', role: 'user', by: from })
    // Open invites are cancelled too, or the removed person could walk straight back in.
    await dropInvites(b)
    if (!(await addEpoch(b, meta, op.next, from))) meta.rotate = true
    await b.put(keys.meta, meta)
    await host.removeWriter(b4a.from(op.key, 'hex'))
  },

  async leave({ b, from, me, meta, host }) {
    if (me.role === 'owner' || meta.settling.includes(from)) return
    await b.put(keys.member(from), { ...me, status: 'left', role: 'user' })
    meta.rotate = true
    await b.put(keys.meta, meta)
    await host.removeWriter(b4a.from(from, 'hex'))
  },

  async rotate({ b, op, from, me, meta }) {
    if (!canModerate(me) || !meta.rotate) return
    if (await addEpoch(b, meta, op.next, from)) await b.put(keys.meta, meta)
  },

  async grant({ b, op, me, meta }) {
    if (!canModerate(me) || !isKey(op.key)) return
    await addGrant(b, meta, op.key, op.epoch, op.sealed)
    await b.put(keys.meta, meta)
  },

  async room({ b, op, me }) {
    if (!canRunRooms(me) || !isId(op.id) || !['room', 'channel'].includes(op.kind)) return
    if (!isTime(op.ts) || !(await sealedOk(b, op))) return
    if ((await read(b, keys.room(op.id))) !== null) return
    await b.put(keys.room(op.id), {
      id: op.id,
      kind: op.kind,
      epoch: op.epoch,
      box: op.box,
      comments: op.kind === 'channel' && op.comments !== false,
      pin: null,
      n: 0,
      ts: op.ts
    })
  },

  async 'room-edit'({ b, op, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRooms(me) || !(await sealedOk(b, op))) return
    room.epoch = op.epoch
    room.box = op.box
    if (room.kind === 'channel') room.comments = op.comments !== false
    await b.put(keys.room(op.id), room)
  },

  async 'room-delete'({ b, op, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRooms(me)) return
    await b.put(keys.room(op.id), { id: room.id, kind: room.kind, deleted: true })
  },

  async message({ b, op, from, me }) {
    if (!isId(op.id) || !isTime(op.ts) || !(await sealedOk(b, op))) return
    if (op.reply !== undefined && !isId(op.reply)) return
    const files = op.files === undefined ? [] : op.files
    if (!Array.isArray(files) || files.length > MAX_FILES) return
    if (!files.every((f) => isObject(f) && isCount(f.start) && isCount(f.count))) return
    if ((await read(b, keys.id(op.id))) !== null) return

    const room = await getRoom(b, op.room)
    if (!room) return
    let stream = room.id
    let n = 0
    if (op.parent === undefined) {
      if (!canPost(me, room)) return
      n = room.n++
      await b.put(keys.room(room.id), room)
    } else {
      // A comment on a channel post.
      const parent = await getMessage(b, op.parent)
      if (!parent || parent.msg.room !== room.id || parent.msg.parent || !room.comments) return
      stream = parent.msg.id
      n = parent.msg.n++
      parent.msg.comments++
      await b.put(parent.key, parent.msg)
    }

    const msg = {
      id: op.id,
      room: room.id,
      from,
      ts: op.ts,
      epoch: op.epoch,
      box: op.box,
      files: files.map((f) => ({ start: f.start, count: f.count })),
      reactions: [],
      n: 0,
      comments: 0
    }
    if (op.parent) msg.parent = op.parent
    if (op.reply) msg.reply = op.reply
    await b.put(keys.message(stream, n), msg)
    await b.put(keys.id(op.id), { stream, n })
    if (msg.files.length) await b.put(keys.file(op.id), { from, files: msg.files })
  },

  async edit({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || found.msg.from !== from || !(await sealedOk(b, op))) return
    if (!found.msg.parent && !canPost(me, found.room)) return
    found.msg.epoch = op.epoch
    found.msg.box = op.box
    found.msg.edited = true
    await b.put(found.key, found.msg)
  },

  async delete({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found) return
    const { key, msg, room } = found
    const author = await read(b, keys.member(msg.from))
    if (!canDelete(me, author, msg.from === from)) return
    await b.put(key, { id: msg.id, room: msg.room, from: msg.from, deleted: true })
    if (msg.files.length) {
      await b.del(keys.file(msg.id))
      await b.put(keys.gone(msg.id), { from: msg.from, files: msg.files })
    }
    if (room.pin === msg.id) {
      room.pin = null
      await b.put(keys.room(room.id), room)
    }
    if (msg.parent) {
      const parent = await getMessage(b, msg.parent)
      if (parent) {
        parent.msg.comments--
        await b.put(parent.key, parent.msg)
      }
    }
  },

  async react({ b, op, from }) {
    if (typeof op.emoji !== 'string' || op.emoji.length < 1 || op.emoji.length > 16) return
    const found = await getMessage(b, op.id)
    if (!found) return
    const { key, msg } = found
    let entry = msg.reactions.find((r) => r.emoji === op.emoji)
    if (op.on) {
      if (!entry) {
        if (msg.reactions.length >= 20) return
        entry = { emoji: op.emoji, by: [] }
        msg.reactions.push(entry)
      }
      if (!entry.by.includes(from)) entry.by.push(from)
    } else if (entry) {
      entry.by = entry.by.filter((k) => k !== from)
      if (entry.by.length === 0) msg.reactions = msg.reactions.filter((r) => r !== entry)
    }
    await b.put(key, msg)
  },

  async pin({ b, op, me }) {
    const found = await getMessage(b, op.id)
    if (!found || found.msg.parent) return
    if (!(found.room.kind === 'channel' ? canRunRooms(me) : canModerate(me))) return
    found.room.pin = op.on ? found.msg.id : found.room.pin === found.msg.id ? null : found.room.pin
    await b.put(keys.room(found.room.id), found.room)
  }
}

module.exports = {
  apply,
  encode,
  decode,
  keys,
  range,
  joinPayload,
  canRunRooms,
  canModerate,
  canRemove,
  canPost,
  canDelete,
  MAX_FILES
}
