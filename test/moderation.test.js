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

test('a removed message leaves a marker for admins and the owner, or none if its author removed it', opts, async (t) => {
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
    t.alike(await removals(p, room), [['', 'mod mod'], ['answer', null]])
    const [marker, answer] = await list(p, room)
    t.is(marker.from, bad.me)
    t.absent(marker.canDelete || marker.locked)
    t.ok(answer.replyGone)
    t.is(await p.message(own), null, 'nothing tells that the author removed one')
  }
  for (const p of [mod, ana, bad]) {
    t.alike(await removals(p, room), [['answer', null]])
    t.is(await p.message(rude), null)
  }
  const { box: content } = await owner._stored(rude)
  t.is(content, undefined, 'the marker holds no content')
  const state = await owner.state()
  t.is(state.rooms[0].pin, null)
  t.is(state.rooms[0].last.text, 'answer')

  // Nobody can change it, or claim to have removed it.
  const { epoch } = await bad._meta()
  const sealed = { epoch, box: box.seal({ text: 'changed' }, await bad._key(epoch)) }
  await forge(bad, { t: 'delete', id: rude, ts: Date.now() })
  await forge(bad, { t: 'edit', id: rude, ...sealed })
  await forge(bad, { t: 'react', id: rude, emoji: '👍', on: true })
  await forge(admin, { t: 'delete', id: rude, ts: Date.now() })
  await synced(...peers)
  t.alike((await removals(owner, room))[0], ['', 'mod mod'])

  // Who sees markers follows their role now, but a marker keeps the role of that time.
  await owner.setRole({ key: admin.me, role: 'user' })
  await owner.setRole({ key: mod.me, role: 'admin' })
  await synced(...peers)
  t.alike(await removals(admin, room), [['answer', null]])
  t.alike(await removals(mod, room), [['', 'mod mod'], ['answer', null]])
  for (const p of peers) t.alike(p.errors, [])
})

test('comments go with their post', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana] = peers
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await admin.send({ room: channel, text: 'post' })
  await synced(...peers)
  const one = await ana.send({ room: channel, parent: post, text: 'one' })
  await synced(...peers)
  await ana.send({ room: channel, parent: post, text: 'two' })
  await synced(...peers)
  await mod.remove({ id: one })
  await synced(...peers)
  const counts = async (p) => (await list(p, channel)).map((m) => [m.comments, m.removedComments])
  t.alike(await counts(owner), [[1, 1]])
  t.alike(await counts(ana), [[1, 0]], 'members are not told about removed comments')
  t.alike(await removals(owner, channel, post), [['', 'mod mod'], ['two', null]])

  const three = await ana.send({ room: channel, parent: post, text: 'three' })
  await synced(...peers)
  await ana.remove({ id: three })
  await synced(...peers)
  t.alike(await counts(owner), [[1, 1]], 'nobody is told about comments that their author removed')
  t.alike(await removals(owner, channel, post), [['', 'mod mod'], ['two', null]])

  await owner.remove({ id: post })
  await synced(...peers)
  t.alike(await removals(admin, channel), [['', 'Owner owner']])
  t.alike(await texts(ana, channel), [])
  t.alike(await ana._list(`msg/${post}/`), [], 'comments are gone from the data')
  for (const p of peers) t.alike(p.errors, [])
})

test('a reply to a message that its author removed only says that it is gone', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, , , ana, bad] = peers
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(...peers)
  const question = await ana.send({ room, text: 'question' })
  await synced(...peers)
  await bad.send({ room, text: 'answer', reply: question })
  await synced(...peers)
  await ana.remove({ id: question })
  await synced(...peers)
  for (const p of peers) {
    const messages = await list(p, room)
    t.alike(messages.map((m) => [m.text, m.reply, m.replyGone, m.replyReported]), [['answer', null, true, false]])
    t.alike(p.errors, [])
  }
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
  await synced(...peers)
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
  t.alike(await removals(owner, room), [['', 'admin admin'], ['', 'mod mod'], ['fine', null]])
  t.alike(await removals(owner, channel, post), [['', 'mod mod']])
  t.alike(await owner._list('vote/'), [])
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

test('files of removed messages and late comments are erased everywhere', opts, async (t) => {
  const { root, community, member, peer } = await setup(t)
  let [owner, mod, ana, bad] = await community('mod', 'ana', 'bad')
  await owner.setRole({ key: mod.me, role: 'mod' })
  const relay = await member(owner, 'relay', { mirror: true })
  const all = () => [owner, mod, ana, bad, relay]
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, box.randomBytes(100000)) // two chunks
  const files = [{ path: file, name: 'photo.png', type: 'image/png' }]
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'post' })
  await synced(...all())
  const id = await bad.send({ room, files })
  await synced(...all())
  await until(() => has(relay, bad, 0, 2), 'relay stores the file')
  await owner.readImage({ id, index: 0 })
  t.ok(await has(owner, bad, 0, 2))

  await mod.remove({ id })
  await synced(...all())
  for (const p of all()) {
    await until(async () => !(await has(p, bad, 0, 1)) && !(await has(p, bad, 1, 2)), 'erased')
    await t.exception(p.readImage({ id, index: 0 }), /no longer there/)
  }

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
  for (const p of all()) t.alike(p.errors, [])
})

test('a time limit also deletes markers', opts, async (t) => {
  const { community } = await setup(t)
  const DAY = 24 * 60 * 60 * 1000
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General', keep: { n: 1, unit: 'week' } })
  await synced(owner, ana)
  const old = await ana.send({ room, text: 'old' })
  await synced(owner, ana)
  await owner.remove({ id: old })
  await synced(owner, ana)
  t.is((await list(owner, room)).length, 1)
  t.is(await owner.countOlder({ room, keep: { n: 1, unit: 'day' } }), 0)
  owner.now = ana.now = () => Date.now() + 8 * DAY
  t.alike(await list(owner, room), [], 'hidden on time')
  await ana.send({ room, text: 'new' })
  // The time counts up to the newest message that the owner has, and is looked at once an hour.
  await synced(owner, ana)
  owner._nextExpire = 0
  owner._changed()
  await until(async () => {
    const stored = await owner._list('msg/')
    return stored.length === 1 && !stored[0].removed
  }, 'gone from the data')
  t.alike([...owner.errors, ...ana.errors], [])
})

test('a removed person is banned until an admin or the owner lifts it', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana, bad] = peers
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(...peers)
  await bad.send({ room, text: 'hello' })
  await synced(...peers)
  const { secret } = bad.account.data
  await mod.removeMember({ key: bad.me })
  const rest = [owner, admin, mod, ana]
  await synced(...rest)
  for (const p of [owner, admin]) {
    const { bans } = await p.state()
    t.alike(bans.map((m) => [m.key, m.name, m.by, m.role]), [[bad.me, 'bad', 'mod', 'mod']])
  }
  for (const p of [mod, ana]) t.is((await p.state()).bans, null, 'only admins see the list')

  // The same person, on a wiped device and with a new invite.
  const join = async (folder, name = 'bad') => {
    const p = await peer(folder)
    await p.account.recover(Buffer.from(secret, 'hex'))
    await p.join({ invite: await owner.createInvite({ label: 'Test' }), name })
    return p
  }
  const again = await join('again')
  await until(async () => (await again.state()).status === 'refused', 'turned away')
  await again.stop()

  // A member with a modified app who lets them in anyway changes nothing, and mods cannot unban.
  await forge(mod, { t: 'unban', key: bad.me })
  await forge(ana, { t: 'unban', key: bad.me })
  const get = ana._get
  ana._get = async (key) => (key === 'member/' + bad.me ? null : get.call(ana, key))
  for (const p of [owner, admin, mod]) p.pairingMember.onadd = () => {}
  const sneaky = await join('sneaky')
  await until(async () => (await owner._get('device/' + sneaky.base?.device)) === null && sneaky.refused, 'still refused')
  await sneaky.stop()
  ana._get = get
  await synced(...rest)
  t.is((await owner.state()).bans.length, 1)
  t.is((await owner.state()).members.length, 4)

  await admin.unban({ key: bad.me })
  await synced(...rest)
  t.alike((await owner.state()).bans, [])
  t.is((await owner.state()).members.length, 4, 'unbanning lets nobody in by itself')
  for (const p of [owner, admin, mod]) p.pairingMember.onadd = (c) => p._admit(c)
  const back = await join('back', 'Good now')
  await ready(back, 'joins again')
  await synced(...rest, back)
  t.is(back.me, bad.me, 'as the same person')
  t.is((await back.state()).me.role, 'user')
  t.ok((await list(back, room))[0].own)
  await back.send({ room, text: 'sorry' })
  await synced(...rest, back)
  t.alike(await texts(ana, room), ['hello', 'sorry'])

  // Someone who leaves is not banned.
  const own = ana.account.data.secret
  await ana.leave()
  await synced(owner, admin, mod, back)
  t.alike((await owner.state()).bans, [])
  const returned = await peer('returned')
  await returned.account.recover(Buffer.from(own, 'hex'))
  await returned.join({ invite: await owner.createInvite({ label: 'Test' }), name: 'ana' })
  await ready(returned, 'joins again after leaving')
  t.is(returned.me, ana.me)
  for (const p of [owner, admin, mod, back]) t.alike(p.errors, [])
})

test('everything by someone who is gone can be deleted later, by mods too', opts, async (t) => {
  const { community } = await setup(t)
  const peers = await team(community)
  const [owner, admin, mod, ana, bad] = peers
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'post' })
  await synced(...peers)
  await bad.send({ room, text: 'spam 1' })
  await bad.send({ room: channel, parent: post, text: 'spam 2' })
  await synced(...peers)
  await ana.send({ room, text: 'mine' })
  await synced(...peers)

  // Not while they are a member.
  t.absent((await list(mod, room))[0].canDeleteAll)
  await forge(mod, { t: 'delete-all', key: bad.me, ts: Date.now() })
  await forge(mod, { t: 'delete-all', key: owner.me, ts: Date.now() })
  // An ignored operation leaves nothing to wait for, so another one shows that it has arrived.
  await mod.setProfile({ name: 'Mod', ts: Date.now() })
  await synced(...peers)
  t.is(await mod.countPosts({ key: bad.me }), 2)

  await owner.removeMember({ key: bad.me })
  const rest = [owner, admin, mod, ana]
  await synced(...rest)
  await forge(ana, { t: 'delete-all', key: bad.me, ts: Date.now() })
  await ana.setProfile({ name: 'Ana', ts: Date.now() })
  await synced(...rest)
  t.absent((await list(ana, room))[0].canDeleteAll)
  t.is(await ana.countPosts({ key: bad.me }), 2, 'members cannot')
  t.alike((await list(mod, room)).map((m) => m.canDeleteAll), [true, false])
  await mod.deleteAll({ key: bad.me })
  await synced(...rest)
  t.alike(await removals(owner, room), [['', 'Mod mod'], ['mine', null]])
  t.alike(await removals(owner, channel, post), [['', 'Mod mod']])
  t.is(await owner.countPosts({ key: bad.me }), 0)
  t.is((await owner.state()).bans.length, 1, 'they stay banned')

  // Someone who left by themselves.
  await t.exception(admin.deleteAll({ key: ana.me }), /cannot delete/)
  await ana.leave()
  await until(async () => (await list(admin, room))[1].canDeleteAll, 'the admin sees that Ana left')
  await admin.deleteAll({ key: ana.me })
  await synced(owner, admin, mod)
  t.alike(await texts(mod, room), [])
  for (const p of [owner, admin, mod]) t.alike(p.errors, [])
})
