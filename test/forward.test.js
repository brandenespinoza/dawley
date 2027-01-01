const fs = require('fs')
const path = require('path')
const test = require('brittle')
const box = require('../lib/crypto')
const { setup, until, texts, forge, synced, met, oldChannel, comment: commentOn } = require('./helpers')
const { LEVEL, keys } = require('../lib/rules')

const opts = { timeout: 180000 }
const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const DAY = 24 * 60 * 60 * 1000

const newRules = (p) => until(async () => (await p._meta()).level === LEVEL, 'the new rules apply')
const shown = async (p, room) => (await p.messages({ room })).messages
const has = async (p, id) => (await p.message(id)) !== null

async function rooms(owner, ...names) {
  const out = []
  for (const name of names) out.push(name === 'News' ? await oldChannel(owner) : await owner.createRoom({ kind: 'room', name }))
  return out
}

function file(root, name = 'photo.png', size = 150000) {
  const at = path.join(root, name)
  fs.writeFileSync(at, Buffer.alloc(size, name))
  return { path: at, name, type: 'image/png' }
}

test('a forward shows who wrote it, and follows its original', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben, mod] = await community('ana', 'ben', 'mod')
  await newRules(owner)
  await owner.setRole({ key: mod.me, role: 'mod' })
  const [general, repairs, trips, news] = await rooms(owner, 'General', 'Repairs', 'Trips', 'News')
  await synced(owner, ana, ben, mod)
  const everyone = [owner, ana, ben, mod]

  const id = await ana.send({ room: general, text: 'the pump is broken' })
  await synced(...everyone)
  const first = await ben.forward({ id, room: repairs })
  await synced(...everyone)
  const second = await mod.forward({ id: first, room: trips })
  await synced(...everyone)
  for (const p of everyone) {
    for (const [room, from] of [[repairs, ben], [trips, mod]]) {
      const [m] = await shown(p, room)
      t.is(m.text, 'the pump is broken')
      t.is(m.from, from.me)
      t.is(m.forward.name, 'ana', 'a forward of a forward names the writer too')
      t.is(m.forward.original.id, id)
    }
  }
  const room = (await owner.state()).rooms.find((r) => r.id === repairs)
  t.is(room.last.forwarded, 'ana')

  // Only where the person can post, and nobody can change the words.
  await t.exception(ben.forward({ id, room: news }), /cannot post here/)
  await t.exception(ben.edit({ id: first, text: 'the pump is fine' }), /cannot be edited/)
  await ben._appendSealed({ t: 'edit', id: first }, { text: 'forged', files: [] })
  await synced(...everyone)
  t.alike(await texts(owner, repairs), ['the pump is broken'])

  await ana.edit({ id, text: 'the pump is broken again' })
  await synced(...everyone)
  t.alike(await texts(ben, repairs), ['the pump is broken again'])
  t.alike(await texts(ben, trips), ['the pump is broken again'])

  // The writer takes it back, which leaves no trace for anyone.
  await ana.remove({ id })
  await synced(...everyone)
  for (const p of everyone) for (const r of [general, repairs, trips]) t.alike(await shown(p, r), [])
  for (const p of everyone) t.alike(p.errors, [])
})

test('something can be added to a forward', opts, async (t) => {
  const { community, root } = await setup(t)
  const [owner, ana, ben, mod] = await community('ana', 'ben', 'mod')
  await newRules(owner)
  await owner.setRole({ key: mod.me, role: 'mod' })
  const [general, repairs] = await rooms(owner, 'General', 'Repairs')
  const everyone = [owner, ana, ben, mod]
  await synced(...everyone)
  const pass = async (id, text, more) => {
    const post = await ben.forward({ id, room: repairs, text, ...more })
    await synced(...everyone)
    return post
  }

  const id = await ana.send({ room: general, text: 'the pump is broken', files: [file(root)] })
  await synced(...everyone)
  const post = await pass(id, ' see this ', { files: [file(root, 'plan.png')] })
  for (const p of everyone) {
    const { messages, firstNew } = await p.messages({ room: repairs, toNew: true })
    t.is(messages.length, 1, 'it is one message')
    const [m] = messages
    t.alike([m.id, m.text, m.files.map((f) => f.name), m.reply, m.replyGone], [post, 'see this', ['plan.png'], null, false])
    t.alike([m.carried.text, m.carried.forward.name, m.carried.files.map((f) => f.name)], ['the pump is broken', 'ana', ['photo.png']])
    t.is(firstNew, p === ben ? null : post)
    const room = (await p.state()).rooms.find((r) => r.id === repairs)
    t.alike([room.unread, room.last.text], [p === ben ? 0 : 1, 'see this'])
  }
  t.is((await owner.readImage({ id: (await owner.message(post)).carried.id, index: 0 })).type, 'image/png')
  await ben.edit({ id: post, text: 'look' })
  await ana.send({ room: repairs, text: 'thanks', reply: post })
  await synced(...everyone)
  t.is((await shown(mod, repairs))[1].reply.text, 'look')

  // An answer to one's own forward is only that.
  const alone = await pass(id)
  const answer = await ben.send({ room: repairs, text: 'and?', reply: alone })
  await synced(...everyone)
  t.is((await shown(mod, repairs)).length, 4)
  t.is((await mod.messages({ room: repairs })).messages.at(-1).reply.id, alone)
  await ben.remove({ id: answer })
  await ben.remove({ id: alone })

  // Removing it takes both parts, and reporting it hides both.
  const second = await pass(id, 'again')
  await mod.remove({ id: second })
  await synced(...everyone)
  t.alike(await texts(ana, repairs), ['look', 'thanks'])
  t.ok(await has(ana, id))
  const third = await pass(id, 'once more')
  await ana.report({ id: third })
  await synced(...everyone)
  t.alike(await texts(ana, repairs), ['look', 'thanks'])
  t.is((await mod.state()).reports[0].post.carried.text, 'the pump is broken')
  await mod.remove({ id: third, original: true })
  await synced(...everyone)

  // What was added stays without the original.
  t.absent(await has(ana, id))
  const [left] = await shown(ana, repairs)
  t.alike([left.id, left.text, left.carried, left.replyGone], [post, 'look', null, true])
  await t.exception(ben.forward({ id, room: repairs, text: 'late' }), /no longer there/)
  t.alike(await texts(ana, repairs), ['look', 'thanks'])
  for (const p of everyone) t.alike(p.errors, [])
})

test('removing a forward keeps the original, unless asked otherwise', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben, mod] = await community('ana', 'ben', 'mod')
  await newRules(owner)
  await owner.setRole({ key: mod.me, role: 'mod' })
  const [general, repairs, trips] = await rooms(owner, 'General', 'Repairs', 'Trips')
  const everyone = [owner, ana, ben, mod]
  await synced(...everyone)

  const id = await ana.send({ room: general, text: 'one' })
  await synced(...everyone)
  const first = await ben.forward({ id, room: repairs })
  const second = await ben.forward({ id, room: trips })
  await synced(...everyone)
  t.ok((await mod.message(first)).forward.canDelete)
  t.absent((await ben.message(first)).forward.canDelete)
  await mod.remove({ id: first })
  await synced(...everyone)
  t.absent(await has(ben, first))
  t.ok(await has(ben, id))
  t.ok(await has(ben, second))
  t.is((await shown(owner, repairs))[0].removed.name, 'mod')

  // Ben may remove what he passed on, but not the original with it.
  await ben.remove({ id: second, original: true })
  await synced(...everyone)
  t.absent(await has(ana, second))
  t.ok(await has(ana, id))

  const third = await ben.forward({ id, room: repairs })
  const fourth = await ben.forward({ id, room: trips })
  await synced(...everyone)
  await mod.remove({ id: third, original: true })
  await synced(...everyone)
  for (const gone of [id, third, fourth]) t.absent(await has(ana, gone))

  // The writer can remove a forward of their words alone.
  const again = await ana.send({ room: general, text: 'two' })
  await synced(...everyone)
  const copy = await ben.forward({ id: again, room: repairs })
  await synced(...everyone)
  t.ok((await ana.message(copy)).canDelete)
  t.absent((await ana.message(copy)).own)
  await ana.remove({ id: copy })
  await synced(...everyone)
  t.absent(await has(ben, copy))
  t.ok(await has(ben, again))

  // A mod can't remove the words of an admin that way.
  const high = await owner.send({ room: general, text: 'three' })
  await synced(...everyone)
  const low = await ben.forward({ id: high, room: repairs })
  await synced(...everyone)
  t.absent((await mod.message(low)).forward.canDelete)
  await mod.remove({ id: low, original: true })
  await synced(...everyone)
  t.absent(await has(ana, low))
  t.ok(await has(ana, high))
})

test('forwards go with a comment, with a purge and with a ban', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben, cat] = await community('ana', 'ben', 'cat')
  await newRules(owner)
  const [general, repairs, news] = await rooms(owner, 'General', 'Repairs', 'News')
  const post = await owner.send({ room: news, text: 'post' })
  const everyone = [owner, ana, ben, cat]
  await synced(...everyone)
  const comment = await commentOn(ana, { room: news, parent: post, text: 'comment' })
  const said = await cat.send({ room: general, text: 'by cat' })
  const kept = await ana.send({ room: general, text: 'by ana' })
  await synced(...everyone)
  await forge(ben, { t: 'forward', id: box.randomId(), of: comment, room: repairs, ts: Date.now() })
  await ben.forward({ id: said, room: repairs })
  await ben.forward({ id: kept, room: repairs })
  await synced(...everyone)
  t.alike((await texts(ana, repairs)).sort(), ['by ana', 'by cat', 'comment'])
  t.is((await shown(ana, repairs)).find((m) => m.text === 'comment').forward.original, null)

  await owner.remove({ id: post })
  await synced(...everyone)
  t.alike((await texts(owner, repairs)).sort(), ['by ana', 'by cat'])

  await cat.leave({ purge: true })
  await until(async () => (await texts(ana, repairs)).join() === 'by ana', 'the purge takes the forward')
  t.is((await shown(owner, repairs)).filter((m) => m.removed).length, 0, 'without a trace')

  await owner.removeMember({ key: ana.me, posts: true })
  await until(async () => (await texts(ben, repairs)).length === 0, 'the ban too')
  t.is((await shown(owner, repairs)).filter((m) => m.removed).length, 1)
})

test('deleting a room or channel deletes what was forwarded from it', opts, async (t) => {
  const { community, root } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await newRules(owner)
  const [general, repairs, news] = await rooms(owner, 'General', 'Repairs', 'News')
  const everyone = [owner, ana, ben]
  await synced(...everyone)
  const id = await ana.send({ room: general, text: 'one', files: [file(root)] })
  const kept = await ana.send({ room: repairs, text: 'kept' })
  const post = await owner.send({ room: news, text: 'post' })
  await synced(...everyone)
  const comment = await commentOn(ana, { room: news, parent: post, text: 'comment' })
  await synced(...everyone)
  const copy = await ben.forward({ id, room: repairs })
  await forge(ben, { t: 'forward', id: box.randomId(), of: comment, room: repairs, ts: Date.now() })
  await ben.forward({ id: kept, room: general })
  await synced(...everyone)
  t.alike((await texts(owner, repairs)).sort(), ['comment', 'kept', 'one'])
  const { files, device } = await owner._stored(copy)
  const { from, ts } = await owner._stored(id)

  await owner.deleteRoom({ id: general })
  await synced(...everyone)
  for (const p of everyone) {
    t.alike((await shown(p, repairs)).map((m) => m.text).sort(), ['comment', 'kept'], 'without a marker')
    t.is(await p.originalOf({ id, from, ts }), null, 'so copies in private messages go too')
    const core = await p._filesOf(device)
    await until(async () => !(await core.has(files[0].start)), 'the file is erased')
  }
  await owner.deleteRoom({ id: news })
  await synced(...everyone)
  for (const p of everyone) t.alike((await shown(p, repairs)).map((m) => m.text), ['kept'])
  for (const p of everyone) t.alike(p.errors || [], [])
})

test('a forward outlives the time limit of its original, with its files', opts, async (t) => {
  const { community, root } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await newRules(owner)
  const general = await owner.createRoom({ kind: 'room', name: 'General', keep: { n: 1, unit: 'day' } })
  const [archive] = await rooms(owner, 'Archive')
  const everyone = [owner, ana, ben]
  await synced(...everyone)
  const id = await ana.send({ room: general, text: 'look', files: [file(root)] })
  await synced(...everyone)
  const bytes = fs.readFileSync(path.join(root, 'photo.png')).toString('base64')
  t.is((await ben.readImage({ id, index: 0 })).data, bytes)
  const length = ben.files.length
  const copy = await ben.forward({ id, room: archive })
  t.is(ben.files.length, length, 'the file is not stored twice')
  await synced(...everyone)
  t.is((await owner._allFiles()).length, 1, 'nor counted twice')

  for (const p of everyone) p.now = () => Date.now() + 2 * DAY
  await ana.send({ room: general, text: 'later' })
  await synced(...everyone)
  for (const p of everyone) p._nextExpire = 0
  for (const p of everyone) p._changed()
  await until(async () => (await owner._stored(id)) === null, 'an admin deletes it')
  await synced(...everyone)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  for (const p of everyone) {
    const m = await p.message(copy)
    t.is(m.forward.original, null)
    t.is(m.forward.name, 'ana')
    t.is((await p.readImage({ id: copy, index: 0 })).data, bytes)
  }

  // The writer can still take it back, and then the files go.
  const { files, device } = await owner._stored(copy)
  await ana.remove({ id: copy })
  await synced(...everyone)
  for (const p of everyone) {
    const core = await p._filesOf(device)
    await until(async () => !(await core.has(files[0].start)), 'the file is erased')
  }
})

test('forwards of what somebody reported, or of whom they blocked, are hidden', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben, cat] = await community('ana', 'ben', 'cat')
  await newRules(owner)
  const [general, repairs] = await rooms(owner, 'General', 'Repairs')
  const everyone = [owner, ana, ben, cat]
  await synced(...everyone)
  const one = await ana.send({ room: general, text: 'one' })
  const two = await ben.send({ room: general, text: 'two' })
  await synced(...everyone)
  await owner.forward({ id: one, room: repairs })
  await owner.forward({ id: two, room: repairs })
  await synced(...everyone)
  cat.hide(new Set([ana.me]))
  t.alike(await texts(cat, repairs), ['two'])
  await cat.report({ id: two })
  t.alike(await texts(cat, repairs), [])
  cat.hide(new Set())
  t.alike(await texts(cat, repairs), ['one'])
})

test('a modified app can forward only what the rules allow', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await newRules(owner)
  const [general, news] = await rooms(owner, 'General', 'News')
  await synced(owner, ana, ben)
  const poll = await ana.createPoll({ room: general, question: 'Tea?', options: [{ text: 'Yes' }, { text: 'No' }] })
  const id = await ana.send({ room: general, text: 'one' })
  await synced(owner, ana, ben)
  const ok = { t: 'forward', of: id, room: general, ts: Date.now() }
  let n = 0
  const next = () => String(++n).padStart(32, 'a')
  for (const bad of [
    { of: poll }, { of: next() }, { of: null }, { room: news }, { room: next() }, { room: undefined }, { ts: 'now' }, { id }, { id: 'x' }
  ]) await forge(ben, { ...ok, id: next(), ...bad })
  await forge(ben, { ...ok, id: next(), box: 'forged', epoch: 'x', forward: { id, from: owner.me }, files: [{ start: 0, count: 9 }] })
  await synced(owner, ana, ben)
  const all = await shown(owner, general)
  t.is(all.length, 3)
  t.is(all[2].text, 'one')
  t.is(all[2].forward.name, 'ana')
  t.alike(await shown(owner, news), [])
})

test('before the community has the new rules, forwards have no effect', opts, async (t) => {
  const { peer, member } = await setup(t)
  const old = { level: 4 } // one before the rules for forwards
  const owner = await peer('owner', old)
  await owner.create({ community: 'Test', name: 'Owner' })
  const ana = await member(owner, 'ana')
  const [general, repairs] = await rooms(owner, 'General', 'Repairs')
  await synced(owner, ana)
  const id = await ana.send({ room: general, text: 'one' })
  t.absent((await ana.message(id)).canForwardHere)
  await t.exception(ana.forward({ id, room: repairs }), /owner of the community/)
  await forge(ana, { t: 'forward', id: 'b'.repeat(32), of: id, room: repairs, ts: Date.now() })
  await synced(owner, ana)
  t.alike(await shown(ana, repairs), [])
})

// ---- In private messages ----

const at = (p, n = 0) => p.get(p.entries[n].id)
const talk = (p, other) => p.chat({ key: other.account.member }).messages
const said = (p, other) => talk(p, other).map((m) => m.text)

async function join(host, guest, name) {
  await guest.join({ invite: await host.createInvite({ label: name }), name })
  const { id } = guest.entries.at(-1)
  await until(async () => {
    const c = (await guest.state()).communities.find((c) => c.id === id)
    return c.status === 'ready' && !c.locked
  }, name + ' joins')
  return id
}

// Ana owns one community with Ben and Dora, and Ben one with Cat, whom he talks to in private.
async function people(t) {
  const { client, root } = await setup(t)
  const all = {}
  for (const name of ['ana', 'ben', 'cat', 'dora']) all[name] = await client(name, FAST)
  const { ana, ben, cat, dora } = all
  await ana.create({ community: 'Village', name: 'Ana' })
  await join(at(ana), ben, 'Ben')
  await join(at(ana), dora, 'Dora')
  const other = await ben.create({ community: 'Other' })
  await join(ben.get(other), cat, 'Cat')
  await join(ben.get(other), dora, 'Dora')
  await newRules(at(ana))
  await synced(at(ana), at(ben), at(dora))
  for (const p of [cat, dora]) {
    await met(p, ben)
    await until(() => ben.chatSend({ key: p.account.member, text: 'hi' }).then(() => true), 'Ben can write')
    await until(() => p.chat({ key: ben.account.member }).status === 'request', 'it arrives')
    await p.chatAccept({ key: ben.account.member })
    await until(() => ben.chat({ key: p.account.member }).status === 'open', 'the conversation is open')
  }
  return { ...all, root }
}

test('a forward in a private message, for people in the community and outside', opts, async (t) => {
  const { ana, ben, cat, dora, root } = await people(t)
  const room = await at(ana).createRoom({ kind: 'room', name: 'General' })
  await synced(at(ana), at(ben), at(dora))
  const id = await at(ana).send({ room, text: 'look', files: [file(root)] })
  await synced(at(ana), at(ben), at(dora))
  const community = ben.entries[0].id
  await t.exception(ben.forward({ community, id, chat: ana.account.member }), /private conversation/)
  for (const p of [cat, dora]) {
    await ben.forward({ community, id, chat: p.account.member })
    await until(() => said(p, ben).includes('look'), 'it arrives')
  }
  const [forCat, forDora] = [cat, dora].map((p) => talk(p, ben).at(-1))
  t.is(forCat.forward.name, 'Ana')
  t.is(forCat.forward.original, null, 'no way to a community that she is not in')
  t.is(forDora.forward.name, 'Ana')
  t.is(forDora.forward.original.id, id)
  t.ok(dora.get(forDora.forward.original.community))
  t.is((await cat.state()).chats[0].last.forwarded, 'Ana')
  const image = () => cat.chatReadImage({ key: ben.account.member, id: forCat.id, index: 0 })
  await until(async () => (await image()).data === fs.readFileSync(path.join(root, 'photo.png')).toString('base64'), 'the file too')
  await t.exception(ben.chatEdit({ key: cat.account.member, id: forCat.id, text: 'forged' }), /cannot be edited/)

  await at(ana).edit({ id, text: 'look here' })
  await until(() => said(cat, ben).includes('look here'), 'an edit follows')
  await at(ana).remove({ id })
  for (const p of [cat, dora]) await until(() => said(p, ben).join() === 'hi', 'it goes with the original')
  await until(() => cat.chats.parcels.chunks.size === 0, 'and so does the file')

  // Dora blocks Cat, so Cat's words do not reach her through Ben either.
  const others = [at(ben, 1), at(cat), at(dora, 1)]
  const place = await at(ben, 1).createRoom({ kind: 'room', name: 'General' })
  await synced(...others)
  const more = await at(cat).send({ room: place, text: 'more' })
  await synced(...others)
  await ben.forward({ community: ben.entries[1].id, id: more, chat: dora.account.member })
  await until(() => said(dora, ben).includes('more'))
  await dora.chatBlock({ key: cat.account.member, on: true })
  t.alike(said(dora, ben), ['hi'])
  for (const p of [ana, ben, cat, dora]) t.alike(p.errors, [])
})

test('something can be added to a forward in a private message', opts, async (t) => {
  const { ana, ben, cat, dora, root } = await people(t)
  const room = await at(ana).createRoom({ kind: 'room', name: 'General' })
  await synced(at(ana), at(ben), at(dora))
  const id = await at(ana).send({ room, text: 'the pump', files: [file(root)] })
  await synced(at(ana), at(ben), at(dora))
  const key = cat.account.member
  const community = ben.entries[0].id
  const post = await ben.forward({ community, id, chat: key, text: 'see this', files: [file(root, 'plan.png')] })
  await until(() => said(cat, ben).includes('see this'), 'it arrives')
  const last = () => talk(cat, ben).at(-1)
  t.alike([said(cat, ben), last().id, last().reply, last().replyGone], [['hi', 'see this'], post, null, false])
  t.alike([last().carried.text, last().carried.forward.name, last().carried.files[0].name, last().files[0].name], ['the pump', 'Ana', 'photo.png', 'plan.png'])
  for (const m of [last(), last().carried]) {
    const read = () => cat.chatReadImage({ key: ben.account.member, id: m.id, index: 0 })
    await until(async () => (await read()).type === 'image/png', 'the files too')
  }
  t.is((await cat.state()).chats[0].unread, 2)
  // Deleting takes both parts.
  const second = await ben.forward({ community, id, chat: key, text: 'again' })
  await until(() => said(cat, ben).includes('again'))
  await ben.chatRemove({ key, id: second })
  await until(() => said(cat, ben).join() === 'hi,see this', 'nothing of it is left')
  // Without the original, what was added stays.
  await at(ana).remove({ id })
  await until(() => last().replyGone, 'the original is gone')
  t.alike([last().text, last().carried], ['see this', null])
  for (const p of [ana, ben, cat, dora]) t.alike(p.errors, [])
})

test('forwards in private messages end when nobody could remove them any more', opts, async (t) => {
  const { ana, ben, cat, dora } = await people(t)
  const room = await at(ana).createRoom({ kind: 'room', name: 'General' })
  await synced(at(ana), at(ben), at(dora))
  const id = await at(ana).send({ room, text: 'one' })
  await synced(at(ana), at(ben), at(dora))
  await ben.forward({ community: ben.entries[0].id, id, chat: cat.account.member })
  await until(() => said(cat, ben).includes('one'))
  await met(cat, dora)
  await until(() => dora.chatSend({ key: cat.account.member, text: 'hi' }).then(() => true), 'Dora can write')
  await until(() => cat.chat({ key: dora.account.member }).status === 'request')
  await cat.chatAccept({ key: dora.account.member })
  await until(() => dora.chat({ key: cat.account.member }).status === 'open')
  await dora.forward({ community: dora.entries[0].id, id, chat: cat.account.member })
  await until(() => said(cat, dora).includes('one'))

  await ben.leave({ id: ben.entries[0].id })
  await until(() => said(cat, ben).join() === 'hi', 'Ben left')
  t.alike(said(cat, dora), ['hi', 'one'])
  await ana.deleteCommunity({ id: ana.entries[0].id })
  await until(() => said(cat, dora).join() === 'hi', 'the community is deleted')
  for (const p of [ana, ben, cat, dora]) t.alike(p.errors, [])
})

test('a purge reaches private messages even when the original had expired', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await newRules(owner)
  const [general] = await rooms(owner, 'General')
  await synced(owner, ana)
  const id = await ana.send({ room: general, text: 'one' })
  await synced(owner, ana)
  const { from, ts } = await owner._stored(id)
  t.alike(await owner.originalOf({ id, from, ts }), { text: 'one' })
  t.alike(await owner.originalOf({ id: 'c'.repeat(32), from, ts }), {}, 'one that is only missing is not gone')
  await ana.leave({ purge: true })
  await until(async () => (await owner._get(keys.taken(ana.me))) !== null)
  t.is(await owner.originalOf({ id: 'c'.repeat(32), from, ts }), null)
  t.alike(await owner.originalOf({ id: 'c'.repeat(32), from, ts: Date.now() + DAY }), {}, 'what comes after a return is not')
})

test('a forward tells nobody that they were tagged, and a new name is no edit of a copy', opts, async (t) => {
  const { ana, ben, cat, dora } = await people(t)
  const room = await at(ana).createRoom({ kind: 'room', name: 'General' })
  const other = await at(ana).createRoom({ kind: 'room', name: 'Repairs' })
  await synced(at(ana), at(ben), at(dora))
  const id = await at(ana).send({ room, text: 'ask @Dora', mentions: [{ key: at(dora).me, name: 'Dora' }] })
  await synced(at(ana), at(ben), at(dora))
  const copy = await at(ben).forward({ id, room: other })
  await synced(at(ana), at(ben), at(dora))
  t.alike((await at(dora).message(copy)).mentions.map((m) => m.key), [at(dora).me], 'the tag still leads to her')
  t.alike((await at(dora).state()).mentions.map((m) => m.id), [id], 'only the original tells her')

  await ben.forward({ community: ben.entries[0].id, id, chat: cat.account.member })
  await until(() => said(cat, ben).includes('ask @Dora'))
  await dora.setProfile({ name: 'Theodora' })
  await until(async () => (await at(ben).message(id)).text === 'ask @Theodora', 'Ben hears the new name')
  await at(ana).edit({ id, text: 'ask her' })
  await until(() => said(cat, ben).includes('ask her'), 'a real edit follows')
  const edits = [...ben.chats._chat(cat.account.member).events.values()].filter((e) => e.t === 'edit')
  t.is(edits.length, 1)
  for (const p of [ana, ben, cat, dora]) t.alike(p.errors, [])
})
