// Conversations without a network: the letters are carried by hand, late, twice and out of order.
const test = require('brittle')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Account = require('../lib/account')
const Chats = require('../lib/chats')
const letters = require('../lib/letters')

async function setup(t, names) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-'))
  t.teardown(() => fs.rmSync(root, { recursive: true, force: true }))
  const clock = { now: 1e12 }
  const now = () => clock.now
  const all = {}
  const open = async (name) => {
    const chats = new Chats(path.join(root, name), { account: all[name].account, now })
    await chats.open()
    all[name].chats = chats
  }
  for (const name of names) {
    const account = new Account(path.join(root, name + '.json'), { now })
    await account.open()
    const first = all[name[0]] // 'a2' is another device of 'a'
    if (first) {
      await account.adopt(first.account.member)
      await account.trust(first.account.vouch(account.install))
      await account.rename(first.account.name)
    } else await account.start(name)
    all[name] = { account }
    await open(name)
  }
  const list = Object.values(all)
  const community = {
    id: '1', locator: '', title: 'Test', keepers: [], keeping: false,
    members: new Map(list.map(({ account: a }) => [a.member, { name: a.name, picture: null, active: true }])),
    devices: list.map(({ account: a }) => ({ install: a.install, member: a.member, active: true, signedOut: false }))
  }
  const meet = async () => { for (const { chats } of list) await chats.setWorld([community]) }
  await meet()
  const byInstall = (install) => list.find((p) => p.account.install === install)
  // Carries letters until nobody has anything to send, or once, losing some.
  async function carry({ lose = () => false, once = false } = {}) {
    for (let i = 0; i < 50; i++) {
      let sent = 0
      for (const from of list) {
        for (const to of from.chats.targets()) {
          for (const { box, refs } of from.chats.letters(to)) {
            if (lose()) continue
            const ok = await byInstall(to).chats.receive(box, from.account.install)
            if (lose() || ok === null) continue
            const taken = refs.filter((r) => ok.includes(r) || r.startsWith('got/'))
            sent += taken.length
            await from.chats.handedOver(to, taken)
          }
        }
      }
      if (!sent || once) return
    }
    throw new Error('It never settles')
  }
  return { all, clock, carry, open, meet, community, root }
}

const view = (p, key) => {
  const { messages, status } = p.chats.chat({ key, limit: 1000 })
  return { status, messages: messages.map(({ id, text, edited, reactions, from }) => ({ id, text, edited, from, reactions: reactions.map((r) => [r.emoji, r.count]) })) }
}

test('devices agree, whatever the order in which things arrive', async (t) => {
  for (let seed = 1; seed <= 25; seed++) {
    let n = seed
    const random = () => (n = (n * 48271) % 2147483647) / 2147483647
    const pick = (list) => list[Math.floor(random() * list.length)]
    const { all, clock, carry, open, community } = await setup(t, ['a', 'a2', 'b', 'b2'])
    const other = { a: all.b.account.member, a2: all.b.account.member, b: all.a.account.member, b2: all.a.account.member }
    for (let i = 0; i < 120; i++) {
      clock.now += Math.floor(random() * 1000)
      const name = pick(Object.keys(all))
      const { chats } = all[name]
      const key = other[name]
      const own = chats._messages(chats._chat(key)).filter((m) => m.own)
      const any = chats._messages(chats._chat(key))
      const step = pick(['send', 'send', 'send', 'edit', 'remove', 'react', 'react', 'clear', 'both', 'read', 'mute', 'block', 'accept', 'carry', 'carry', 'restart'])
      try {
        if (step === 'send') await chats.send({ key, text: 'text ' + i, reply: any.length && random() > 0.5 ? pick(any).id : undefined })
        if (step === 'edit' && own.length) await chats.edit({ key, id: pick(own).id, text: 'edit ' + i })
        if (step === 'remove' && own.length) await chats.remove({ key, id: pick(own).id })
        if (step === 'react' && any.length) await chats.react({ key, id: pick(any).id, emoji: pick(['a', 'b']), on: random() > 0.3 })
        if (step === 'clear' && random() > 0.7) await chats.clear({ key })
        if (step === 'both' && random() > 0.7) await chats.clear({ key, both: true })
        if (step === 'read') await chats.markRead({ key })
        if (step === 'mute') await chats.setMute({ place: key, on: random() > 0.4, until: random() > 0.5 ? clock.now + Math.floor(random() * 20000) : undefined })
        if (step === 'accept') await chats.accept({ key })
        if (step === 'block' && random() > 0.8) {
          const { status } = chats.chat({ key })
          await chats.block({ key, on: status !== 'blocked' })
        }
      } catch (err) {
        if (!/first|not accepted|no longer|cannot message/.test(err.message)) throw err
      }
      if (step === 'carry') await carry({ once: true, lose: () => random() > 0.6 })
      if (step === 'restart') {
        const before = view(all[name], key)
        await chats.close()
        await open(name)
        t.alike(view(all[name], key), before, 'the same after a restart')
        await all[name].chats.setWorld([community])
      }
    }
    await carry()
    for (const name of ['a', 'b']) await all[name].chats.block({ key: other[name], on: false })
    clock.now += 1000
    for (const name of ['a', 'b']) await all[name].chats.send({ key: other[name], text: 'last' }).catch(() => {})
    await carry()
    t.alike(view(all.a2, other.a), view(all.a, other.a), 'both devices of a agree, seed ' + seed)
    t.alike(view(all.b2, other.b), view(all.b, other.b), 'both devices of b agree, seed ' + seed)
    t.alike(all.a2.chats.state(), all.a.chats.state())
  }
})

test('two people can block each other unless one of them has a role where both are', async (t) => {
  const { all, community } = await setup(t, ['a', 'b'])
  const { chats } = all.a
  const key = all.b.account.member
  const place = (id, runs) => ({ ...community, id, members: new Map([...community.members].map(([k, m]) => [k, { ...m, runs: k === runs }])) })
  for (const runs of [key, all.a.account.member]) {
    await chats.setWorld([place('1', runs), place('2')])
    t.absent(chats.chat({ key }).canBlock)
    await t.exception(chats.block({ key, on: true }), /can’t block/)
  }
  for (const world of [[place('2')], []]) {
    await chats.setWorld(world)
    t.ok(chats.person({ key }).canBlock)
  }
  await chats.block({ key, on: true })
})

test('what is muted is the same on all devices of a person, and nobody else hears of it', async (t) => {
  const { all, clock, carry, open, meet } = await setup(t, ['a', 'a2', 'b'])
  const { a, a2, b } = all
  const bob = b.account.member
  const [town, room] = ['1'.repeat(32), '1'.repeat(32) + '/' + '2'.repeat(32)]
  await a.chats.setMute({ place: town, on: true })
  await a.chats.setMute({ place: room, on: true, until: clock.now + 5000 })
  await a.chats.setMute({ place: bob, on: true })
  await carry()
  for (const { chats } of [a, a2]) {
    t.alike(chats.muteOf(town), { until: null })
    t.alike(chats.muteOf(room), { until: 1e12 + 5000 })
    t.alike(chats.muteOf(bob), { until: null })
    t.is(chats.nextUnmute(), 1e12 + 5000)
  }
  t.is(b.chats.muteOf(town), null)
  t.is(b.chats._self.events.size, 0, 'nothing reaches others')

  clock.now += 5000
  t.is(a2.chats.muteOf(room), null, 'it ends by itself')
  t.is(a2.chats.nextUnmute(), null)
  await a2.chats.setMute({ place: town, on: false })
  await carry()
  t.is(a.chats.muteOf(town), null, 'the newest decision counts')
  await a.chats.close()
  await open('a')
  await meet()
  t.is(a.chats.muteOf(town), null)
  t.alike(a.chats.muteOf(bob), { until: null }, 'it is kept')
  t.is([...a.chats._self.events.values()].filter((e) => e.t === 'mute').length, 3, 'only the newest is stored')

  for (const args of [{ place: 'x' }, { place: town + '/' }, { place: town, until: -1 }, { place: town, until: 'later' }]) {
    await t.exception(a.chats.setMute({ on: true, ...args }), /cannot be muted/)
  }
})

test('letters that lie are ignored', async (t) => {
  const { all, carry } = await setup(t, ['a', 'b', 'c'])
  const { a, b, c } = all
  const [ann, bob, cat] = [a, b, c].map((p) => p.account.member)
  await a.chats.send({ key: bob, text: 'hi' })
  await carry()
  await b.chats.accept({ key: ann })
  await carry()
  const send = (events, more) => b.chats.receive(letters.sealLetter(c.account, b.account.install, { events, got: [], ...more }), null)
  const real = letters.makeEvent(c.account, { to: bob, ts: 1e12, t: 'msg', body: { text: 'real' } })
  const forA = letters.makeEvent({ ...props(c.account), member: ann }, { to: bob, ts: 1e12, t: 'msg', body: { text: 'as ann' } })
  t.alike(await send([forA]), [], 'nobody can write as someone else')
  t.alike(await send([real, forA, { ...real, body: { text: 'changed' } }, null, 5, { t: 'msg' }]), [real.id])
  t.alike(b.chats.chat({ key: ann }).messages.map((m) => m.text), ['hi'])
  const { id } = a.chats.chat({ key: bob }).messages[0]
  const del = letters.makeEvent(c.account, { to: bob, ts: 1e12 + 5, t: 'del', body: { of: id } })
  const edit = letters.makeEvent(c.account, { to: bob, ts: 1e12 + 5, t: 'edit', body: { of: id, text: 'x' } })
  await send([del, edit])
  t.alike(b.chats.chat({ key: ann }).messages.map((m) => m.text), ['hi'], 'nobody can touch what others wrote')
  const future = letters.makeEvent(c.account, { to: bob, ts: 9e12, t: 'msg', body: { text: 'later' } })
  t.alike(await send([future]), [])
  t.is(await b.chats.receive('garbage', null).then((r) => r.length), 0)
  const many = Array.from({ length: 40 }, (_, i) => letters.makeEvent(c.account, { to: bob, ts: 1e12 + i, t: 'msg', body: { text: 'm' + i } }))
  await send(many)
  t.is(b.chats.chat({ key: cat }).messages.length, 1, 'only one is shown before accepting')
  t.ok(b.chats._chat(cat).events.size <= 20)
})

const props = (account) => ({ install: account.install, chain: account.chain, sign: (p) => account.sign(p) })
