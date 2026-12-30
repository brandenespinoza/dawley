const test = require('brittle')
const { setup, until } = require('./helpers')

const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }

async function friends(t) {
  const { client } = await setup(t)
  const start = (name) => client(name, FAST)
  const ready = (p, id) => until(async () => (await p.state()).communities.find((c) => c.id === id)?.status === 'ready', 'joins')
  const [a, b] = [await start('ann'), await start('bob')]
  const home = await a.create({ community: 'Home', name: 'Ann' })
  await ready(a, home)
  const own = await b.join({ invite: await a.get(home).createInvite({ label: 'Test' }), name: 'Bob' })
  await ready(b, own)
  for (const p of [a, b]) await until(() => p.chats.world.communities.some((c) => c.members.size === 2), 'sees everyone')
  return { a, b, start, ready, home, own, ann: a.account.member, bob: b.account.member }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const chatOf = async (p, key) => (await p.state()).chats.find((c) => c.key === key)
const texts = (p, key) => p.chat({ key }).messages.map((m) => m.text)
const has = (p, key, text) => until(() => texts(p, key).includes(text), 'gets ' + text)

async function open({ a, b, ann, bob }) {
  await a.chatSend({ key: bob, text: 'hello' })
  await until(async () => (await chatOf(b, ann))?.status === 'request', 'the request arrives')
  await b.chatAccept({ key: ann })
  await until(async () => (await chatOf(a, bob)).status === 'open', 'the answer arrives')
}

test('private messages can be turned off, and on again', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob } = f
  const id = await a.chatSend({ key: bob, text: 'before' })
  await has(b, ann, 'before')
  await b.setTakes({ on: false })
  t.alike([(await b.state()).takes, (await b.state()).chats], [false, []], 'out of sight')
  for (const run of [
    () => b.chatSend({ key: ann, text: 'x' }),
    () => b.chatReact({ key: ann, id, emoji: '👍', on: true })
  ]) await t.exception(run(), /Turn on private messages/)

  await until(() => !a.chat({ key: bob }).takes, 'ann learns of it')
  t.absent(a.chat({ key: bob }).canWrite)
  t.alike(texts(a, bob), ['hello', 'before'], 'ann keeps the conversation')
  await t.exception(a.chatSend({ key: bob, text: 'x' }), /doesn’t accept/)
  await t.exception(a.chatEdit({ key: bob, id, text: 'x' }), /doesn’t accept/)

  await b.setTakes({ on: true })
  t.alike(texts(b, ann), ['hello', 'before'], 'nothing was lost')
  await until(() => a.chat({ key: bob }).canWrite, 'ann can write again')
  await a.chatSend({ key: bob, text: 'after' })
  await has(b, ann, 'after')
})

test('what was on its way waits until private messages are on again', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob } = f
  await b.setTakes({ on: false })
  await until(() => !a.chat({ key: bob }).takes, 'ann learns of it')
  // As if ann had an older version, or had not heard of it yet.
  const check = a.chats._checkTakes
  const takesOf = a.chats._takesOf
  a.chats._checkTakes = () => {}
  a.chats._takesOf = () => true
  const id = await a.chatSend({ key: bob, text: 'late' })
  const gone = await a.chatSend({ key: bob, text: 'taken back' })
  Object.assign(a.chats, { _checkTakes: check, _takesOf: takesOf })
  await wait(1000)
  t.absent(texts(b, ann).includes('late'), 'refused')
  t.not(a.chat({ key: bob }).messages.find((m) => m.id === id).sent, 'delivered')
  await a.chatRemove({ key: bob, id: gone })
  await b.setTakes({ on: true })
  await has(b, ann, 'late')
  t.absent(texts(b, ann).includes('taken back'))
})

test('people who never wrote to each other hear it too, the same for all and for one', async (t) => {
  const { a, b, ann, bob } = await friends(t)
  const told = () => [...a.chats.chats.get(bob).events.values()].filter((e) => e.by === bob).map((e) => [e.t, Object.keys(e.body), e.body.on])
  await b.setTakes({ on: false })
  await until(() => !a.chat({ key: bob }).takes, 'ann learns of it')
  t.alike(told(), [['takes', ['on', 'at'], false]])
  t.alike((await a.state()).chats, [], 'without a conversation')
  await t.exception(a.chatSend({ key: bob, text: 'hello?' }), /doesn’t accept/)
  await b.setTakes({ on: true })
  await until(() => a.chat({ key: bob }).takes, 'ann learns of that too')

  await b.chatIgnore({ key: ann, on: true })
  await until(() => !a.chat({ key: bob }).takes, 'the same when only she is ignored')
  t.alike(told(), [['takes', ['on', 'at'], false]])
  await b.chatIgnore({ key: ann, on: false })
  await until(() => a.chat({ key: bob }).canWrite, 'and back')
  await a.chatSend({ key: bob, text: 'hello' })
  await until(async () => (await chatOf(b, ann))?.status === 'request', 'the request arrives')
})

test('somebody who joins later hears it as well', async (t) => {
  const { a, b, start, ready, home, bob } = await friends(t)
  await b.setTakes({ on: false })
  const c = await start('cat')
  await ready(c, await c.join({ invite: await a.get(home).createInvite({ label: 'Test' }), name: 'Cat' }))
  await until(() => !c.chat({ key: bob }).takes, 'cat learns of it')
  t.pass()
})

test('blocking works while private messages are off', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob } = f
  await b.setTakes({ on: false })
  await b.chatBlock({ key: ann, on: true })
  await until(() => a.chat({ key: bob }).messages.length === 0, 'gone for ann')
  t.alike((await b.state()).blocked.map((p) => p.key), [ann])
})

test('somebody who is ignored hears nothing more when the setting changes', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob } = f
  await b.chatIgnore({ key: ann, on: true })
  await until(() => !a.chat({ key: bob }).takes, 'ann hears no')
  const told = () => [...a.chats.chats.get(bob).events.values()].filter((e) => e.t === 'takes').map((e) => e.id)
  const before = told()
  await b.setTakes({ on: false })
  await b.setTakes({ on: true })
  await wait(1000)
  t.alike(told(), before, 'and nothing else later')
  t.absent(a.chat({ key: bob }).canWrite)
  t.ok((await a.state()).communities.every((c) => c.status === 'ready'))
  await b.chatIgnore({ key: ann, on: false })
  await until(() => a.chat({ key: bob }).canWrite, 'ann can write again')
  await a.chatSend({ key: bob, text: 'after' })
  await has(b, ann, 'after')
})

test('it holds on all devices of a person, and after a restart', async (t) => {
  const f = await friends(t)
  await open(f)
  const { a, b, ann, bob, start, ready } = f
  const phone = await start('phone')
  await ready(phone, await phone.link({ code: await b.get(f.own).createLinkCode() }))
  await until(async () => (await chatOf(phone, ann))?.status === 'open', 'the conversation arrives')
  await b.setTakes({ on: false })
  await until(async () => !(await phone.state()).takes, 'the other device follows')
  await b.stop()
  const b2 = await start('bob')
  t.absent((await b2.state()).takes)
  await phone.setTakes({ on: true })
  await until(async () => (await b2.state()).takes, 'and back')
  await until(() => a.chat({ key: bob }).canWrite, 'ann can write')
})
