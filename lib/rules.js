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
//   3: group and the other operations that start with it
const LEVEL = 3
const REPORTS = 2 // the level from which people can report messages
const GROUPS = 3 // the level from which members can create groups

const RANK = { user: 1, mod: 2, admin: 3, owner: 4 }
const MAX_BOX = 64 * 1024
const MAX_FILES = 10
const MAX_DEVICES = 10
const MAX_CHAIN = 16
const MAX_SIGNED_OUT = 100
const MAX_OPTIONS = 12
const MAX_DISMISSED = 1000
const MAX_GROUPS = 5 // that one person looks after, other than admins and the owner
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
  // Who joined a group, and who is blocked from it.
  place: (room, member) => 'place/' + room + '/' + member,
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

const levelOf = (meta) => meta.level || 1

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
const canPost = (actor, room) => room.kind !== 'channel' || canRunRooms(actor)

// A group is a room that any member can create. `room.by` is who looks after it: its creator, or
// whoever it was passed to, or null after that person left. Everyone else in the community can join,
// until they are blocked. The group uses the community's key, so that keeps people from taking part,
// but not from reading along with a modified app.
const canCreateGroup = (actor, meta, owned) =>
  levelOf(meta) >= GROUPS && meta.groups !== false && (canRunRooms(actor) || owned < MAX_GROUPS)
// Its name, its time limit, deleting it and passing it on. Rooms and channels are for admins.
const canRunRoom = (actor, room, own) => canRunRooms(actor) || own
// Who is in a group: for mods as well, who moderate in all of them.
const canManagePlaces = (actor, own) => canModerate(actor) || own
// Nobody can shut out the people who moderate, or whoever looks after the group.
const canBlock = (target, isTheirs) => !isTheirs && !canModerate(target)
// Someone who was blocked and became a mod since is no longer blocked.
const isBlocked = (member, place) => !!place && !!place.blocked && !canModerate(member)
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

async function apply(nodes, view, host, level = LEVEL) {
  const b = view.batch({ update: false })
  for (const node of nodes) {
    if (node.value === null) continue
    const op = decode(node.value)
    if (op === null || !Object.hasOwn(ops, op.t)) continue
    const from = b4a.toString(node.from.key, 'hex')
    const meta = await read(b, keys.meta)
    if (meta !== null && levelOf(meta) > level) host.interrupt('update needed')

    if (op.t === 'init') {
      if (meta === null && b4a.equals(node.from.key, host.key)) await ops.init({ b, op, from, host })
      continue
    }

    const device = meta && (await read(b, keys.device(from)))
    if (!device || device.status !== 'active') continue
    const me = await read(b, keys.member(device.member))
    await ops[op.t]({ b, op, from: device.member, device: from, me, meta, host })
    if (op.t === 'level' && levelOf(await read(b, keys.meta)) > level) host.interrupt('update needed')
  }
  await b.flush()
}

async function read(b, key) {
  const node = await b.get(key)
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

// Whether someone can post, react and vote in a room. In a group that takes having joined it.
async function takesPart(b, room, id, member) {
  if (room.kind !== 'group') return true
  const place = await read(b, keys.place(room.id, id))
  return place !== null && !isBlocked(member, place)
}

const isOwnGroup = (room, id) => room.kind === 'group' && room.by === id

async function getGroup(b, id) {
  const room = await getRoom(b, id)
  return room && room.kind === 'group' ? room : null
}

async function listGroups(b, by) {
  const out = []
  for await (const { value } of b.createReadStream(range('room/'))) {
    if (!value.deleted && isOwnGroup(value, by)) out.push(value)
  }
  return out
}

// `n` is where the group's messages were, so that what came before does not count as unread.
const putPlace = (b, room, member, ts) => b.put(keys.place(room.id, member), { n: room.n, ts })

// Takes someone who left or was removed out of every group. Admins look after the groups that they
// had. A block stays, so that leaving the community and coming back does not lift it.
async function dropPlaces(b, member) {
  for (const room of await listGroups(b, member)) await b.put(keys.room(room.id), { ...room, by: null })
  const gone = []
  for await (const { key, value } of b.createReadStream(range('place/'))) {
    if (key.endsWith('/' + member) && !value.blocked) gone.push(key)
  }
  for (const key of gone) await b.del(key)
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
    const writer = b4a.from(key, 'hex')
    // Autobase keeps the device that settles history until another has the job, see retire. The
    // status alone already makes everyone ignore what it writes.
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

// Removes what belongs to a message, other than its comments, before the message itself goes.
async function eraseContent(b, msg) {
  const reports = []
  for await (const { key } of b.createReadStream(range(keys.report(msg.id, '')))) reports.push(key)
  for (const key of reports) await b.del(key)
  if (msg.files.length) {
    await b.del(keys.file(msg.id))
    await b.put(keys.gone(msg.id), { device: msg.device, files: msg.files })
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
async function takeDown(b, { key, msg, room }, by) {
  for (const comment of await listMessages(b, msg.id)) {
    await eraseContent(b, comment.msg)
    await b.del(comment.key)
    await b.del(keys.id(comment.msg.id))
  }
  await eraseContent(b, msg)
  const { id, from, ts, parent: post } = msg
  const marker = { id, room: room.id, from, ts, files: [], reactions: [], comments: 0, removals: 0, removed: by }
  if (post) marker.parent = post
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
}

// Takes down everything that a member posted, in every room and channel.
async function takeDownAll(b, member, by) {
  const ids = []
  for await (const { value } of b.createReadStream(range('msg/'))) {
    if (value.from === member && !value.removed) ids.push(value.id)
  }
  for (const id of ids) {
    const found = await getMessage(b, id)
    if (found) await takeDown(b, found, by) // or it is a comment that went with its post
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
  async 'sign-out'({ b, op, from, me, meta, host }) {
    if (!isKey(op.key) || !me.devices.includes(op.key) || me.devices.length === 1) return
    await dropLinks(b, from)
    await dropDevices({ b, meta, host, devices: [op.key], status: 'signed-out' })
    if (canModerate(me)) await addEpoch(b, meta, op.next, from)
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
  async remove({ b, op, from, me, meta, host }) {
    if (!isKey(op.key) || op.key === from || !isTime(op.ts)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || !canRemove(me, target)) return
    await dropDevices({ b, meta, host, devices: target.devices, status: 'removed' })
    await b.put(keys.member(op.key), {
      ...target,
      status: 'removed',
      role: 'user',
      devices: [],
      ban: { by: from, role: me.role, ts: op.ts }
    })
    await dropPlaces(b, op.key)
    if (op.posts === true) await takeDownAll(b, op.key, { by: from, role: me.role, ts: op.ts })
    // Their own invites and link codes stop working. Everyone else's stay, also the invite that
    // this person used: the ban itself is what keeps them out, see join.
    await dropInvites(b, (invite) => invite.by === op.key)
    await addEpoch(b, meta, op.next, from)
    await b.put(keys.meta, meta)
  },

  // Removes everything that a person posted, after they were removed or left.
  async 'delete-all'({ b, op, from, me }) {
    if (!isKey(op.key) || !isTime(op.ts)) return
    const target = await read(b, keys.member(op.key))
    if (!target || !canDeleteAll(me, target)) return
    await takeDownAll(b, op.key, { by: from, role: me.role, ts: op.ts })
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
      await takeDownAll(b, from, { by: from, role: me.role, ts: op.ts })
      await eraseTraces(b, from, op.ts)
    }
    await dropLinks(b, from)
    await dropManaged(b, from)
    await dropDevices({ b, meta, host, devices: me.devices, status: 'left' })
    await dropPlaces(b, from)
    await b.put(keys.member(from), { ...me, status: 'left', role: 'user', devices: [] })
    await b.put(keys.meta, meta)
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

  // Lets members create groups, or stops that. The groups that exist stay.
  async 'group-setting'({ b, op, me, meta }) {
    if (levelOf(meta) < GROUPS || !canRunRooms(me) || typeof op.on !== 'boolean') return
    await b.put(keys.meta, { ...meta, groups: op.on })
  },

  async group({ b, op, from, me, meta }) {
    if (!isId(op.id) || !isTime(op.ts) || !(await sealedOk(b, op))) return
    if (!canCreateGroup(me, meta, (await listGroups(b, from)).length)) return
    const keep = newKeep(op.keep === undefined ? null : op.keep)
    if (keep === undefined) return
    if ((await read(b, keys.room(op.id))) !== null) return
    const room = {
      id: op.id,
      kind: 'group',
      by: from,
      epoch: op.epoch,
      box: op.box,
      comments: false,
      keep,
      pin: null,
      n: 0,
      ts: op.ts
    }
    await b.put(keys.room(op.id), room)
    await putPlace(b, room, from, op.ts)
  },

  async 'group-join'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || !isTime(op.ts)) return
    const place = await read(b, keys.place(room.id, from))
    if (place !== null && (!place.blocked || isBlocked(me, place))) return
    await putPlace(b, room, from, op.ts)
  },

  // Whoever looks after a group passes it on or deletes it instead.
  async 'group-leave'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || room.by === from) return
    const place = await read(b, keys.place(room.id, from))
    if (place !== null && !isBlocked(me, place)) await b.del(keys.place(room.id, from))
  },

  // Puts someone in a group, also if they were blocked.
  async 'group-add'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || !isKey(op.key) || !isTime(op.ts) || !canManagePlaces(me, room.by === from)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active') return
    const place = await read(b, keys.place(room.id, op.key))
    if (place === null || place.blocked) await putPlace(b, room, op.key, op.ts)
  },

  // Takes someone out of a group for good, or keeps them out before they ever joined.
  async 'group-block'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || !isKey(op.key) || !isTime(op.ts) || !canManagePlaces(me, room.by === from)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active' || !canBlock(target, room.by === op.key)) return
    await b.put(keys.place(room.id, op.key), { blocked: { by: from }, ts: op.ts })
  },

  // They can join again, but are not put back.
  async 'group-unblock'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || !isKey(op.key) || !canManagePlaces(me, room.by === from)) return
    const place = await read(b, keys.place(room.id, op.key))
    if (place !== null && place.blocked) await b.del(keys.place(room.id, op.key))
  },

  // Makes someone else look after a group. Whoever did stays in it.
  async 'group-pass'({ b, op, from, me }) {
    const room = await getGroup(b, op.id)
    if (!room || !isKey(op.key) || !isTime(op.ts) || room.by === op.key) return
    if (!canRunRoom(me, room, room.by === from)) return
    const target = await read(b, keys.member(op.key))
    if (!target || target.status !== 'active') return
    if (!canRunRooms(target) && (await listGroups(b, op.key)).length >= MAX_GROUPS) return
    const place = await read(b, keys.place(room.id, op.key))
    if (place === null || place.blocked) await putPlace(b, room, op.key, op.ts)
    await b.put(keys.room(room.id), { ...room, by: op.key })
  },

  async 'room-edit'({ b, op, from, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRoom(me, room, isOwnGroup(room, from)) || !(await sealedOk(b, op))) return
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

  async 'room-delete'({ b, op, from, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !canRunRoom(me, room, isOwnGroup(room, from))) return
    await purge(b, room, Infinity)
    const places = []
    for await (const { key } of b.createReadStream(range(keys.place(room.id, '')))) places.push(key)
    for (const key of places) await b.del(key)
    await b.put(keys.room(op.id), { id: room.id, kind: room.kind, deleted: true })
  },

  // Deletes what is past the time limit for good. Every app already hides it by its own clock; the
  // app of an admin, or of whoever looks after a group, writes this now and then. The time counts only up to the room's newest message, so
  // that a computer whose clock is far ahead does not empty the room for everyone.
  async expire({ b, op, from, me }) {
    const room = await getRoom(b, op.id)
    if (!room || !room.keep || !canRunRoom(me, room, isOwnGroup(room, from)) || !isTime(op.ts)) return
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
    // Someone who was blocked while they were offline can have posted meanwhile.
    if (!(await takesPart(b, room, from, me))) return refuseFiles(b, op, device, files)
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

  async edit({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || found.msg.from !== from || !(await sealedOk(b, op))) return
    // Changing a poll would change what people have already voted for.
    if (found.msg.poll) return
    if (!found.msg.parent && !canPost(me, found.room)) return
    if (!(await takesPart(b, found.room, from, me))) return
    found.msg.epoch = op.epoch
    found.msg.box = op.box
    found.msg.edited = true
    await b.put(found.key, found.msg)
  },

  async delete({ b, op, from, me }) {
    const found = await getMessage(b, op.id)
    if (!found || !isTime(op.ts)) return
    const author = await read(b, keys.member(found.msg.from))
    if (!canDelete(me, author, found.msg.from === from)) return
    await takeDown(b, found, { by: from, role: me.role, ts: op.ts })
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

  async react({ b, op, from, me }) {
    if (typeof op.emoji !== 'string' || op.emoji.length < 1 || op.emoji.length > 16) return
    const found = await getMessage(b, op.id)
    if (!found || !(await takesPart(b, found.room, from, me))) return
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
  async vote({ b, op, from, me }) {
    const { choices, ts } = op
    if (!Array.isArray(choices) || choices.length > MAX_OPTIONS || !isTime(ts)) return
    if (new Set(choices).size !== choices.length) return
    const found = await getMessage(b, op.id)
    if (!found || !found.msg.poll || !(await takesPart(b, found.room, from, me))) return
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

  async 'option-add'({ b, op, from, me }) {
    if (!isId(op.option) || !isTime(op.ts) || !(await sealedOk(b, op))) return
    const found = await getMessage(b, op.id)
    if (!found || !canAddOption(found.msg, found.room)) return
    if (!(await takesPart(b, found.room, from, me))) return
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
  GROUPS,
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
  canCreateGroup,
  canRunRoom,
  canManagePlaces,
  canBlock,
  isBlocked,
  isOwnGroup,
  canDelete,
  canDeleteAll,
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
  MAX_DISMISSED,
  MAX_GROUPS
}
