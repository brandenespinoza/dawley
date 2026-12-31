const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, texts, forge, synced, oldChannel, comment, comments } = require('./helpers')
const box = require('../lib/crypto')
const { LEVEL } = require('../lib/rules')

const opts = { timeout: 120000 }
const roleOf = async (viewer, peer) =>
  ((await viewer.state()).members.find((m) => m.key === peer.me) || {}).role

test('rooms: everyone posts, replies, edits, reacts and deletes their own', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await until(async () => (await ana.state()).rooms.length === 1)

  const first = await ana.send({ room, text: 'hello' })
  await until(async () => (await texts(owner, room)).includes('hello'))
  const second = await owner.send({ room, text: 'welcome', reply: first })
  await until(async () => (await texts(ana, room)).includes('welcome'))
  t.is((await ana.messages({ room })).messages[1].reply.text, 'hello')
  t.is((await ana.state()).rooms[0].unread, 1)
  await ana.markRead({ room })
  t.is((await ana.state()).rooms[0].unread, 0)

  await ana.edit({ id: first, text: 'hello all' })
  await ana.react({ id: second, emoji: '👍', on: true })
  await synced(owner, ana)
  const seen = (await owner.messages({ room })).messages
  t.is(seen[0].text, 'hello all')
  t.ok(seen[0].edited)
  t.alike(seen[1].reactions, [{ emoji: '👍', count: 1, mine: false }])

  await forge(ana, { t: 'delete', id: second, ts: Date.now() })
  await ana.remove({ id: first })
  await synced(owner, ana)
  t.alike(await texts(ana, room), ['welcome'], 'a user cannot delete the message of another')
  t.alike([...owner.errors, ...ana.errors], [])
})

test('channels: only admins post, everyone reacts', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, mod, ana] = await community('mod', 'ana')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'launch' })
  await synced(owner, mod, ana)

  await t.exception(ana.send({ room: channel, text: 'spam' }), /cannot post/)
  await t.exception(mod.send({ room: channel, text: 'spam' }), /cannot post/)
  await t.exception(comment(ana, { room: channel, parent: post, text: 'spam' }), /cannot comment/)
  await ana.react({ id: post, emoji: '🎉', on: true })
  await mod.remove({ id: post })
  await synced(owner, mod, ana)
  t.alike(await texts(ana, channel), ['launch'], 'a mod cannot delete an admin post')
  t.is((await owner.message(post)).reactions[0].count, 1)

  await owner.editRoom({ id: channel, name: 'Updates' })
  await synced(owner, mod, ana)
  t.is((await ana.state()).rooms[0].name, 'Updates')

  await owner.deleteRoom({ id: channel })
  await synced(owner, mod, ana)
  t.is((await ana.state()).rooms.length, 0)
})

test('comments from version 0.4.1 leave no trace', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const channel = await oldChannel(owner)
  const post = await owner.send({ room: channel, text: 'launch' })
  await synced(owner, ana)
  const id = await comment(ana, { room: channel, parent: post, text: 'rude https://a.example' })
  await synced(owner, ana)
  t.alike(await comments(owner, post), ['rude https://a.example'], 'it is there')
  await forge(ana, { t: 'report', id, ts: Date.now() })
  await synced(owner, ana)

  t.alike(await texts(owner, channel), ['launch'])
  t.is(await owner.message(id), null)
  t.alike(await owner.search({ text: 'rude' }), [])
  t.alike(await owner.shared({ room: channel, kind: 'links' }), [])
  t.is(await owner.countPosts({ key: ana.me }), 0)
  const state = await owner.state()
  const [room] = state.rooms
  t.alike([room.unread, room.last.text], [0, 'launch'])
  t.absent((state.reports || []).some((r) => r.post.id === id))

  // The first change to the channel ends comments for everybody.
  await owner.editRoom({ id: channel, name: 'News' })
  await synced(owner, ana)
  await t.exception(comment(ana, { room: channel, parent: post, text: 'more' }), /cannot comment/)
})

test('roles: a modified app cannot exceed its role', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, admin, mod, ana] = await community('admin', 'mod', 'ana')
  await owner.setRole({ key: admin.me, role: 'admin' })
  await synced(owner, admin, mod, ana)
  await admin.setRole({ key: mod.me, role: 'mod' })
  await synced(owner, admin, mod, ana)
  // The owner's app raises the level by itself, which would look like a change by someone else.
  await until(async () => (await owner._meta()).level === LEVEL, 'the owner raises the level')
  const before = { ...(await owner._meta()) }

  const key = box.randomBytes(32)
  const sealed = { epoch: before.epoch, box: box.seal({ name: 'x' }, key) }
  for (const peer of [mod, ana]) {
    await forge(peer, { t: 'room', id: box.randomId(), kind: 'room', ts: 1, ...sealed })
    await forge(peer, { t: 'role', key: peer.me, role: 'admin' })
    await forge(peer, { t: 'transfer', key: peer.me })
    await forge(peer, { t: 'community', ...sealed })
    await forge(peer, { t: 'remove', key: admin.me, ts: Date.now() })
  }
  await forge(ana, { t: 'remove', key: mod.me, ts: Date.now() })
  await forge(ana, { t: 'init', boxKey: ana.me, files: ana.me, ts: 1, ...sealed })
  await forge(admin, { t: 'remove', key: owner.me, ts: Date.now() })
  await forge(admin, { t: 'role', key: owner.me, role: 'user' })
  await forge(admin, { t: 'transfer', key: admin.me })
  // Malformed input must be skipped, not crash the community.
  await ana.base.append(Buffer.from('not json'))
  await ana.base.append(Buffer.from('null'))
  for (const op of [
    { t: '__proto__' },
    { t: 'toString' },
    { t: 'message' },
    { t: 'message', id: { a: 1 }, room: [], ts: 'x', files: 7 },
    { t: 'join', grants: null },
    { t: 'react', id: 5, emoji: {} },
    { t: 'grant', key: '../x' },
    { t: 'edit', id: 'meta' }
  ]) {
    await forge(ana, op)
  }
  await synced(owner, admin, mod, ana)

  t.is((await owner.state()).rooms.length, 0)
  t.is(await roleOf(owner, owner), 'owner')
  t.is(await roleOf(owner, admin), 'admin')
  t.is(await roleOf(owner, mod), 'mod')
  t.is(await roleOf(owner, ana), 'user')
  t.alike(await owner._meta(), before)
  for (const p of [owner, admin, mod, ana]) t.alike(p.errors, [])
})

test('removal: cut off from new messages, key kept out', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, mod, ana, bad] = await community('mod', 'ana', 'bad')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await owner.send({ room, text: 'before' })
  await synced(owner, mod, ana, bad)

  await mod.removeMember({ key: bad.me })
  await until(async () => (await bad.state()).status === 'removed')
  await synced(owner, mod, ana)
  await ana.send({ room, text: 'after' })
  await synced(owner, mod, ana, bad)

  t.alike(await texts(owner, room), ['before', 'after'])
  const leaked = (await bad.messages({ room })).messages[1]
  t.ok(leaked.locked, 'the removed member cannot decrypt new messages')
  await t.exception(bad.send({ room, text: 'hi' }), /not a member/)
})

test('two moderators removing different people while offline', opts, async (t) => {
  const { community, peer } = await setup(t)
  let [owner, mod, x, y, ana] = await community('mod', 'x', 'y', 'ana')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, mod, x, y, ana)
  for (const p of [mod, x, y, ana]) await p.stop()

  await owner.removeMember({ key: x.me })
  await owner.stop()
  mod = await peer('mod')
  await mod.removeMember({ key: y.me })
  owner = await peer('owner')
  x = await peer('x')
  y = await peer('y')
  ana = await peer('ana')
  await synced(owner, mod, ana)
  await until(async () => !(await owner._meta()).rotate, 'key replaced')
  await synced(owner, mod, ana, x, y)
  await until(async () => !(await ana.state()).locked)
  await ana.send({ room, text: 'secret' })
  await synced(owner, mod, ana, x, y)
  t.alike(await texts(owner, room), ['secret'])
  t.ok((await x.messages({ room })).messages[0].locked)
  t.ok((await y.messages({ room })).messages[0].locked)
})

test('ownership transfer, then the former owner disappears', opts, async (t) => {
  const { community, member } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await t.exception(owner.leave(), /Hand the community over/)
  await synced(owner, ana, ben)
  await owner.transferOwnership({ key: ana.me })
  await synced(owner, ana, ben)
  t.is(await roleOf(ben, ana), 'owner')
  t.is(await roleOf(ben, owner), 'admin')
  await until(() => ana.base.isIndexer && !owner.base.isIndexer, 'the new owner settles history')
  await synced(owner, ana, ben)
  await owner.stop()

  await ana.removeMember({ key: owner.me })
  for (let i = 0; i < 20; i++) await ben.send({ room, text: 'm' + i })
  await synced(ana, ben)
  const signed = ana.base.signedLength
  await ben.send({ room, text: 'last' })
  await until(() => ana.base.signedLength > signed, 'history keeps settling')
  const cara = await member(ana, 'cara')
  await synced(ana, ben, cara)
  t.is((await texts(cara, room)).length, 21)
  await cara.leave()
  await until(async () => (await ana.state()).members.length === 2)
  await until(async () => !(await ana._meta()).rotate)
  t.pass()
})

test('an always-on peer delivers messages and files, and admits people', opts, async (t) => {
  const { root, community, peer, member } = await setup(t)
  let [owner, ana] = await community('ana')
  const relay = await member(owner, 'relay', { mirror: true })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, relay)
  await ana.stop()

  const data = box.randomBytes(200000)
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, data)
  const id = await owner.send({
    room,
    text: 'look',
    files: [{ path: file, name: 'photo.png', type: 'image/png' }]
  })
  const invite = await owner.createInvite({ label: 'Test' })
  await synced(owner, relay)
  await until(async () => {
    const core = await relay._filesOf(owner.device)
    return core.has(0, 4)
  }, 'relay stores the file')
  await owner.stop()

  ana = await peer('ana')
  await until(async () => (await texts(ana, room)).includes('look'))
  const out = path.join(root, 'out.png')
  await ana.saveFile({ id, index: 0, to: out })
  t.ok(fs.readFileSync(out).equals(data), 'the file arrives intact')
  const raw = await (await ana._filesOf(owner.device)).get(0)
  t.absent(raw.includes(data.subarray(0, 32)), 'the file is encrypted in storage')

  const ben = await peer('ben')
  await ben.join({ invite, name: 'Ben' })
  await until(async () => (await texts(ben, room)).includes('look'), 'ben joins without the owner')

  owner = await peer('owner')
  await owner.remove({ id })
  await synced(owner, relay, ana)
  await until(async () => !(await (await relay._filesOf(owner.device)).has(0)), 'copies are erased')
  t.pass()
})

test('a member can write while the history gets a new order', opts, async (t) => {
  const { peer, member } = await setup(t)
  const owner = await peer('owner')
  await owner.create({ community: 'Test', name: 'Owner' })
  const people = [await member(owner, 'one'), await member(owner, 'two')]
  await synced(owner, ...people)
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const invite = await owner.createInvite({ label: 'Late' })
  await synced(owner, ...people)
  // Without the owner nothing is final, and what is written at the same time is sorted by device.
  await owner.stop()
  const [early, host] = people.sort((a, b) => (a.device < b.device ? -1 : 1))
  await early.swarm.suspend()
  await early.send({ room, text: 'from before' })

  const late = await peer('late')
  await late.join({ invite, name: 'Late' })
  await until(async () => (await late.state()).status === 'ready', 'late joins')
  await synced(host, late)

  // Now `early` comes back with a message that belongs before the one that let `late` in.
  const writer = late.base.localWriter
  let removed = writer.isRemoved
  let sent = null
  let status = null
  Object.defineProperty(writer, 'isRemoved', {
    get: () => removed,
    set(value) {
      removed = value
      if (!value || sent) return
      sent = late.send({ room, text: 'just now' })
      sent.catch(() => {})
      status = late.state().then((state) => state.status)
    }
  })
  await early.swarm.resume()
  await until(() => sent !== null, 'a new order')
  await t.execution(sent)
  t.is(await status, 'ready')
  await synced(early, host, late)
  t.alike((await texts(early, room)).sort(), ['from before', 'just now'])
  for (const p of [early, host, late]) t.alike(p.errors, [])
})

test('what fails because a community was closed is not reported', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const { base } = ana
  base.emit('error', new Error('A real one'))
  t.is(ana.errors.length, 1)
  await ana.stop()
  base.emit('error', new Error('Corestore is closed'))
  t.is(ana.errors.length, 1)
  t.alike(owner.errors, [])
})

test('someone new fetches the whole history, and can use it without a connection', opts, async (t) => {
  const { community, member } = await setup(t)
  const [owner] = await community()
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  for (let i = 0; i < 150; i++) await owner.send({ room, text: 'm' + i })
  const late = await member(owner, 'late')
  await until(() => {
    const views = late.base._viewStore.getViews()
    return views.every(({ core }) => core.contiguousLength === core.length)
  }, 'the whole history is here')
  await owner.stop()
  await late.send({ room, text: 'alone' })
  const { messages } = await late.messages({ room, limit: 1000 })
  t.is(messages.length, 151)
  t.alike(late.errors, [])
})

test('a connection that arrives while a community closes is turned away', opts, async (t) => {
  const { community } = await setup(t)
  const [owner] = await community()
  const { swarm } = owner
  await owner.stop()
  let destroyed = false
  swarm.emit('connection', { on() {}, destroy: () => (destroyed = true) })
  t.ok(destroyed)
})

test('someone who was let in by a person who is being banned stays', { timeout: 120000 }, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await until(async () => (await ben._meta()).level === LEVEL, 'the new rules apply')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const invite = await owner.createInvite({ label: 'Friends' })
  await synced(owner, ana, ben)

  // Only Ben's device can let Carl in.
  await owner.swarm.suspend()
  await ana.swarm.suspend()
  await owner.removeMember({ key: ben.me })
  const carl = await peer('carl')
  await carl.join({ invite, name: 'Carl' })
  await ready(carl, 'carl')
  await carl.send({ room, text: 'hi' })
  await ben.send({ room, text: 'from ben' })
  await owner.swarm.resume()
  await ana.swarm.resume()
  await synced(owner, ana, carl)

  for (const p of [owner, ana, carl]) await until(async () => (await texts(p, room)).join() === 'hi', 'only Carl counts')
  await until(async () => (await ben.state()).status === 'removed', 'Ben is banned')
  t.is((await carl.state()).status, 'ready')
  await until(async () => (await carl._key((await carl._meta()).epoch)) !== null, 'the owner passes on the new key')
  await carl.send({ room, text: 'later' })
  await synced(owner, ana, carl)
  t.alike(await texts(ana, room), ['hi', 'later'])
})

test('what a banned person still writes is ignored, and not fetched for ever', { timeout: 120000 }, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await until(async () => (await ben._meta()).level === LEVEL, 'the new rules apply')
  await owner.removeMember({ key: ben.me })
  await synced(owner, ana, ben)
  const isWriter = async () => !(await owner.base.system.get(ben.base.local.key)).isRemoved
  await forge(ben, { t: 'leave', ts: Date.now() })
  await synced(owner, ana, ben)
  t.is((await ben.state()).status, 'removed')
  t.ok(await isWriter())
  for (let i = 0; i < 3; i++) await forge(ben, { t: 'nothing', text: 'x'.repeat(400 * 1024) })
  await until(async () => !(await isWriter()), 'cut off')
  await synced(owner, ana)
  t.alike(owner.errors, [])
})
