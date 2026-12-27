const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, texts, forge, synced } = require('./helpers')
const { range } = require('../lib/rules')
const box = require('../lib/crypto')

const opts = { timeout: 120000 }
const list = async (peer, room, parent) => (await peer.messages({ room, parent })).messages
const removals = async (peer, room, parent) =>
  (await list(peer, room, parent)).map((m) => [m.text, m.removed && `${m.removed.name} ${m.removed.role}`])
const has = async (peer, sender, from, to) => (await peer._filesOf(sender.device)).has(from, to)

async function team(community) {
  const peers = await community('admin', 'mod', 'ana', 'bad')
  const [owner, admin, mod] = peers
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  return peers
}

test('a removed message stays visible to admins and the owner, with who removed it', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana, bad] = peers
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(...peers)

  const rude = await bad.send({ room, text: 'rude' })
  const own = await bad.send({ room, text: 'typo' })
  await synced(...peers)
  await ana.send({ room, text: 'answer', reply: rude })
  await owner.pin({ id: rude, on: true })
  await synced(...peers)
  await mod.remove({ id: rude })
  await bad.remove({ id: own })
  await synced(...peers)

  for (const p of [owner, admin]) {
    t.alike(await removals(p, room), [['rude', 'mod mod'], ['answer', null]])
    const [message, answer] = await list(p, room)
    t.absent(message.canDelete)
    t.ok(answer.replyGone, 'replies do not quote it')
  }
  for (const p of [mod, ana, bad]) {
    t.alike(await removals(p, room), [['answer', null]])
    t.is(await p.message(rude), null)
  }
  const state = await owner.state()
  t.is(state.rooms[0].pin, null)
  t.is(state.rooms[0].last.text, 'answer')
  t.alike(await owner.search({ text: 'rude' }), [])

  // Nobody can act on it any more, and its author cannot destroy it.
  const { epoch } = await bad._meta()
  const sealed = { epoch, box: box.seal({ text: 'changed' }, await bad._key(epoch)) }
  await forge(bad, { t: 'delete', id: rude, ts: Date.now() })
  await forge(bad, { t: 'edit', id: rude, ...sealed })
  await forge(bad, { t: 'react', id: rude, emoji: '👍', on: true })
  await forge(admin, { t: 'delete', id: rude, ts: Date.now() })
  await synced(...peers)
  t.alike(await removals(owner, room), [['rude', 'mod mod'], ['answer', null]])
  t.alike((await list(owner, room))[0].reactions, [])

  // What people see follows their role.
  await owner.setRole({ key: admin.me, role: 'user' })
  await owner.setRole({ key: ana.me, role: 'admin' })
  await synced(...peers)
  t.alike(await texts(admin, room), ['answer'])
  t.alike(await texts(ana, room), ['rude', 'answer'])
  for (const p of peers) t.alike(p.errors, [])
})

test('comments go with their post', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana] = peers
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const first = await admin.send({ room: channel, text: 'first' })
  const second = await admin.send({ room: channel, text: 'second' })
  await synced(...peers)
  for (const parent of [first, second]) {
    await ana.send({ room: channel, parent, text: 'one' })
    await ana.send({ room: channel, parent, text: 'two' })
  }
  await synced(...peers)
  const [comment] = await list(mod, channel, first)
  await mod.remove({ id: comment.id })
  await synced(...peers)
  const counts = async (p) => (await list(p, channel)).map((m) => [m.comments, m.removedComments])
  t.alike(await counts(owner), [[1, 1], [2, 0]])
  t.alike(await counts(ana), [[1, 0], [2, 0]], 'members are not told about removed comments')

  // Somebody else removes the post: admins can still review everything.
  await owner.remove({ id: first })
  // The author deletes their own: post and comments are erased.
  await admin.remove({ id: second })
  await synced(...peers)
  t.alike(await removals(admin, channel), [['first', 'Owner owner']])
  t.alike(await counts(admin), [[0, 2]])
  t.alike(await removals(admin, channel, first), [['one', 'mod mod'], ['two', 'Owner owner']])
  t.alike(await texts(ana, channel), [])
  t.alike(await texts(ana, channel, first), [])
  for await (const { key } of ana.base.view.createReadStream(range(`msg/${second}/`))) t.fail(key)
  for (const p of peers) t.alike(p.errors, [])
})

test('admins can restore or erase what was removed', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana, bad] = peers
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await admin.send({ room: channel, text: 'post' })
  await synced(...peers)
  const rude = await bad.send({ room: channel, parent: post, text: 'rude' })
  await synced(...peers)
  const kind = await ana.send({ room: channel, parent: post, text: 'kind' })
  await synced(...peers)
  const poll = await ana.createPoll({ room: channel, parent: post, question: 'Q?', options: [{ text: 'A' }] })
  await synced(...peers)
  await bad.vote({ id: poll, choices: ['0'] })
  await synced(...peers)
  await mod.remove({ id: rude })
  await synced(...peers)
  await owner.remove({ id: post })
  await synced(...peers)
  t.alike((await list(owner, channel, post)).map((m) => m.removed.canRestore), [false, false, false])

  // Only admins and the owner may, and a comment cannot come back before its post.
  for (const p of [mod, ana, bad]) {
    await forge(p, { t: 'restore', id: post })
    await forge(p, { t: 'erase', id: post })
  }
  await forge(owner, { t: 'restore', id: kind })
  await synced(...peers)
  t.alike(await removals(owner, channel), [['post', 'Owner owner']])
  t.is((await list(owner, channel, post)).filter((m) => m.removed).length, 3)

  await admin.restore({ id: post })
  await synced(...peers)
  t.alike(await texts(ana, channel), ['post'])
  t.alike(await texts(ana, channel, post), ['kind', ''], 'without the comment that was removed before')
  t.is((await ana.polls({ room: channel }))[0].poll.voters, 1, 'polls keep their votes')
  const counts = async () => (await list(owner, channel)).map((m) => [m.comments, m.removedComments])
  t.alike(await counts(), [[2, 1]])

  await admin.restore({ id: rude })
  await synced(...peers)
  t.alike(await texts(ana, channel, post), ['rude', 'kind', ''])
  t.alike(await counts(), [[3, 0]])

  // Restoring or erasing applies only to what is removed.
  await forge(owner, { t: 'erase', id: kind })
  await mod.remove({ id: rude })
  await synced(...peers)
  await owner.erase({ id: rude })
  await synced(...peers)
  t.alike(await texts(owner, channel, post), ['kind', ''])
  t.alike(await counts(), [[2, 0]])
  await forge(owner, { t: 'restore', id: rude })
  await owner.remove({ id: post })
  await synced(...peers)
  await owner.erase({ id: post })
  await synced(...peers)
  t.alike(await texts(owner, channel), [])
  t.alike(await owner._list(`msg/${post}/`), [], 'comments are erased with their post')
  t.alike(await owner._list('vote/'), [])
  for (const p of peers) t.alike(p.errors, [])
})

test('removing a person can remove everything they posted', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana, bad] = peers
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const other = await owner.createRoom({ kind: 'room', name: 'Other' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'post' })
  await synced(...peers)
  const early = await bad.send({ room, text: 'spam 1' })
  await bad.send({ room: other, text: 'spam 2' })
  await bad.send({ room: channel, parent: post, text: 'spam 3' })
  const poll = await bad.createPoll({ room, question: 'Spam?', options: [{ text: 'Yes' }, { text: 'No' }] })
  await ana.send({ room, text: 'fine' })
  await synced(...peers)
  await ana.vote({ id: poll, choices: ['0'] })
  await synced(...peers)
  await admin.remove({ id: early })
  await synced(...peers)

  // Members cannot do this, and mods cannot do it to an admin.
  await forge(ana, { t: 'remove', key: bad.me, posts: true, ts: Date.now() })
  await forge(mod, { t: 'remove', key: owner.me, posts: true, ts: Date.now() })
  await synced(...peers)
  t.is((await list(ana, other)).length, 1)

  await mod.removeMember({ key: bad.me, posts: true })
  const rest = [owner, admin, mod, ana]
  await synced(...rest)
  for (const p of [mod, ana]) {
    t.alike(await texts(p, room), ['fine'])
    t.alike(await texts(p, other), [])
    t.alike(await texts(p, channel, post), [])
    t.is((await list(p, channel))[0].comments, 0)
    t.alike(await p.polls({ room }), [])
  }
  t.alike(await removals(owner, room), [['spam 1', 'admin admin'], ['', 'mod mod'], ['fine', null]])
  t.alike(await removals(owner, channel, post), [['spam 3', 'mod mod']])
  const seen = (await list(owner, room))[1].poll
  t.is(seen.question, 'Spam?')
  t.ok(seen.closed && !seen.canVote)
  t.is(seen.options[0].votes, 1, 'admins still see the votes')
  t.alike(await owner.polls({ room }), [])
  for (const p of rest) t.alike(p.errors, [])
})

test('removing a person leaves their posts alone unless asked', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, bad] = await community('ana', 'bad')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, bad)
  await bad.send({ room, text: 'hello' })
  await synced(owner, ana, bad)
  await owner.removeMember({ key: bad.me })
  await synced(owner, ana)
  t.alike(await removals(ana, room), [['hello', null]])
})

test('removed files stay with admins, the always-on peer and their sender, and can come back', opts, async (t) => {
  const { root, community, member, peer } = await setup(t)
  let [owner, mod, ana, bad] = await community('mod', 'ana', 'bad')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const relay = await member(owner, 'relay', { mirror: true })
  const all = () => [owner, mod, ana, bad, relay]
  const data = box.randomBytes(100000) // two chunks
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, data)
  const files = [{ path: file, name: 'photo.png', type: 'image/png' }]
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'post' })
  await synced(...all())
  const id = await bad.send({ room, files })
  await synced(...all())
  await until(() => has(relay, bad, 0, 2), 'relay stores the file')
  await ana.readImage({ id, index: 0 })
  t.ok(await has(ana, bad, 0, 2))

  await mod.remove({ id })
  await synced(...all())
  for (const p of [mod, ana]) {
    await until(async () => !(await has(p, bad, 0, 1)) && !(await has(p, bad, 1, 2)), 'members erase it')
  }
  for (const p of [mod, ana, bad]) {
    await t.exception(p.readImage({ id, index: 0 }), /no longer there/)
  }
  // The owner never opened the picture before, so it comes from the always-on peer.
  t.is((await owner.readImage({ id, index: 0 })).data, data.toString('base64'))
  await new Promise((resolve) => setTimeout(resolve, 1500)) // a few rounds of housekeeping
  t.ok((await has(owner, bad, 0, 2)) && (await has(relay, bad, 0, 2)), 'and is kept')

  // Restored without the sender, everyone can fetch it again. Removed again, it goes again.
  await bad.stop()
  const online = () => [owner, mod, ana, relay]
  await owner.restore({ id })
  await synced(...online())
  t.is((await ana.readImage({ id, index: 0 })).data, data.toString('base64'), 'restored with its file')
  await mod.remove({ id })
  await synced(...online())
  await until(async () => !(await has(ana, bad, 0, 1)) && !(await has(ana, bad, 1, 2)), 'erased again')
  bad = await peer('bad')
  await synced(...all())

  // A comment written offline, on a post that is gone by the time it arrives.
  await ana.stop()
  const alone = await peer('ana', { bootstrap: [] })
  await alone.send({ room: channel, parent: post, files })
  t.ok(await has(alone, alone, 0, 2))
  await alone.stop()
  await owner.remove({ id: post })
  ana = await peer('ana')
  await synced(...all())
  await until(async () => !(await has(ana, ana, 0, 1)), 'files of a late comment are erased')

  // Erasing for good reaches the devices that kept the file.
  await owner.erase({ id })
  await synced(...all())
  for (const p of all()) await until(async () => !(await has(p, bad, 0, 1)) && !(await has(p, bad, 1, 2)), 'erased')

  // Deleting a room erases removed files too.
  const last = await bad.send({ room, files })
  await synced(...all())
  await owner.remove({ id: last })
  await synced(...all())
  await owner.readImage({ id: last, index: 0 })
  await owner.deleteRoom({ id: room })
  await synced(...all())
  for (const p of all()) await until(async () => !(await has(p, bad, 2, 3)) && !(await has(p, bad, 3, 4)), 'erased')
  for (const p of all()) t.alike(p.errors, [])
})

test('a time limit also deletes removed messages', opts, async (t) => {
  const { community } = await setup(t)
  const DAY = 24 * 60 * 60 * 1000
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General', keep: { n: 1, unit: 'week' } })
  await synced(owner, ana)
  const old = await ana.send({ room, text: 'old' })
  await synced(owner, ana)
  await owner.remove({ id: old })
  await synced(owner, ana)
  t.alike(await texts(owner, room), ['old'])
  owner.now = ana.now = () => Date.now() + 8 * DAY
  t.alike(await texts(owner, room), [], 'hidden on time')
  await ana.send({ room, text: 'new' })
  owner._nextExpire = 0
  owner._changed()
  await until(async () => {
    const stored = await owner._list('msg/')
    return stored.length === 1 && !stored[0].removed
  }, 'gone from the data')
  t.alike([...owner.errors, ...ana.errors], [])
})
