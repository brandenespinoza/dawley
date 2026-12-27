const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, texts, forge, synced } = require('./helpers')
const { keys, range } = require('../lib/rules')
const box = require('../lib/crypto')

const opts = { timeout: 120000 }
const DAY = 24 * 60 * 60 * 1000
const days = (n) => ({ n, unit: 'day' })
const later = (n, ...peers) => peers.forEach((p) => (p.now = () => Date.now() + n * DAY))
const stored = async (peer, prefix) => {
  const out = []
  for await (const { key, value } of peer.base.view.createReadStream(range(prefix))) {
    if (!value.deleted) out.push(key)
  }
  return out
}
// Lets a device look for expired content now, instead of within the hour.
const sweep = async (peer) => {
  peer._nextExpire = 0
  await peer._maintain()
}

test('a limit covers older content, with its files, votes, comments and pin', opts, async (t) => {
  const { root, community, member } = await setup(t)
  const [owner, ana] = await community('ana')
  const relay = await member(owner, 'relay', { mirror: true })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const other = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, relay)

  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, box.randomBytes(100000))
  const old = await owner.send({ room: channel, text: 'old', files: [{ path: file, name: 'p', type: 'image/png' }] })
  const poll = await owner.createPoll({ room: channel, question: 'Q?', options: [{ text: 'A' }, { text: 'B' }] })
  await owner.pin({ id: old, on: true })
  await owner.send({ room: other, text: 'elsewhere' })
  await synced(owner, ana, relay)
  await ana.vote({ id: poll, choices: ['0'] })
  await ana.send({ room: channel, parent: old, text: 'old comment' })
  await until(async () => (await relay._filesOf(owner.device)).has(0, 2), 'relay stores the file')

  later(10, owner, ana, relay)
  await ana.send({ room: channel, parent: old, text: 'new comment on an old post' })
  await owner.send({ room: channel, text: 'new' })
  await synced(owner, ana, relay)
  t.is(await owner.countOlder({ room: channel, keep: days(7) }), 4, 'two posts and two comments')
  t.is(await owner.countOlder({ room: channel, keep: days(11) }), 0)

  await owner.editRoom({ id: channel, name: 'News', keep: days(7) })
  await synced(owner, ana, relay)
  t.alike(await texts(ana, channel), ['new'])
  t.alike(await texts(ana, channel, old), [])
  t.is((await stored(ana, 'msg/')).length, 2, 'the messages are gone from the data, not only hidden')
  for (const prefix of ['poll/', 'vote/', 'file/']) t.alike(await stored(ana, prefix), [])
  const room = (await ana.state()).rooms.find((r) => r.id === channel)
  t.alike(room.keep, days(7))
  t.is(room.pin, null)
  t.alike(await texts(ana, other), ['elsewhere'], 'other rooms are not affected')
  t.is((await ana.search({ text: 'old' })).length, 0)
  for (const p of [owner, ana, relay]) {
    await until(async () => !(await (await p._filesOf(owner.device)).has(0)), 'copies of the file are erased')
  }
  t.alike([...owner.errors, ...ana.errors, ...relay.errors], [])
})

test('content expires on time without an admin, and never comes back', opts, async (t) => {
  const { root, community, member, peer } = await setup(t)
  let [owner, ana] = await community('ana')
  let relay = await member(owner, 'relay', { mirror: true })
  const room = await owner.createRoom({ kind: 'room', name: 'General', keep: days(7) })
  await synced(owner, ana, relay)
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, box.randomBytes(100000))
  const first = await ana.send({ room, text: 'first', files: [{ path: file, name: 'p', type: 'image/png' }] })
  const poll = await ana.createPoll({ room, question: 'Q?', options: [{ text: 'A' }] })
  await synced(owner, ana, relay)
  await until(async () => (await relay._filesOf(ana.device)).has(0, 2), 'relay stores the file')
  await owner.stop()

  later(6, ana, relay)
  await ana.send({ room, text: 'second' })
  t.is((await texts(ana, room)).length, 3)
  later(8, ana, relay)
  await synced(ana, relay)
  t.alike(await texts(ana, room), ['second'], 'hidden on time')
  t.is(await ana.message(first), null)
  t.alike(await ana.polls({ room }), [])
  t.is((await ana.state()).rooms[0].last.text, 'second')
  await t.exception(ana.readImage({ id: first, index: 0 }), /no longer there/)
  await t.exception(ana.vote({ id: poll, choices: ['0'] }), /no longer there/)
  await sweep(ana)
  await sweep(relay)
  t.absent(await ana.files.has(0), 'the sender erases the file')
  t.absent(await (await relay._filesOf(ana.device)).has(0), 'and so does the always-on peer')
  t.is((await stored(ana, 'msg/')).length, 3, 'but the messages wait for an admin')

  await relay.stop()
  relay = await peer('relay', { mirror: true, now: () => Date.now() + 8 * DAY })
  await relay._mirrorFiles()
  t.absent(await (await relay._filesOf(ana.device)).has(0), 'a restart does not fetch it again')

  // Admins delete up to the time of the newest message, see `expire` in rules.js.
  await ana.send({ room, text: 'third' })
  owner = await peer('owner', { now: () => Date.now() + 8 * DAY })
  await synced(owner, ana, relay)
  await until(async () => (await stored(ana, 'msg/')).length === 2, 'the admin deletes them')
  t.is(await owner.countOlder({ room, keep: days(1) }), 1, 'only the second is older than a day')

  // In a quiet room the last messages stay stored, but removing the limit must not reveal them.
  later(20, owner, ana, relay)
  await sweep(owner)
  await synced(owner, ana, relay)
  t.alike(await texts(ana, room), [])
  t.is((await stored(ana, 'msg/')).length, 2)
  await owner.editRoom({ id: room, name: 'General', keep: null })
  await synced(owner, ana, relay)
  t.alike(await texts(ana, room), [])
  t.is((await stored(ana, 'msg/')).length, 0)
  t.alike([...owner.errors, ...ana.errors, ...relay.errors], [])
})

test('only admins set or apply a limit', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, mod, ana] = await community('mod', 'ana')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await owner.send({ room, text: 'a' })
  await synced(owner, mod, ana)
  const { epoch, box: sealed } = await owner._get(keys.room(room))
  const far = Date.now() + 1000 * DAY
  const limit = { t: 'room-edit', id: room, epoch, box: sealed, ts: far }
  for (const p of [mod, ana]) await forge(p, { ...limit, keep: days(1) })
  for (const keep of [days(0), days(1.5), days(1000), { n: 1, unit: 'hour' }, { n: 1, unit: 'toString' }, 7, 'x', []]) {
    await forge(owner, { ...limit, keep })
  }
  await synced(owner, mod, ana)
  t.is((await ana.state()).rooms[0].keep, null)
  t.alike(await texts(ana, room), ['a'])

  await owner.editRoom({ id: room, name: 'General', keep: { n: 2, unit: 'week' } })
  await owner.editRoom({ id: room, name: 'Main' })
  await synced(owner, mod, ana)
  t.alike((await ana.state()).rooms[0].keep, { n: 2, unit: 'week' }, 'renaming keeps the limit')
  for (const p of [mod, ana]) await forge(p, { t: 'expire', id: room, ts: far })
  // An admin whose clock is years ahead does not delete recent messages for everyone.
  later(1000, owner)
  await sweep(owner)
  await forge(owner, { t: 'expire', id: room, ts: far })
  await synced(owner, mod, ana)
  t.alike(await texts(ana, room), ['a'])
  await t.exception(owner.createRoom({ kind: 'room', name: 'x', keep: days(0) }), /time limit/)
  t.alike([...owner.errors, ...mod.errors, ...ana.errors], [])
})
