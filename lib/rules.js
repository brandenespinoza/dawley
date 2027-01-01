// The community's rules. Every peer runs this over the same ordered log of operations, and an
// operation that breaks a rule is ignored by everyone. The interface hides what a person may not
// do, but this file is what enforces it.
//
// It must stay deterministic: no clocks, no randomness, no local state. It must also never throw
// on bad input, because any member can append anything to their own log.

const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { pointerOk } = require('./identity')

// The rules this version of the app knows. Raise it together with any change to what `apply` does
// with an operation, new kinds of operations included. Until the community is at the new level, see
// `level`, the change must have no effect: check `meta.level`. That way devices with an older
// version never read history in another way. They stop at the point where the level goes up, and go
// on from there once they are updated. Versions up to 0.1.2 don't do that.
//   2: report, report-dismiss
//   3: a new community key that comes too late is kept as well, see keepEpoch, and community-part
//   4: the same for a key by someone who lost the role or was shut out meanwhile, and a device that
//      was let in by someone who was shut out meanwhile still gets in, see applyLate
//   5: forward, and a note about everything that was taken back, see takeBack
//   6: the community's color theme, and what was deleted is never found any more, see read
const LEVEL = 6
const THEMES = 6 // the level from which a community can choose its color theme
const EXACT = 6 // the level from which nothing that was deleted is found
const FORWARDS = 5 // the level from which people can forward messages
const LATE = 4 // the level from which some of what a device wrote before it knew of this counts
const KEEP_EPOCHS = 3
const PARTS = 3 // the level from which each detail of the community is stored on its own
const REPORTS = 2 // the level from which people can report messages

const RANK = { user: 1, mod: 2, admin: 3, owner: 4 }
const MAX_BOX = 64 * 1024
const MAX_FILES = 10
const MAX_DEVICES = 10
const MAX_CHAIN = 16
const MAX_SIGNED_OUT = 100
const MAX_LATE_KEYS = 20
const MAX_LATE = 1024 * 1024 // bytes
const MAX_OPTIONS = 12
const MAX_DISMISSED = 1000
const DAY = 24 * 60 * 60 * 1000
const KEEP_UNITS = { day: DAY, week: 7 * DAY, month: 30 * DAY }
const MAX_KEEP = 999
// One for the question, one for each option and one for a quiz's explanation.
const MAX_POLL_FILES = MAX_OPTIONS + 2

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
  member: (id) => 'member/' + id,
  device: (k) => 'device/' + k,
  room: (id) => 'room/' + id,
  // The community's name, icon, banner, theme and order of sections, and each section.
  info: (part) => 'info/' + part,
  section: (id) => 'info/section/' + id,
  invite: (id) => 'invite/' + id,
  // What a device wrote for another device of the same person, and for that person's recovery.
  offer: (to, from) => 'offer/' + to + '/' + from,
  directory: (member, device) => 'directory/' + member + '/' + device,
  pointer: (member) => 'pointer/' + member,
  epoch: (id) => 'epoch/' + id,
  grant: (device, epoch) => 'grant/' + device + '/' + epoch,
  message: (stream, n) => 'msg/' + stream + '/' + seqKey(n),
  id: (id) => 'id/' + id,
  poll: (room, id) => 'poll/' + room + '/' + id,
  vote: (poll, member) => 'vote/' + poll + '/' + member,
  // Kept until the message is gone, also after it was dismissed: it hides the message from whoever
  // reported it.
  report: (id, member) => 'report/' + id + '/' + member,
  // Messages that have files, and the files of messages that are gone, so peers can find them
  // quickly.
  file: (id) => 'file/' + id,
  gone: (id) => 'gone/' + id,
  // The forwards of a message in this community. The message itself can be gone, see forward.
  forward: (origin, id) => 'forward/' + origin + '/' + id,
  // A message that was removed, or a person whose posts all were, and when. Private messages can have
  // copies, and whoever forwarded them there removes those, see Client._pullForwards.
  taken: (id) => 'taken/' + id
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

// What a new device signs. A member is a person: their id is the public key behind their recovery
// phrase, the same in all their communities. A device is one copy of the app: its id is the key of
// the log that it writes to, and `install` is a key that it uses in all communities.
//   init:    the device that creates the community
//   join:    signed with the invite's secret
//   link:    signed with the secret of a one-time code from one of the member's devices
//   recover: signed by the member, with their recovery phrase
// The device always signs as well, with its install key. For init and join, a chain shows that this
// key belongs to the member, see chainOk.
// Any member can admit the device, because everyone can check these signatures.
function devicePayload(op) {
  return b4a.from(
    [
      'p2p-community/device/1',
      op.t,
      op.invite || '',
      op.member,
      op.key,
      op.install,
      op.boxKey,
      op.files,
      op.others ? 'sign out others' : ''
    ].join('\n')
  )
}

const signedBy = (op, sig, publicKey) =>
  typeof sig === 'string' &&
  SIG.test(sig) &&
  crypto.verify(devicePayload(op), b4a.from(sig, 'hex'), b4a.from(publicKey, 'hex'))

const installPayload = (member, install) =>
  b4a.from(['p2p-community/install/1', member, install].join('\n'))

// Whether an install key belongs to a member. The member's identity signs the first key in the
// chain, each key signs the next one, and the last is the key in question.
function chainOk(chain, member, install) {
  if (!Array.isArray(chain) || chain.length === 0 || chain.length > MAX_CHAIN) return false
  let signer = member
  for (const link of chain) {
    if (!isObject(link) || !isKey(link.install)) return false
    if (typeof link.sig !== 'string' || !SIG.test(link.sig)) return false
    const payload = installPayload(member, link.install)
    if (!crypto.verify(payload, b4a.from(link.sig, 'hex'), b4a.from(signer, 'hex'))) return false
    signer = link.install
  }
  return signer === install
}

const canRunRooms = (m) => RANK[m.role] >= RANK.admin
const canModerate = (m) => RANK[m.role] >= RANK.mod
const canRemove = (actor, target) =>
  target.role !== 'owner' &&
  (canRunRooms(actor) || (actor.role === 'mod' && target.role === 'user'))
// The owner can always make invite codes. Admins can while "Admin Invite Codes" is on, and mods and
// members while "User Invite Codes" is on, see invite-setting.
const inviteGroup = (m) => (m.role === 'owner' || m.role === 'admin' ? m.role : 'user')
const canInvite = (actor, meta) => actor.role === 'owner' || meta.invites[inviteGroup(actor)].on
const canSetInvites = (actor, group) => (group === 'admin' ? actor.role === 'owner' : canRunRooms(actor))
const canPost = (actor, room) => room.kind === 'room' || canRunRooms(actor)
const canDelete = (actor, author, own) =>
  own || canRunRooms(actor) || (actor.role === 'mod' && RANK[author.role] <= RANK.mod)

// Reports go to everyone who could remove the message, other than its author. Someone who can remove
// it has no use for reporting it.
const canHandleReport = (actor, author, own) => !own && canModerate(actor) && canDelete(actor, author, false)
const canReport = (actor, author, own, meta) =>
  levelOf(meta) >= REPORTS && !own && !canDelete(actor, author, false)

// Nobody can do this to someone with a higher role than theirs.
const canRemovePicture = (actor, target) =>
  canModerate(actor) && RANK[target.role] <= RANK[actor.role]

// Deleting everything by one person at once is only for people who are banned or have left.
// The writer of a message can also remove what others forwarded of it.
const canDeleteMessage = (actor, author, msg, member) =>
  canDelete(actor, author, msg.from === member || (!!msg.forward && msg.forward.from === member))

const canForward = (msg, meta) => levelOf(meta) >= FORWARDS && !msg.poll

const canDeleteAll = (actor, author) =>
  author.status !== 'active' && canDelete(actor, author, false)

const canAddOption = (msg, room) => !!msg.poll && msg.poll.open && (!msg.parent || room.comments)
const canClosePoll = (actor, msg, room, own) =>
  own || (room.kind === 'channel' && !msg.parent && canRunRooms(actor))
// People can take back an option they added until somebody else has voted for it.
const canDropOption = (actor, msg, option, adder, member, voted) =>
  !!option.by &&
  (msg.from === member ||
    (option.by === member ? option.n === (voted ? 1 : 0) : canDelete(actor, adder, false)))

// How long a room or channel keeps its content: null for ever, or { n, unit }. Returns undefined
// if invalid.
function newKeep(keep) {
  if (keep === null) return null
  if (!isObject(keep) || !Object.hasOwn(KEEP_UNITS, keep.unit)) return undefined
  if (!isCount(keep.n) || keep.n < 1 || keep.n > MAX_KEEP) return undefined
  return { n: keep.n, unit: keep.unit }
}

const keepTime = (keep) => (keep ? keep.n * KEEP_UNITS[keep.unit] : Infinity)
// When something posted at `ts` has to go.
const expiryOf = (room, ts) => ts + keepTime(room.keep)

const levelOf = (meta) => meta.level || 1

async function apply(nodes, view, host, level = LEVEL) {
  const b = view.batch({ update: false })
  for (const node of nodes) {
    if (node.value === null) continue
    const op = decode(node.value)
    const from = b4a.toString(node.from.key, 'hex')
    const meta = await read(b, keys.meta)
    b.exact = meta !== null && levelOf(meta) >= EXACT
    if (op === null || !Object.hasOwn(ops, op.t)) {
      await countLate({ b, node, device: from, meta, host })
      continue
    }
    if (meta !== null && levelOf(meta) > level) host.interrupt('update needed')

    if (op.t === 'init') {
      if (meta === null && b4a.equals(node.from.key, host.key)) await ops.init({ b, op, from, host })
      continue
    }

    const device = meta && (await read(b, keys.device(from)))
    if (!device) continue
    const me = await read(b, keys.member(device.member))
    if (device.status !== 'active') {
      if (levelOf(meta) >= LATE) await applyLate({ b, op, from: device.member, device: from, me, meta, host })
      await countLate({ b, node, device: from, meta, host })
      continue
    }
    await ops[op.t]({ b, op, from: device.member, device: from, me, meta, host })
    if (op.t === 'level' && levelOf(await read(b, keys.meta)) > level) host.interrupt('update needed')
  }
  await b.flush()
}

// What a device wrote after it was shut out, mostly because it did not know that yet, is ignored.
// Two things count, because others may have relied on them: whom it let in, and a new community key.
async function applyLate(ctx) {
  const { b, op, from, device, me, meta } = ctx
  if (['join', 'link', 'recover'].includes(op.t)) {
    if (!isObject(op.grants)) return
    // The request proves by itself that the new device may come in. The keys are not part of that,
    // so only those count that this device had. Moderators' devices add the others.
    const grants = {}
    for (const [epoch, sealed] of Object.entries(op.grants)) {
      if (isId(epoch) && (await read(b, keys.grant(device, epoch))) !== null) grants[epoch] = sealed
    }
    return ops[op.t]({ ...ctx, op: { ...op, grants } })
  }
  if (['remove', 'rotate', 'sign-out'].includes(op.t)) await keepEpoch(b, meta, op.next, me, from, device)
}

// Autobase only passes on what a device wrote while it is still one of the community's writers. So a
// device that was shut out stays one, until it has written so much that it is no accident any more:
// otherwise everyone would go on fetching whatever a banned person writes.
async function countLate({ b, node, device: key, meta, host }) {
  const device = meta && levelOf(meta) >= LATE && (await read(b, keys.device(key)))
  if (!device || device.status === 'active') return
  const late = (device.late || 0) + node.value.byteLength
  await b.put(keys.device(key), { ...device, late })
  const writer = b4a.from(key, 'hex')
  if (late > MAX_LATE && host.removeable(writer)) await host.removeWriter(writer)
}

// Hyperbee's `get` can return an entry that was deleted, see `get` in view.js. All devices have to find
// the same, so they go on doing that in what was written before the level went up.
async function read(b, key) {
  const node = await (b.exact ? b.peek({ gte: key, lte: key }) : b.get(key))
  return node === null ? null : node.value
}

// A message that people can still act on, so not one that was removed.
async function getMessage(b, id) {
  if (!isId(id)) return null
  const at = await read(b, keys.id(id))
  if (at === null) return null
  const key = keys.message(at.stream, at.n)
  const msg = await read(b, key)
  if (msg === null || msg.removed) return null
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
async function addEpoch(b, meta, epoch, by, current = true) {
  if (!isObject(epoch) || !isId(epoch.id) || !isObject(epoch.grants)) return false
  if ((await read(b, keys.epoch(epoch.id))) !== null) return false
  meta.epochs++
  if (current) {
    meta.epoch = epoch.id
    meta.rotate = false
  }
  await b.put(keys.epoch(epoch.id), { by })
  for (const [key, sealed] of Object.entries(epoch.grants)) {
    if (isKey(key)) await addGrant(b, meta, key, epoch.id, sealed)
  }
  return true
}

// For an operation that has no effect, because someone else did the same at the same time, or because
// its writer lost the role or was shut out at the same time. Whoever wrote it, and others, may have
// sealed messages with its new key since. Without the key on record those would be lost for
// everyone, so it is recorded, but the community goes on with the key that it has.
//
// Only moderators can add keys. From those who no longer are, or whose device was shut out, it takes
// a limited number, because nothing tells whether they knew.
async function keepEpoch(b, meta, epoch, me, by, from) {
  if (levelOf(meta) < KEEP_EPOCHS) return
  const { status, lateKeys = 0 } = await read(b, keys.device(from))
  const late = status !== 'active' || !canModerate(me)
  if (late) {
    if (levelOf(meta) < LATE || !(canModerate(me) || me.wasMod) || lateKeys >= MAX_LATE_KEYS) return
  }
  if (!(await addEpoch(b, meta, epoch, by, false))) return
  await b.put(keys.meta, meta)
  if (late) {
    const device = await read(b, keys.device(from))
    await b.put(keys.device(from), { ...device, lateKeys: lateKeys + 1 })
  }
}

// Remembers that someone was a moderator, before they stop being one. The caller saves them.
function noteMod(member, meta) {
  if (levelOf(meta) >= LATE && canModerate(member)) member.wasMod = true
}

async function addGrant(b, meta, key, epoch, sealed) {
  if (!isId(epoch) || typeof sealed !== 'string' || !SEALED.test(sealed)) return
  const device = await read(b, keys.device(key))
  if (device === null) return
  if (device.status !== 'active') {
    if (epoch === meta.epoch) meta.rotate = true
    return
  }
  if ((await read(b, keys.epoch(epoch))) === null) return
  if ((await read(b, keys.grant(key, epoch))) !== null) return
  await b.put(keys.grant(key, epoch), sealed)
  device.grants++
  await b.put(keys.device(key), device)
}

const deviceOk = (op) =>
  isKey(op.member) && isKey(op.key) && isKey(op.install) && isKey(op.boxKey) && isKey(op.files) &&
  isObject(op.grants) && isObject(op.label) && isTime(op.ts) && signedBy(op, op.proof, op.install)

// Adds a device to `member`, which the caller saves.
async function addDevice({ b, op, meta, host, member }) {
  member.devices.push(op.key)
  await b.put(keys.device(op.key), {
    member: op.member,
    install: op.install,
    status: 'active',
    boxKey: op.boxKey,
    files: op.files,
    label: { epoch: op.label.epoch, box: op.label.box },
    grants: 0,
    ts: op.ts
  })
  for (const [epoch, sealed] of Object.entries(op.grants)) {
    await addGrant(b, meta, op.key, epoch, sealed)
  }
  // A new device does not settle history, see settle.
  await host.addWriter(b4a.from(op.key, 'hex'), { indexer: false })
}

// Remembers which installations a member signed out, so that their other devices do not bring
// those back.
async function noteSignedOut(b, member, devices) {
  for (const key of devices) member.signedOut.push((await read(b, keys.device(key))).install)
  member.signedOut = member.signedOut.slice(-MAX_SIGNED_OUT)
}

// Shuts devices out. Their operations are ignored from here on, and the community needs a new key.
async function dropDevices({ b, meta, host, devices, status }) {
  for (const key of devices) {
    const device = await read(b, keys.device(key))
    await b.put(keys.device(key), { ...device, status })
    // The status alone already makes everyone ignore what it writes. From level 4 on it stays a writer
    // for a while, see countLate.
    if (levelOf(meta) >= LATE) continue
    const writer = b4a.from(key, 'hex')
    // Autobase keeps the device that settles history until another has the job, see retire.
    if (host.removeable(writer)) await host.removeWriter(writer)
  }
  meta.rotate = true
}

async function listInvites(b) {
  const all = []
  for await (const { key, value } of b.createReadStream(range('invite/'))) all.push({ key, value })
  return all
}

async function dropInvites(b, which) {
  for (const { key, value } of await listInvites(b)) {
    if (which(value)) await b.del(key)
  }
}

const dropLinks = (b, member) => dropInvites(b, (invite) => invite.link === member)
// Every invite has one manager: whoever made it, until ownership is transferred. It stops working
// when that person is demoted from admin, is removed or leaves, or may no longer invite.
const dropManaged = (b, member) =>
  dropInvites(b, (invite) => !invite.link && invite.by === member)

// The message that a forward goes back to, or the message itself.
const originOf = (msg) => (msg.forward ? msg.forward.id : msg.id)

async function listForwards(b, origin) {
  const prefix = keys.forward(origin, '')
  const ids = []
  for await (const { key } of b.createReadStream(range(prefix))) ids.push(key.slice(prefix.length))
  return ids
}

// A message and its forwards have the same files. They go with the last one of them.
async function filesInUse(b, origin) {
  for (const id of [origin, ...(await listForwards(b, origin))]) {
    if ((await read(b, keys.file(id))) !== null) return true
  }
  return false
}

// Removes what belongs to a message, other than its comments, before the message itself goes.
async function eraseContent(b, msg) {
  const reports = []
  for await (const { key } of b.createReadStream(range(keys.report(msg.id, '')))) reports.push(key)
  for (const key of reports) await b.del(key)
  if (msg.forward) await b.del(keys.forward(msg.forward.id, msg.id))
  if (msg.files.length) {
    await b.del(keys.file(msg.id))
    if (!(await filesInUse(b, originOf(msg)))) {
      const gone = { device: msg.device, files: msg.files }
      if (msg.forward) gone.origin = msg.forward.id
      await b.put(keys.gone(msg.id), gone)
    }
  }
  if (msg.poll) {
    await b.del(keys.poll(msg.room, msg.id))
    const votes = []
    for await (const { key } of b.createReadStream(range(keys.vote(msg.id, '')))) votes.push(key)
    for (const key of votes) await b.del(key)
  }
}

// Removes a message, with its comments. Its content is erased for everyone. A marker without any
// content stays, which shows admins and the owner that there was a message, and who removed it.
// `by` is { by, role, ts }. The marker expires like the message would have.
async function takeDown(b, { key, msg, room }, by, meta) {
  for (const comment of await listMessages(b, msg.id)) {
    // Comments that go with their post leave no markers, so neither do their forwards.
    if (!comment.msg.removed) await takeBack(b, comment.msg, { ...by, own: true }, meta)
    await eraseContent(b, comment.msg)
    await b.del(comment.key)
    await b.del(keys.id(comment.msg.id))
  }
  await eraseContent(b, msg)
  const { id, from, ts, parent: post } = msg
  const marker = { id, room: room.id, from, ts, files: [], reactions: [], comments: 0, removals: 0, removed: by }
  if (post) marker.parent = post
  // Whoever wrote the original took it back, which nobody is told, see Community._isShown.
  if (msg.forward && msg.forward.from === by.by) marker.removed = { ...by, own: true }
  await b.put(key, marker)
  if (room.pin === id) {
    room.pin = null
    await b.put(keys.room(room.id), room)
  }
  const parent = post && (await getMessage(b, post))
  if (parent) {
    parent.msg.comments--
    parent.msg.removals++
    await b.put(parent.key, parent.msg)
  }
  await takeBack(b, msg, by, meta)
}

// Forwards of a message go with it. The original can be gone before that, because its room had a time
// limit. A forward that is removed by itself changes nothing for the others.
async function takeBack(b, msg, by, meta) {
  if (levelOf(meta) < FORWARDS || msg.forward) return
  await takeForwards(b, msg.id, by, meta)
}

async function takeForwards(b, origin, by, meta) {
  await b.put(keys.taken(origin), { ts: by.ts })
  for (const id of await listForwards(b, origin)) {
    const found = await getMessage(b, id)
    if (found) await takeDown(b, found, by, meta) // or its room is gone
  }
}

// Takes down everything that a member posted, in every room and channel, and what others forwarded of it.
async function takeDownAll(b, member, by, meta) {
  const ids = []
  for await (const { value } of b.createReadStream(range('msg/'))) {
    const isTheirs = value.from === member || (value.forward && value.forward.from === member)
    if (isTheirs && !value.removed) ids.push(value.id)
  }
  if (levelOf(meta) >= FORWARDS) await b.put(keys.taken(member), { ts: by.ts })
  for (const id of ids) {
    const found = await getMessage(b, id)
    if (found) await takeDown(b, found, by, meta) // or it went with its post, or with its original
  }
}

// Takes a member's reactions, votes and poll options out of the messages of others. The results of
// a poll that has ended never change: it only forgets who cast the vote.
async function eraseTraces(b, member, ts) {
  const all = []
  for await (const { key, value } of b.createReadStream(range('msg/'))) {
    const { reactions, poll } = value
    if (poll || reactions.some((r) => r.by.includes(member))) all.push({ key, msg: value })
  }
  for (const { key, msg } of all) {
    for (const r of msg.reactions) r.by = r.by.filter((id) => id !== member)
    msg.reactions = msg.reactions.filter((r) => r.by.length > 0)
    if (msg.poll) {
      const ended = pollEnded(msg.poll, ts)
      if (!ended) {
        for (const option of msg.poll.options.filter((o) => o.by === member)) {
          await dropOption(b, msg, option)
        }
      }
      const vote = await read(b, keys.vote(msg.id, member))
      if (vote !== null) {
        if (!ended) {
          for (const option of msg.poll.options) if (vote.choices.includes(option.id)) option.n--
          msg.poll.voters--
        }
        await b.del(keys.vote(msg.id, member))
      }
    }
    await b.put(key, msg)
  }
}

// Takes an option out of a poll, with the votes for it. The caller saves the message.
async function dropOption(b, msg, option) {
  const votes = []
  for await (const { key, value } of b.createReadStream(range(keys.vote(msg.id, '')))) {
    if (value.choices.includes(option.id)) votes.push({ key, value })
  }
  for (const { key, value } of votes) {
    value.choices = value.choices.filter((id) => id !== option.id)
    if (value.choices.length) await b.put(key, value)
    else {
      msg.poll.voters--
      await b.del(key)
    }
  }
  msg.poll.options = msg.poll.options.filter((o) => o !== option)
}

// Files of a message that was refused, because what it was posted under is gone, have to go too.
async function refuseFiles(b, op, device, files) {
  if (files.length === 0 || (await read(b, keys.gone(op.id))) !== null) return
  await b.put(keys.gone(op.id), { device, files: files.map(({ start, count }) => ({ start, count })) })
}

async function listMessages(b, stream) {
  const out = []
  for await (const { key, value } of b.createReadStream(range('msg/' + stream + '/'))) {
    out.push({ key, msg: value })
  }
  return out
}

// When the newest post of a room or channel was written, or 0.
async function newest(b, room) {
  const opts = { ...range('msg/' + room.id + '/'), reverse: true }
  for await (const { value } of b.createReadStream(opts)) {
    if (!value.removed) return value.ts
  }
  return 0
}

// Deletes everything in a room or channel that was posted before `before`. A post takes all its
// comments with it. The caller saves `room`.
async function purge(b, room, before) {
  for (const { key, msg } of await listMessages(b, room.id)) {
    const comments = room.kind === 'channel' ? await listMessages(b, msg.id) : []
    const all = msg.ts < before
    let left = 0
    let removals = 0
    for (const comment of comments) {
      if (all || comment.msg.ts < before) {
        await eraseContent(b, comment.msg)
        await b.del(comment.key)
        await b.del(keys.id(comment.msg.id))
      } else if (comment.msg.removed) removals++
      else left++
    }
    if (all) {
      await eraseContent(b, msg)
      await b.del(key)
      await b.del(keys.id(msg.id))
      if (room.pin === msg.id) room.pin = null
    } else if (msg.comments !== left || msg.removals !== removals) {
      msg.comments = left
      msg.removals = removals
      await b.put(key, msg)
    }
  }
}

// The ids of the messages in a room or channel that were written there, with comments.
async function listOriginals(b, room) {
  const ids = []
  for (const { msg } of await listMessages(b, room.id)) {
    const comments = room.kind === 'channel' ? await listMessages(b, msg.id) : []
    for (const m of [msg, ...comments.map((c) => c.msg)]) if (!m.removed && !m.forward) ids.push(m.id)
  }
  return ids
}

// The part of a poll that everyone needs for counting. The question, the options' texts and a
// quiz's answers are encrypted with the message. Options have ids, not positions, because the
// order of options that people add at the same time can still change. Returns null if invalid.
function newPoll(poll) {
  if (!isObject(poll) || !isCount(poll.options)) return null
  if (poll.options < 1 || poll.options > MAX_OPTIONS) return null
  if (poll.closes !== undefined && !isTime(poll.closes)) return null
  const quiz = poll.quiz === true
  const out = {
    quiz,
    multiple: poll.multiple === true,
    revote: poll.revote === true,
    open: poll.open === true && !quiz, // whether people can add options
    shuffle: poll.shuffle === true,
    hide: poll.hide === true, // whether results stay hidden until the poll ends
    closed: false,
    voters: 0,
    options: Array.from({ length: poll.options }, (_, i) => ({ id: String(i), n: 0 }))
  }
  if (poll.closes !== undefined) out.closes = poll.closes
  return out
}

// The only time that every peer agrees on is the one written in the operation. A modified app can
// write a false one, so a time limit binds honest apps; closing a poll by hand binds everyone.
const pollEnded = (poll, ts) => poll.closed || (poll.closes !== undefined && ts > poll.closes)

const ops = {
  async init({ b, op, from }) {
    if (!isKey(op.member) || !isKey(op.install) || !isKey(op.boxKey) || !isKey(op.files)) return
    if (!isTime(op.ts) || !signedBy({ ...op, key: from }, op.proof, op.install)) return
    if (!chainOk(op.chain, op.member, op.install)) return
    if (!isObject(op.epoch) || !isId(op.epoch.id)) return
    if (!isBox(op.box) || !isBox(op.profile) || !isBox(op.label)) return
    const epoch = op.epoch.id
    const meta = {
      epoch: null,
      epochs: 0,
      rotate: false,
      info: { epoch, box: op.box },
      invites: { admin: { on: true, turn: 0 }, user: { on: false, turn: 0 } }
    }
    await b.put(keys.member(op.member), {
      role: 'owner',
      status: 'active',
      devices: [from],
      signedOut: [],
      profile: { epoch, box: op.profile, ts: 0 },
      ts: op.ts
    })
    await b.put(keys.device(from), {
      member: op.member,
      install: op.install,
      status: 'active',
      boxKey: op.boxKey,
      files: op.files,
      label: { epoch, box: op.label },
      grants: 0,
      ts: op.ts
    })
    await addEpoch(b, meta, op.epoch, op.member)
    await b.put(keys.meta, meta)
  },

  async community({ b, op, me, meta }) {
    if (!canRunRooms(me) || !(await sealedOk(b, op))) return
    meta.info = { epoch: op.epoch, box: op.box }
    await b.put(keys.meta, meta)
  },

  // One detail of the community, so that admins who change different ones at once do not undo each
  // other. It goes before what `community` stored. A section that was deleted stays deleted, also if
  // someone else renamed it at the same time.
  async 'community-part'({ b, op, me, meta }) {
    if (levelOf(meta) < PARTS || !canRunRooms(me)) return
    if (op.part !== 'section') {
      const parts = ['name', 'icon', 'banner', 'order', ...(levelOf(meta) >= THEMES ? ['theme'] : [])]
      if (!parts.includes(op.part) || !(await sealedOk(b, op))) return
      return b.put(keys.info(op.part), { epoch: op.epoch, box: op.box })
    }
    if (!isId(op.id)) return
    const old = await read(b, keys.section(op.id))
    if (old !== null && old.gone) return
    if (op.gone === true) return b.put(keys.section(op.id), { gone: true })
    if (!(await sealedOk(b, op))) return
    let n = old === null ? undefined : old.n
    if (n === undefined) {
      n = meta.sections || 0
      await b.put(keys.meta, { ...meta, sections: n + 1 })
    }
    await b.put(keys.section(op.id), { n, epoch: op.epoch, box: op.box })
  },

  // Turns "Admin Invite Codes" (group "admin") or "User Invite Codes" (group "user", mods and
  // members) on or off. Turning one off deletes all invites of the people who are in that group.
  // Each time it is turned on is a new turn, so an invite from before that arrives late, from
  // someone who was offline, stays dead too.
  async 'invite-setting'({ b, op, me, meta }) {
    if (!['admin', 'user'].includes(op.group) || typeof op.on !== 'boolean') return
    const { on, turn } = meta.invites[op.group]
    if (!canSetInvites(me, op.group) || op.on === on) return
    meta.invites[op.group] = { on: op.on, turn: op.on ? turn + 1 : turn }
    await b.put(keys.meta, meta)
    if (op.on) return
    for (const { key, value } of await listInvites(b)) {
      if (value.link) continue
      if (inviteGroup(await read(b, keys.member(value.by))) === op.group) await b.del(key)
    }
  },

  // An invite that any number of people can use, until its manager deletes it. It says in which
  // group its maker was, and, other than for the owner, in which turn of that group's setting.
  async invite({ b, op, me, from, meta }) {
    if (!isKey(op.id) || !isKey(op.publicKey) || !isTime(op.ts)) return
    const group = inviteGroup(me)
    if (op.group !== group || !canInvite(me, meta)) return
    if (group !== 'owner' && op.turn !== meta.invites[group].turn) return
    if (!(await sealedOk(b, op))) return
    // Nobody can replace an invite with another one, as that would delete it.
    if ((await read(b, keys.invite(op.id))) !== null) return
    const { publicKey, epoch, box, ts } = op
    await b.put(keys.invite(op.id), { publicKey, epoch, box, by: from, ts })
  },

  // Changes the label of an invite, which is sealed together with its code.
  async 'invite-edit'({ b, op, from }) {
    if (!isKey(op.id) || !(await sealedOk(b, op))) return
    const invite = await read(b, keys.invite(op.id))
    if (invite === null || invite.link || invite.by !== from) return
    await b.put(keys.invite(op.id), { ...invite, epoch: op.epoch, box: op.box })
  },

  // A one-time code that adds a device to the member who made it. With `for`, only that
  // installation can use it.
  async 'link-code'({ b, op, from }) {
    if (!isKey(op.id) || !isKey(op.publicKey)) return
    if (op.for !== undefined && !isKey(op.for)) return
    if ((await read(b, keys.invite(op.id))) !== null) return
    const invite = { publicKey: op.publicKey, link: from, by: from }
    if (op.for) invite.for = op.for
    await b.put(keys.invite(op.id), invite)
  },

  async revoke({ b, op, from }) {
    if (!isKey(op.id)) return
    const invite = await read(b, keys.invite(op.id))
    if (invite !== null && invite.by === from) await b.del(keys.invite(op.id))
  },

  // A new member, with their first device, or someone who left and was invited again.
  async join({ b, op, from, meta, host }) {
    if (!deviceOk(op) || !isKey(op.invite) || !(await sealedOk(b, op.label))) return
    if (!isObject(op.profile) || !(await sealedOk(b, op.profile))) return
    const invite = await read(b, keys.invite(op.invite))
    if (invite === null || invite.link || !signedBy(op, op.sig, invite.publicKey)) return
    if (!chainOk(op.chain, op.member, op.install)) return
    // Someone who left can come back as the same person. Someone who was removed is banned until an
    // admin or the owner lifts that, see unban, whichever invite they have. A device is never
    // admitted twice.
    const former = await read(b, keys.member(op.member))
    if (former !== null && former.status !== 'left') return
    if ((await read(b, keys.device(op.key))) !== null) return
    const member = {
      role: 'user',
      status: 'active',
      devices: [],
      signedOut: former ? former.signedOut : [],
      // Whoever lets someone in writes their name for them. The time makes sure that a name which
      // the person wrote themselves always wins, see profile.
      profile: { epoch: op.profile.epoch, box: op.profile.box, ts: 0 },
      ts: op.ts,
      by: from
    }
    // Coming back does not bring back a picture that a mod removed.
    if (former && former.noPicture) member.noPicture = former.noPicture
    await addDevice({ b, op, meta, host, member })
    await b.put(keys.member(op.member), member)
    await b.put(keys.meta, meta)
  },

  // Another device for an existing member, using a code made on a device they already have.
  async link({ b, op, meta, host }) {
    if (!deviceOk(op) || !isKey(op.invite) || !(await sealedOk(b, op.label))) return
    const invite = await read(b, keys.invite(op.invite))
    if (invite === null || invite.link !== op.member) return
    if (invite.for && invite.for !== op.install) return
    if (!signedBy(op, op.sig, invite.publicKey)) return
    const member = await read(b, keys.member(op.member))
    if (member.status !== 'active' || member.devices.length >= MAX_DEVICES) return
    if ((await read(b, keys.device(op.key))) !== null) return
    await b.del(keys.invite(op.invite))
    // Several of the person's devices may have made a code for this one.
    await dropInvites(b, (i) => i.link === op.member && i.for === op.install)
    await addDevice({ b, op, meta, host, member })
    await b.put(keys.member(op.member), member)
    await b.put(keys.meta, meta)
  },

  // Another device for an existing member, using their recovery phrase. In the same step it can
  // sign out every other device, so whoever has a stolen one gets no chance to act first.
  async recover({ b, op, meta, host }) {
    if (!deviceOk(op) || !(await sealedOk(b, op.label))) return
    if (!signedBy(op, op.sig, op.member)) return
    const member = await read(b, keys.member(op.member))
    if (member === null || member.status !== 'active') return
    if ((await read(b, keys.device(op.key))) !== null) return
    if (op.others) {
      await dropLinks(b, op.member)
      await noteSignedOut(b, member, member.devices)
      await dropDevices({ b, meta, host, devices: member.devices, status: 'signed-out' })
      member.devices = []
    }
    if (member.devices.length >= MAX_DEVICES) return
    await addDevice({ b, op, meta, host, member })
    await b.put(keys.member(op.member), member)
    await b.put(keys.meta, meta)
  },

  // Signs out one of the member's own devices.
  async 'sign-out'({ b, op, from, device, me, meta, host }) {
    if (!isKey(op.key) || !me.devices.includes(op.key) || me.devices.length === 1) {
      return keepEpoch(b, meta, op.next, me, from, device)
    }
    await dropLinks(b, from)
    await dropDevices({ b, meta, host, devices: [op.key], status: 'signed-out' })
    if (canModerate(me)) await addEpoch(b, meta, op.next, from)
    else await keepEpoch(b, meta, op.next, me, from, device)
    await noteSignedOut(b, me, [op.key])
    me.devices = me.devices.filter((k) => k !== op.key)
    await b.put(keys.member(from), me)
    await b.put(keys.meta, meta)
  },

  // The newest name wins, so that all of the person's communities end up with the same one.
  async profile({ b, op, from, me }) {
    if (!isTime(op.ts) || op.ts < me.profile.ts || !(await sealedOk(b, op))) return
    me.profile = { epoch: op.epoch, box: op.box, ts: op.ts }
    await b.put(keys.member(from), me)
  },

  // Something for one of the person's other devices, which only that device can open.
  async offer({ b, op, device, me }) {
    if (!isKey(op.key) || op.key === device || !me.devices.includes(op.key)) return
    if (isBox(op.box)) await b.put(keys.offer(op.key, device), { box: op.box })
  },

  // The person's list of communities, which only their recovery phrase can open. Each device has
  // its own, so that a stolen one cannot spoil the others. The lists outlast the membership.
  async directory({ b, op, from, device }) {
    if (isBox(op.box)) await b.put(keys.directory(from, device), { box: op.box })
  },

  // What leads the person's recovery phrase to this community, for the members to keep on the DHT.
  // The phrase signed it, so whoever has a stolen device cannot replace it. Like the lists, it
  // outlasts the membership.
  async pointer({ b, op, from }) {
    if (!pointerOk(op, from)) return
    const old = await read(b, keys.pointer(from))
    if (old !== null && old.seq >= op.seq) return
    await b.put(keys.pointer(from), { seq: op.seq, value: op.value, sig: op.sig })
  },

  async role({ b, op, me, meta }) {
    if (!canRunRooms(me) || !isKey(op.key) || !['user', 'mod', 'admin'].includes(op.role)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || target.role === 'owner') return
    const demoted = canRunRooms(target) && op.role !== 'admin'
    if (op.role === 'user') noteMod(target, meta)
    target.role = op.role
    await b.put(keys.member(op.key), target)
    if (demoted || !canInvite(target, meta)) await dropManaged(b, op.key)
  },

  async transfer({ b, op, from, me }) {
    if (me.role !== 'owner' || !isKey(op.key) || op.key === from) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active') return
    await b.put(keys.member(op.key), { ...target, role: 'owner' })
    await b.put(keys.member(from), { ...me, role: 'admin' })
    // The former owner's invites keep working, and the new owner manages them from now on.
    for (const { key, value } of await listInvites(b)) {
      if (!value.link && value.by === from) await b.put(key, { ...value, by: op.key })
    }
  },

  // The owner's device does this by itself when it gets a version with newer rules.
  async level({ b, op, me, meta }) {
    if (me.role !== 'owner' || !isCount(op.level) || op.level <= levelOf(meta)) return
    await b.put(keys.meta, { ...meta, level: op.level })
  },

  // One device settles the order of history, so that members can catch up quickly. It starts as
  // the first device of the owner. When another device of the owner asks for the job, it only gets
  // it once the present one agrees, which that one does by itself when it is online. Until then,
  // or if that device is lost, everything keeps working, but nothing more gets settled.
  async settle({ me, device, host }) {
    if (me.role === 'owner') await host.addWriter(b4a.from(device, 'hex'), { indexer: true })
  },

  // The end of a handover: every other device stops settling. Devices that were shut out while
  // they had the job are removed now.
  async retire({ b, op, device, me, meta, host }) {
    if (me.role !== 'owner' || !isKey(op.key) || op.key === device) return
    const former = await read(b, keys.device(op.key))
    if (former === null) return
    const writer = b4a.from(op.key, 'hex')
    if (!host.removeable(writer)) return
    if (former.status === 'active') await host.addWriter(writer, { indexer: false })
    else await host.removeWriter(writer)
  },

  // Removes a person and bans them: the status "removed" keeps them from joining again. With
  // `posts`, everything that they posted is removed as well.
  async remove({ b, op, from, device, me, meta, host }) {
    if (!isKey(op.key) || op.key === from || !isTime(op.ts)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || !canRemove(me, target)) {
      return keepEpoch(b, meta, op.next, me, from, device)
    }
    noteMod(target, meta)
    await dropDevices({ b, meta, host, devices: target.devices, status: 'removed' })
    await b.put(keys.member(op.key), {
      ...target,
      status: 'removed',
      role: 'user',
      devices: [],
      ban: { by: from, role: me.role, ts: op.ts }
    })
    if (op.posts === true) await takeDownAll(b, op.key, { by: from, role: me.role, ts: op.ts }, meta)
    // Their own invites and link codes stop working. Everyone else's stay, also the invite that
    // this person used: the ban itself is what keeps them out, see join.
    await dropInvites(b, (invite) => invite.by === op.key)
    await addEpoch(b, meta, op.next, from)
    await b.put(keys.meta, meta)
  },

  // Removes everything that a person posted, after they were removed or left.
  async 'delete-all'({ b, op, from, me, meta }) {
    if (!isKey(op.key) || !isTime(op.ts)) return
    const target = await read(b, keys.member(op.key))
    if (!target || !canDeleteAll(me, target)) return
    await takeDownAll(b, op.key, { by: from, role: me.role, ts: op.ts }, meta)
  },

  // Removes a person's picture. The rules cannot see pictures, because they are sealed with the
  // name. So this records the time of the one that has to go, and every app hides and erases the
  // person's pictures up to that time. One that they choose later has a later time.
  async 'picture-remove'({ b, op, from, me }) {
    if (!isKey(op.key) || op.key === from || !isTime(op.time)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || !canRemovePicture(me, target)) return
    if (target.noPicture >= op.time) return
    await b.put(keys.member(op.key), { ...target, noPicture: op.time })
  },

  // Takes a person off the ban list. They still need an invite to come back.
  async unban({ b, op, me }) {
    if (!canRunRooms(me) || !isKey(op.key)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'removed') return
    const { ban, ...rest } = target
    await b.put(keys.member(op.key), { ...rest, status: 'left' })
  },

  // With `purge`, everything that the person put into the community is erased as well.
  async leave({ b, op, from, me, meta, host }) {
    if (me.role === 'owner' || !isTime(op.ts)) return
    if (op.purge === true) {
      await takeDownAll(b, from, { by: from, role: me.role, ts: op.ts }, meta)
      await eraseTraces(b, from, op.ts)
    }
    await dropLinks(b, from)
    await dropManaged(b, from)
    noteMod(me, meta)
    await dropDevices({ b, meta, host, devices: me.devices, status: 'left' })
    await b.put(keys.member(from), { ...me, status: 'left', role: 'user', devices: [] })
    await b.put(keys.meta, meta)
  },

  async rotate({ b, op, from, device, me, meta }) {
    if (!canModerate(me) || !meta.rotate) return keepEpoch(b, meta, op.next, me, from, device)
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
    const keep = newKeep(op.keep === undefined ? null : op.keep)
    if (keep === undefined) return
    if ((await read(b, keys.room(op.id))) !== null) return
    await b.put(keys.room(op.id), {
      id: op.id,
      kind: op.kind,
      epoch: op.epoch,
      box: op.box,
      comments: op.kind === 'channel' && op.comments !== false,
      keep,
      pin: null,
      n: 0,
      ts: op.ts
    })
  },

  async 'room-edit'({ b, op, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRooms(me) || !(await sealedOk(b, op))) return
    if (op.keep !== undefined) {
      const keep = newKeep(op.keep)
      if (keep === undefined || !isTime(op.ts)) return
      // Whatever is past the old limit is already hidden, so a longer one must not bring it back.
      const time = Math.min(keepTime(room.keep), keepTime(keep))
      room.keep = keep
      if (time !== Infinity) await purge(b, room, op.ts - time)
    }
    room.epoch = op.epoch
    room.box = op.box
    if (room.kind === 'channel') room.comments = op.comments !== false
    await b.put(keys.room(op.id), room)
  },

  // Everything in it goes, and so do the forwards of it in other rooms, without leaving markers there.
  async 'room-delete'({ b, op, from, me, meta }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRooms(me)) return
    const originals = levelOf(meta) < FORWARDS ? [] : await listOriginals(b, room)
    await purge(b, room, Infinity)
    await b.put(keys.room(op.id), { id: room.id, kind: room.kind, deleted: true })
    const by = { by: from, role: me.role, ts: isTime(op.ts) ? op.ts : 0, own: true }
    for (const id of originals) await takeForwards(b, id, by, meta)
  },

  // Deletes what is past the time limit for good. Every app already hides it by its own clock; an
  // admin's app writes this now and then. The time counts only up to the room's newest message, so
  // that a computer whose clock is far ahead does not empty the room for everyone.
  async expire({ b, op, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !room.keep || !canRunRooms(me) || !isTime(op.ts)) return
    await purge(b, room, Math.min(op.ts, await newest(b, room)) - keepTime(room.keep))
    await b.put(keys.room(room.id), room)
  },

  async message({ b, op, from, device, me }) {
    if (!isId(op.id) || !isTime(op.ts) || !(await sealedOk(b, op))) return
    if (op.reply !== undefined && !isId(op.reply)) return
    const files = op.files === undefined ? [] : op.files
    if (!Array.isArray(files) || files.length > (op.poll ? MAX_POLL_FILES : MAX_FILES)) return
    if (!files.every((f) => isObject(f) && isCount(f.start) && isCount(f.count))) return
    if ((await read(b, keys.id(op.id))) !== null) return

    const room = await getRoom(b, op.room)
    if (!room) {
      // Someone who was offline posted in a room that is gone. Their files have to go too.
      const lost = isId(op.room) && (await read(b, keys.room(op.room))) !== null
      if (lost) await refuseFiles(b, op, device, files)
      return
    }
    const poll = op.poll && newPoll(op.poll)
    if (poll === null) return
    let stream = room.id
    let n = 0
    if (op.parent === undefined) {
      if (!canPost(me, room)) return
      n = room.n++
      await b.put(keys.room(room.id), room)
    } else {
      // A comment on a channel post.
      const parent = await getMessage(b, op.parent)
      if (!parent) return refuseFiles(b, op, device, files)
      if (parent.msg.room !== room.id || parent.msg.parent || !room.comments) return
      stream = parent.msg.id
      n = parent.msg.n++
      parent.msg.comments++
      await b.put(parent.key, parent.msg)
    }

    const msg = {
      id: op.id,
      room: room.id,
      from,
      device,
      ts: op.ts,
      epoch: op.epoch,
      box: op.box,
      files: files.map((f) => ({ start: f.start, count: f.count })),
      reactions: [],
      n: 0,
      comments: 0,
      removals: 0 // comments that were removed, which only admins and the owner see
    }
    if (op.parent) msg.parent = op.parent
    if (op.reply) msg.reply = op.reply
    if (poll) {
      msg.poll = poll
      await b.put(keys.poll(room.id, op.id), { ts: op.ts })
    }
    await b.put(keys.message(stream, n), msg)
    await b.put(keys.id(op.id), { stream, n })
    if (msg.files.length) await b.put(keys.file(op.id), { device, files: msg.files })
  },

  // Passes a message on to another room or channel. The rules copy it as it is, still sealed, so nobody
  // can put words in somebody's mouth, and its files are not stored again. A forward of a forward goes
  // back to the same original. It stays when the original is only past the time limit of its room.
  async forward({ b, op, from, me, meta }) {
    if (levelOf(meta) < FORWARDS || !isId(op.id) || !isTime(op.ts)) return
    if ((await read(b, keys.id(op.id))) !== null) return
    const found = await getMessage(b, op.of)
    const room = await getRoom(b, op.room)
    if (!found || !room || !canForward(found.msg, meta) || !canPost(me, room)) return
    const { id, from: writer, ts, device, epoch, box, files, edited } = found.msg
    const msg = {
      id: op.id,
      room: room.id,
      from,
      device, // that the files are on
      ts: op.ts,
      epoch,
      box,
      files,
      forward: found.msg.forward || { id, from: writer, ts },
      reactions: [],
      n: 0,
      comments: 0,
      removals: 0
    }
    if (edited) msg.edited = true
    const n = room.n++
    await b.put(keys.room(room.id), room)
    await b.put(keys.message(room.id, n), msg)
    await b.put(keys.id(op.id), { stream: room.id, n })
    await b.put(keys.forward(msg.forward.id, op.id), {})
    if (files.length) await b.put(keys.file(op.id), { device, files })
  },

  async edit({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || found.msg.from !== from || !(await sealedOk(b, op))) return
    // Changing a poll would change what people have already voted for.
    if (found.msg.poll) return
    // Nor are the words of somebody else for the person who forwarded them to change.
    if (found.msg.forward) return
    if (!found.msg.parent && !canPost(me, found.room)) return
    const forwards = await Promise.all((await listForwards(b, op.id)).map((id) => getMessage(b, id)))
    for (const { key, msg } of [found, ...forwards.filter(Boolean)]) {
      msg.epoch = op.epoch
      msg.box = op.box
      msg.edited = true
      await b.put(key, msg)
    }
  },

  // With `original`, removing a forward also removes the original and all its other forwards.
  async delete({ b, op, from, me, meta }) {
    const found = await getMessage(b, op.id)
    if (!found || !isTime(op.ts)) return
    const { msg } = found
    const author = await read(b, keys.member(msg.from))
    if (!canDeleteMessage(me, author, msg, from)) return
    const by = { by: from, role: me.role, ts: op.ts }
    await takeDown(b, found, by, meta)
    if (op.original !== true || !msg.forward) return
    const { id, from: writer } = msg.forward
    if (!canDelete(me, await read(b, keys.member(writer)), writer === from)) return
    const original = await getMessage(b, id)
    if (original) await takeDown(b, original, by, meta)
    else await takeForwards(b, id, by, meta)
  },

  // Tells the people who can remove a message about it, and hides it from whoever reports it. The
  // app shows a report to nobody else, but like everything here it is in every member's copy.
  async report({ b, op, from, me, meta }) {
    if (!isTime(op.ts)) return
    const found = await getMessage(b, op.id)
    if (!found) return
    const { id, from: writer, room, parent } = found.msg
    if (!canReport(me, await read(b, keys.member(writer)), writer === from, meta)) return
    if ((await read(b, keys.report(id, from))) !== null) return
    const report = { room, ts: op.ts }
    if (parent) report.parent = parent
    await b.put(keys.report(id, from), report)
  },

  // Settles reports without removing the message. It names them, so that one which the person had
  // not seen yet stays open.
  async 'report-dismiss'({ b, op, from, me, meta }) {
    if (levelOf(meta) < REPORTS || !isTime(op.ts)) return
    if (!Array.isArray(op.reporters) || op.reporters.length > MAX_DISMISSED) return
    const found = await getMessage(b, op.id)
    if (!found) return
    const { id, from: writer } = found.msg
    if (!canHandleReport(me, await read(b, keys.member(writer)), writer === from)) return
    for (const key of op.reporters) {
      const report = isKey(key) ? await read(b, keys.report(id, key)) : null
      if (report === null || report.dismissed) continue
      await b.put(keys.report(id, key), { ...report, dismissed: { by: from, ts: op.ts } })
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

  // Sets everything that a person has chosen in a poll. No choices takes the vote back.
  async vote({ b, op, from }) {
    const { choices, ts } = op
    if (!Array.isArray(choices) || choices.length > MAX_OPTIONS || !isTime(ts)) return
    if (new Set(choices).size !== choices.length) return
    const found = await getMessage(b, op.id)
    if (!found || !found.msg.poll) return
    const { key, msg } = found
    const poll = msg.poll
    if (pollEnded(poll, ts) || (choices.length > 1 && !poll.multiple)) return
    if (!choices.every((id) => poll.options.some((o) => o.id === id))) return

    const voteKey = keys.vote(msg.id, from)
    const before = await read(b, voteKey)
    if (before === null ? choices.length === 0 : !poll.revote) return
    for (const option of poll.options) {
      const had = before !== null && before.choices.includes(option.id)
      const has = choices.includes(option.id)
      if (had !== has) option.n += has ? 1 : -1
    }
    if (before === null) poll.voters++
    if (choices.length) await b.put(voteKey, { choices, ts })
    else {
      poll.voters--
      await b.del(voteKey)
    }
    await b.put(key, msg)
  },

  async 'poll-close'({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || !found.msg.poll) return
    if (!canClosePoll(me, found.msg, found.room, found.msg.from === from)) return
    found.msg.poll.closed = true
    await b.put(found.key, found.msg)
  },

  async 'option-add'({ b, op, from }) {
    if (!isId(op.option) || !isTime(op.ts) || !(await sealedOk(b, op))) return
    const found = await getMessage(b, op.id)
    if (!found || !canAddOption(found.msg, found.room)) return
    const { poll } = found.msg
    if (pollEnded(poll, op.ts) || poll.options.length >= MAX_OPTIONS) return
    if (poll.options.some((o) => o.id === op.option)) return
    poll.options.push({ id: op.option, n: 0, by: from, epoch: op.epoch, box: op.box })
    await b.put(found.key, found.msg)
  },

  async 'option-delete'({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || !found.msg.poll || found.msg.poll.closed) return
    const { key, msg } = found
    const option = msg.poll.options.find((o) => o.id === op.option)
    if (!option || !option.by) return
    const adder = await read(b, keys.member(option.by))
    const mine = await read(b, keys.vote(msg.id, from))
    const voted = mine !== null && mine.choices.includes(option.id)
    if (!canDropOption(me, msg, option, adder, from, voted)) return

    await dropOption(b, msg, option)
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
  LEVEL,
  PARTS,
  THEMES,
  levelOf,
  apply,
  encode,
  decode,
  keys,
  range,
  devicePayload,
  signedBy,
  installPayload,
  chainOk,
  canRunRooms,
  canModerate,
  canRemove,
  canRemovePicture,
  inviteGroup,
  canInvite,
  canSetInvites,
  canPost,
  canDelete,
  canDeleteAll,
  canDeleteMessage,
  canForward,
  originOf,
  listForwards,
  canHandleReport,
  canReport,
  canAddOption,
  canClosePoll,
  canDropOption,
  pollEnded,
  newKeep,
  keepTime,
  expiryOf,
  newest,
  MAX_CHAIN,
  MAX_FILES,
  MAX_OPTIONS,
  MAX_DISMISSED
}
