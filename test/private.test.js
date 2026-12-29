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

async function friends(t) {
  const w = await world(t)
  const a = await w.start('ann')
  const b = await w.start('bob')
  const home = await w.create(a, 'Home', 'Ann')
  const own = await w.join(a, home, b, 'Bob')
  const [ann, bob] = [a.account.member, b.account.member]
  await sees(a, 2)
  await sees(b, 2)
  return { ...w, a, b, ann, bob, home, own }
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
  const f = await friends(t)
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
  await b2.chatSend({ key: ann, text: 'while blocked' })
  await new Promise((r) => setTimeout(r, 1000))
  await t.exception(a.chatSend({ key: bob, text: 'x' }), /Unblock/)
  await a.chatBlock({ key: bob, on: false })
  await b2.chatSend({ key: ann, text: 'after' })
  await has(a, bob, 'after')
  t.absent(texts(a, bob).includes('while blocked'))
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
  const { a, b, ann, bob, home, start } = f
  const a2 = await start('ann2')
  await a2.link({ code: await a.get(home).createLinkCode() })
  await has(a2, bob, 'hello')
  t.is(a2.chat({ key: bob }).status, 'open')
  await a2.chatSend({ key: bob, text: 'from the other one' })
  await has(b, ann, 'from the other one')
  await has(a, bob, 'from the other one')
  await b.chatSend({ key: ann, text: 'to both' })
  await has(a, bob, 'to both')
  await has(a2, bob, 'to both')
  await a2.chatBlock({ key: bob, on: true })
  await until(async () => (await chatOf(a, bob)).status === 'blocked', 'blocked on both')
  await a2.chatBlock({ key: bob, on: false })
  await until(async () => (await chatOf(a, bob)).status === 'open', 'and unblocked')

  const install = a2.account.install
  await a.signOut({ install })
  await until(() => b.chats._person(ann).gone.has(install), 'bob hears that it is gone')
  await a.chatSend({ key: bob, text: 'without it' })
  await has(b, ann, 'without it')
})
