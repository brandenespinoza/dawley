const test = require('brittle')
const fs = require('fs')
const path = require('path')
const letters = require('../lib/letters')
const { setup, until } = require('./helpers')

const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }

async function world(t) {
  const { client, root } = await setup(t)
  const people = {}
  const start = async (name, opts) => (people[name] = await client(name, { ...FAST, ...opts }))
  const ready = (p, id) => until(async () => (await p.state()).communities.find((c) => c.id === id)?.status === 'ready', 'joins')
  const create = async (p, community, name) => {
    const id = await p.create({ community, name })
    await ready(p, id)
    return id
  }
  const join = async (host, id, p, name) => {
    const invite = await host.get(id).createInvite({ label: 'Test' })
    const own = await p.join({ invite, name })
    await ready(p, own)
    return own
  }
  return { root, start, create, join }
}

const chatOf = async (p, key) => (await p.state()).chats.find((c) => c.key === key)
const texts = (p, key) => p.chat({ key }).messages.map((m) => m.text)
const has = (p, key, text) => until(() => texts(p, key).includes(text), 'gets ' + text)
const sees = (p, count) => until(() => p.chats.world.communities.some((c) => c.members.size >= count), 'sees everyone')

// With `host`, neither of the two has a role, so that they can block each other.
async function friends(t, { host = false } = {}) {
  const w = await world(t)
  const a = await w.start('ann')
  const b = await w.start('bob')
  const owner = host ? await w.start('cat') : a
  const first = await w.create(owner, 'Home', host ? 'Cat' : 'Ann')
  const home = host ? await w.join(owner, first, a, 'Ann') : first
  const own = await w.join(owner, first, b, 'Bob')
  const [ann, bob] = [a.account.member, b.account.member]
  await sees(a, host ? 3 : 2)
  await sees(b, host ? 3 : 2)
  return { ...w, a, b, ann, bob, home, own, owner, first }
}

async function open({ a, b, ann, bob }) {
  await a.chatSend({ key: bob, text: 'hello' })
  await until(async () => (await chatOf(b, ann))?.status === 'request', 'the request arrives')
  await b.chatAccept({ key: ann })
  await until(async () => (await chatOf(a, bob)).status === 'open', 'the answer arrives')
}

test('a request is accepted, and messages go both ways', async (t) => {
  const f = await friends(t)
  const { a, b, ann, bob } = f
  await a.chatSend({ key: bob, text: 'hello' })
  t.is(a.chat({ key: bob }).status, 'asked')
  await t.exception(a.chatSend({ key: bob, text: 'again' }), /not accepted/)
  await until(async () => (await chatOf(b, ann))?.status === 'request', 'the request arrives')
  t.is((await chatOf(b, ann)).name, 'Ann')
  await t.exception(b.chatSend({ key: ann, text: 'hi' }), /Accept/)
  await b.chatAccept({ key: ann })
  await until(async () => (await chatOf(a, bob)).status === 'open', 'accepted')
  await until(() => a.chat({ key: bob }).messages[0].sent === 'delivered', 'delivered')

  const id = await b.chatSend({ key: ann, text: 'hi', reply: a.chat({ key: bob }).messages[0].id })
  await has(a, bob, 'hi')
  t.is(a.chat({ key: bob }).messages[1].reply.text, 'hello')
  t.is((await chatOf(a, bob)).unread, 1)
  await a.chatRead({ key: bob })
  t.is((await chatOf(a, bob)).unread, 0)

  await a.chatReact({ key: bob, id, emoji: '👍', on: true })
  await until(() => b.chat({ key: ann }).messages[1].reactions[0]?.emoji === '👍', 'the reaction')
  await b.chatEdit({ key: ann, id, text: 'hi there' })
  await has(a, bob, 'hi there')
  t.ok(a.chat({ key: bob }).messages[1].edited)
  await t.exception(a.chatEdit({ key: bob, id, text: 'x' }), /not yours/)
  await b.chatRemove({ key: ann, id })
  await until(() => texts(a, bob).length === 1, 'it is gone')
  t.absent(fs.readFileSync(path.join(f.root, 'ann/private', bob + '.jsonl'), 'utf8').includes('hi there'))
  t.alike([...a.errors, ...b.errors].map((e) => e.stack), [])
})

test('messages survive a restart, and wait until both are online', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob, start } = f
  t.is(a.chat({ key: bob }).hasKeeper, false)
  await b.stop()
  await a.chatSend({ key: bob, text: 'later' })
  t.is(a.chat({ key: bob }).messages[1].sent, 'waiting')
  await a.stop()
  const a2 = await start('ann')
  t.alike(texts(a2, bob), ['hello', 'later'])
  const b2 = await start('bob')
  await has(b2, ann, 'later')
  await until(() => a2.chat({ key: bob }).messages[1].sent === 'delivered', 'delivered')
})

test('declining, blocking, and turning requests off', async (t) => {
  const f = await friends(t, { host: true })
  const { a, b, ann, bob } = f
  await b.setRequests({ on: false })
  await a.chatSend({ key: bob, text: 'hello' })
  await until(() => a.post.isConnected(b.account.install), 'connected')
  await new Promise((r) => setTimeout(r, 1000))
  t.absent(await chatOf(b, ann))
  t.is((await b.state()).requests, false)
  await b.setRequests({ on: true })
  await b.stop()
  const b2 = await f.start('bob')
  await until(async () => (await chatOf(b2, ann))?.status === 'request', 'the request arrives')
  await b2.chatDecline({ key: ann })
  t.absent(await chatOf(b2, ann))
  t.is(a.chat({ key: bob }).status, 'asked', 'ann is not told')

  await b2.chatSend({ key: ann, text: 'changed my mind' })
  await has(a, bob, 'changed my mind')
  t.is(a.chat({ key: bob }).status, 'open')
  await a.chatBlock({ key: bob, on: true })
  await until(() => b2.chat({ key: ann }).apart, 'bob’s app knows')
  t.absent(await chatOf(b2, ann))
  await t.exception(b2.chatSend({ key: ann, text: 'while blocked' }), /cannot message/)
  await t.exception(a.chatSend({ key: bob, text: 'x' }), /Unblock/)
  await a.chatBlock({ key: bob, on: false })
  await until(() => b2.chat({ key: ann }).canWrite, 'bob can write again')
  await b2.chatSend({ key: ann, text: 'after' })
  await has(a, bob, 'after')
  t.is(a.chat({ key: bob }).status, 'request', 'it starts anew')
  t.absent(texts(a, bob).includes('while blocked'))
})

test('people who block each other are gone for each other in communities', async (t) => {
  const { start, create, join } = await world(t)
  const host = await start('host')
  const home = await create(host, 'Home', 'Host')
  const room = await host.get(home).createRoom({ kind: 'room', name: 'General' })
  let ann = await start('ann')
  let bob = await start('bob')
  const [own, his] = [await join(host, home, ann, 'Ann'), await join(host, home, bob, 'Bob')]
  await sees(ann, 3)
  await sees(bob, 3)
  const posts = async (p, id) => (await p.get(id).messages({ room })).messages.map((m) => m.text).sort()
  const members = async (p, id) => (await p.get(id).state()).members.map((m) => m.name).sort()
  for (const [p, id] of [[ann, own], [bob, his]]) await until(async () => (await p.get(id).state()).rooms.length, 'the room arrives')
  await ann.get(own).send({ room, text: 'by ann' })
  await bob.get(his).send({ room, text: 'by bob' })
  for (const [p, id] of [[ann, own], [bob, his], [host, home]]) await until(async () => (await posts(p, id)).length === 2, 'the posts arrive')

  // They never wrote to each other, and bob takes no requests.
  await bob.setRequests({ on: false })
  await ann.chatBlock({ key: bob.account.member, on: true })
  t.alike(await posts(ann, own), ['by ann'])
  await until(async () => (await posts(bob, his)).join() === 'by bob', 'hidden for bob too')
  t.alike(await members(ann, own), ['Ann', 'Host'])
  t.alike(await members(bob, his), ['Bob', 'Host'])
  t.alike(await posts(host, home), ['by ann', 'by bob'], 'others see both')
  await bob.stop()
  bob = await start('bob')
  t.alike(await posts(bob, his), ['by bob'], 'also after a restart')
  await ann.chatBlock({ key: bob.account.member, on: false })
  await until(async () => (await posts(bob, his)).length === 2, 'back for bob')
  t.is((await posts(ann, own)).length, 2)
})

test('blocking holds on all devices of both people, and erases the conversation there', async (t) => {
  const f = await friends(t, { host: true })
  await open(f)
  const { a, b, ann, bob, home, start } = f
  const a2 = await start('ann2')
  await a2.link({ code: await a.get(home).createLinkCode() })
  await has(a2, bob, 'hello')
  await b.chatSend({ key: ann, text: '', files: files(f.root, [200000]) })
  await arrives(a, bob)
  await arrives(a2, bob)
  await a2.chatBlock({ key: bob, on: true })
  await until(async () => (await a.state()).blocked.some((p) => p.name === 'Bob'), 'blocked on both')
  t.absent(await chatOf(a, bob))
  for (const [p, name] of [[a, 'ann'], [a2, 'ann2']]) {
    t.alike(texts(p, bob), [], 'the conversation is erased')
    await until(() => stored(f, name).length === 0, 'and its files')
  }
  await until(async () => texts(b, ann).length === 0 && !(await chatOf(b, ann)), 'also from bob')
  await until(() => stored(f, 'bob').length === 0, 'and his files')
  await a2.chatBlock({ key: bob, on: false })
  await until(() => a.chat({ key: bob }).status === 'none', 'and unblocked')
  await until(() => !b.chat({ key: ann }).apart, 'bob can write again')
  await open(f)
})

test('nobody can block or be blocked where one of the two has a role', async (t) => {
  const f = await friends(t, { host: true })
  await open(f)
  const { a, b, ann, bob, own, owner, first } = f
  const can = (p, key) => p.person({ key }).canBlock && p.chat({ key }).canBlock
  t.ok(can(a, bob) && can(b, ann))
  t.absent(can(a, owner.account.member))
  await t.exception(a.chatBlock({ key: owner.account.member, on: true }), /can’t block each other/)
  await t.exception(owner.chatBlock({ key: ann, on: true }), /can’t block each other/)

  await owner.get(first).setRole({ key: bob, role: 'mod' })
  await until(() => !can(a, bob) && !can(b, ann), 'they learn of it')
  await t.exception(a.chatBlock({ key: bob, on: true }), /can’t block each other/)
  await t.exception(b.chatBlock({ key: ann, on: true }), /can’t block each other/)
  await a.chatSend({ key: bob, text: 'still here' })
  await has(b, ann, 'still here')

  await b.leave({ id: own })
  await until(() => can(a, bob), 'they share nothing any more')
  await a.chatBlock({ key: bob, on: true })
  t.alike((await a.state()).blocked.map((p) => p.key), [bob])
})

test('a block from before somebody got a role stays, and can be lifted', async (t) => {
  const { a, b, ann, bob, owner, first } = await friends(t, { host: true })
  await a.chatBlock({ key: bob, on: true })
  await owner.get(first).setRole({ key: bob, role: 'mod' })
  await until(() => !a.person({ key: bob }).canBlock, 'ann learns of it')
  t.ok(a.person({ key: bob }).blocked)
  await until(() => b.chat({ key: ann }).apart, 'bob’s app knows')
  await t.exception(b.chatSend({ key: ann, text: 'x' }), /cannot message/)
  await a.chatBlock({ key: bob, on: false })
  await until(() => b.chat({ key: ann }).canWrite, 'bob can write again')
})

test('blocking somebody is no way around their setting for requests', async (t) => {
  const f = await friends(t, { host: true })
  const { a, b, ann, bob } = f
  await b.setRequests({ on: false })
  await a.chatBlock({ key: bob, on: true })
  await until(() => b.chat({ key: ann }).apart, 'bob’s app knows')
  await a.chatBlock({ key: bob, on: false })
  await until(() => !b.chat({ key: ann }).apart, 'and that it is over')
  await a.chatSend({ key: bob, text: 'got you' })
  await new Promise((r) => setTimeout(r, 1000))
  t.absent(await chatOf(b, ann))
  t.is(texts(b, ann).length, 0)
  await a.chatBlock({ key: bob, on: true })
  await until(() => b.chat({ key: ann }).apart, 'it still arrives beside a message that does not')
})

test('deleting a conversation, only here or also what I wrote there', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob } = f
  await b.chatSend({ key: ann, text: 'from bob' })
  await has(a, bob, 'from bob')
  await b.chatClear({ key: ann })
  t.absent(await chatOf(b, ann))
  t.is(texts(a, bob).length, 2)
  await a.chatSend({ key: bob, text: 'still here?' })
  await has(b, ann, 'still here?')
  t.is(b.chat({ key: ann }).status, 'open')
  await a.chatClear({ key: bob, both: true })
  await until(() => texts(b, ann).length === 0, 'taken back')
  t.is(a.chat({ key: bob }).status, 'open')
})

test('a computer in a shared community holds messages', async (t) => {
  const f = await friends(t)
  const { a, b, ann, bob, home, start, join } = f
  const c = await start('cat')
  const cats = await join(a, home, c, 'Cat')
  await a.get(home).setRole({ key: c.account.member, role: 'admin' })
  const keeps = (p) => p.chats.world.communities[0].keepers.includes(c.account.install)
  await until(() => [a, b].every(keeps), 'cat holds messages')
  await b.stop()
  await a.chatSend({ key: bob, text: 'secret words' })
  await until(() => a.chat({ key: bob }).messages[0].sent === 'sent', 'the computer has it')
  const kept = path.join(f.root, 'cat/kept')
  await until(() => fs.readdirSync(kept).length > 0, 'kept')
  t.absent(fs.readdirSync(kept).some((n) => fs.readFileSync(path.join(kept, n), 'utf8').includes('secret')))
  await a.stop()
  const b2 = await start('bob')
  await until(async () => (await chatOf(b2, ann))?.status === 'request', 'the request arrives without ann')
  await until(() => c.keeper.waitingFor(b2.account.install).length === 0, 'erased')
  await b2.chatAccept({ key: ann })
  await b2.chatSend({ key: ann, text: 'answer' })
  await until(() => b2.chat({ key: ann }).messages[1].sent === 'sent', 'the answer is kept too')
  await b2.stop()
  const a2 = await start('ann')
  await has(a2, bob, 'answer')
  t.is(a2.chat({ key: bob }).messages[0].sent, 'delivered')
  await a2.get(home).setRole({ key: c.account.member, role: 'user' })
  await until(() => !c.keeper.on && !keeps(a2), 'only admins do that')
})

test('a computer in another community of the recipient holds messages', async (t) => {
  const f = await friends(t)
  const { a, b, ann, bob, start, create, join } = f
  const d = await start('dan')
  const other = await create(d, 'Other', 'Dan')
  await join(d, other, b, 'Bob')
  await until(() => b.chats.world.communities.some((c) => c.keepers.includes(d.account.install)), 'dan holds messages')
  await open(f)
  await until(() => a.chat({ key: bob }).hasKeeper, 'ann hears of it')
  await b.stop()
  await a.chatSend({ key: bob, text: 'through dan' })
  await until(() => a.chat({ key: bob }).messages[1].sent === 'sent', 'dan has it')
  await a.stop()
  const b2 = await start('bob')
  await has(b2, ann, 'through dan')
})

test('a strange device cannot leave letters, and floods stop', async (t) => {
  const f = await friends(t)
  const { a, b, ann, bob, start } = f
  await until(() => a.keeper.on, 'ann holds messages')
  const e = await start('eve')
  await e.account.start('Eve')
  const to = b.account.install
  const box = letters.sealLetter(e.account, to, { events: [], got: [] })
  t.is(await a.keeper.put({ to, box, proof: { member: e.account.member, chain: e.account.chain } }, e.account.install), 'refused')
  t.is(await a.keeper.put({ to: e.account.install, box }, b.account.install), 'unknown')
  const permit = letters.makePermit(b.account, e.account.member)
  const proof = { member: e.account.member, chain: e.account.chain, permits: [{ install: to, sig: permit }] }
  t.is(await a.keeper.put({ to, box, proof }, e.account.install), null)
  t.is(await a.keeper.put({ to, box: 'A'.repeat(200000), proof: null }, b.account.install), null)
  t.is(await a.keeper.put({ to: a.account.install, box: 'A'.repeat(200000) }, to), null)
  t.is(await a.keeper.put({ to: a.account.install, box: 'B'.repeat(200000) }, to), 'full')
  t.pass(ann !== bob)
})

test('all devices of a person have the same conversations', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, ann, bob, home, start } = f
  let { b } = f
  let a2 = await start('ann2')
  await a2.link({ code: await a.get(home).createLinkCode() })
  await has(a2, bob, 'hello')
  t.is(a2.chat({ key: bob }).status, 'open')
  await a2.chatSend({ key: bob, text: 'from the other one' })
  await has(b, ann, 'from the other one')
  await has(a, bob, 'from the other one')
  await b.chatSend({ key: ann, text: 'to both' })
  await has(a, bob, 'to both')
  await has(a2, bob, 'to both')

  // One device can get a file from the other one, without its sender.
  await a2.stop()
  await b.chatSend({ key: ann, text: '', files: files(f.root, [200000]) })
  await arrives(a, bob)
  await until(() => a.keeper.waitingFor(a2.account.install).length > 0, 'the message is held for it')
  await b.stop()
  a2 = await start('ann2')
  await arrives(a2, bob)
  b = await start('bob')

  const install = a2.account.install
  await a.signOut({ install })
  await until(() => b.chats._person(ann).gone.has(install), 'bob hears that it is gone')
  await a.chatSend({ key: bob, text: 'without it' })
  await has(b, ann, 'without it')
})

function files(root, sizes) {
  return sizes.map((size, i) => {
    const file = path.join(root, `file-${size}-${i}.bin`)
    fs.writeFileSync(file, Buffer.from(Array.from({ length: size }, (_, n) => (n * 7 + i) % 251)))
    return { path: file, name: `file ${i}.bin`, type: 'application/x-test', size }
  })
}
const last = (p, key) => p.chat({ key }).messages.at(-1)
const arrives = (p, key) => until(() => last(p, key)?.files.length && last(p, key).files.every((f) => f.share === 1), 'the files arrive')
const stored = (f, name) => {
  try {
    return fs.readdirSync(path.join(f.root, name, 'private/files'))
  } catch {
    return []
  }
}

test('files travel between the two people, and go when the message goes', async (t) => {
  const f = await friends(t)
  const { a, b, ann, bob, root } = f
  const sent = files(root, [0, 1, 65536, 65537, 3000000])
  await t.exception(a.chatSend({ key: bob, text: 'x', files: sent }), /accepted/)
  t.is(stored(f, 'ann').length, 0)
  await open(f)

  const id = await a.chatSend({ key: bob, text: '', files: sent })
  await arrives(b, ann)
  t.is((await chatOf(b, ann)).last.files, 5)
  for (const [index, { path: from }] of sent.entries()) {
    const to = path.join(root, 'saved')
    await b.chatSaveFile({ key: ann, id, index, to })
    t.ok(fs.readFileSync(to).equals(fs.readFileSync(from)), 'the same content')
  }
  t.is((await b.chatReadImage({ key: ann, id, index: 1 })).data, 'AQ==')
  await until(() => last(a, bob).sent === 'delivered', 'the sender hears of it')
  const plain = fs.readFileSync(sent[4].path).subarray(1000, 1040)
  for (const name of ['ann', 'bob']) {
    t.is(stored(f, name).length, 5)
    t.absent(stored(f, name).some((file) => fs.readFileSync(path.join(root, name, 'private/files', file)).includes(plain)), 'stored encrypted')
  }

  await a.chatRemove({ key: bob, id })
  await until(() => stored(f, 'bob').length === 0, 'they are erased')
  t.is(stored(f, 'ann').length, 0)

  await b.chatSend({ key: ann, text: 'two', files: files(root, [10, 20]) })
  await arrives(a, bob)
  await a.chatClear({ key: bob })
  t.is(stored(f, 'ann').length, 0)
  t.is(stored(f, 'bob').length, 2)
  fs.writeFileSync(path.join(root, 'big'), '')
  fs.truncateSync(path.join(root, 'big'), 20 * 1024 * 1024 + 1)
  await t.exception(a.chatSend({ key: bob, files: [{ path: path.join(root, 'big'), name: 'big' }] }), /20 MB/)
  t.is(stored(f, 'ann').length, 0)
  t.alike([...a.errors, ...b.errors].map((e) => e.stack), [])
})

test('a file that was cut off goes on where it stopped, and waits for its sender', async (t) => {
  const f = await friends(t)
  await open(f)
  const { ann, bob, start, root } = f
  let { a, b } = f
  const [file] = files(root, [6000000])
  const { takeChunk } = b.chats
  let taken = 0
  b.chats.takeChunk = (...args) => (++taken > 20 ? new Promise(() => {}) : takeChunk.apply(b.chats, args))
  const id = await a.chatSend({ key: bob, text: 'big', files: [file] })
  await until(() => taken > 20, 'a part arrives')
  const { share } = last(b, ann).files[0]
  t.ok(share > 0.15 && share < 0.5)
  t.is(last(a, bob).sent, 'files')
  await a.stop()
  await b.stop()
  b = await start('bob')
  t.is(last(b, ann).files[0].share, share)
  await t.exception(b.chatReadImage({ key: ann, id, index: 0 }), /no longer there/)
  const seen = []
  const next = b.chats.takeChunk
  b.chats.takeChunk = (missing, i, data) => (seen.push(i), next.call(b.chats, missing, i, data))
  a = await start('ann')
  await arrives(b, ann)
  t.is(seen[0], 20)
  await b.chatSaveFile({ key: ann, id, index: 0, to: path.join(root, 'saved') })
  t.ok(fs.readFileSync(path.join(root, 'saved')).equals(fs.readFileSync(file.path)))
  await until(() => last(a, bob).sent === 'delivered', 'the sender hears of it')
})

test('beyond a limit, files wait until they are asked for', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob, root } = f
  b.chats.maxAuto = 1000
  const id = await a.chatSend({ key: bob, files: files(root, [900, 5000]) })
  await until(() => last(b, ann)?.files[0]?.share === 1, 'the first one arrives')
  t.alike(last(b, ann).files.map((x) => [x.share, x.waits]), [[1, false], [0, true]])
  b.chatFile({ key: ann, id, index: 1 })
  await arrives(b, ann)
  b.chats.maxAuto = 1e9
  b.chats.parcels.spare = Infinity
  await a.chatSend({ key: bob, files: files(root, [70]) })
  await until(() => last(b, ann).files[0]?.full, 'no room on the disk')
  t.is(last(b, ann).files[0].share, 0)
})

test('only the two people get a file, and only what belongs to it', async (t) => {
  const f = await friends(t, { host: true })
  await open(f)
  const { a, b, ann, bob, root, owner: c } = f
  await a.chatSend({ key: bob, files: files(root, [100000]) })
  await arrives(b, ann)
  const [name] = stored(f, 'ann')
  const cat = c.account.install
  t.is(await a.chats.chunkFor(cat, name, 0), null)
  t.ok(await a.chats.chunkFor(b.account.install, name, 0))
  t.is(await a.chats.chunkFor(b.account.install, name, 2), null)
  t.is(await a.chats.chunkFor(b.account.install, '../../account.json', 0), null)

  const { file } = [...b.chats.chats.get(ann).files.values()][0]
  const { parcels } = b.chats
  const [good, end] = [await parcels.chunk(name, 0), await parcels.chunk(name, 1)]
  await parcels.sweep(() => false)
  const yes = () => true
  const bad = Buffer.from(good)
  bad[500] ^= 1
  t.absent(await parcels.put(file, 0, bad, yes))
  t.absent(await parcels.put(file, 0, end, yes))
  t.absent(await parcels.put(file, 1, end, yes))
  t.absent(await parcels.put(file, 0, good, () => false))
  t.ok(await parcels.put(file, 0, good, yes))
  t.absent(await parcels.put(file, 1, good, yes))
  t.ok(await parcels.put(file, 1, end, yes))
  t.ok(parcels.has(name))

  // Last, because it also erases the file from bob's device.
  await a.chatBlock({ key: bob, on: true })
  t.is(await a.chats.chunkFor(b.account.install, name, 0), null)
})
