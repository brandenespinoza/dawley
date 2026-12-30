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
      const step = pick(['send', 'send', 'send', 'edit', 'remove', 'react', 'react', 'clear', 'both', 'read', 'mute', 'block', 'ignore', 'takes', 'accept', 'carry', 'carry', 'restart'])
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
        if (step === 'ignore' && random() > 0.6) await chats.ignore({ key, on: !chats.person({ key }).ignored })
        if (step === 'takes' && random() > 0.6) await chats.setTakes({ on: !chats.state().takes })
        if (step === 'block' && random() > 0.8) {
          const { status } = chats.chat({ key })
          await chats.block({ key, on: status !== 'blocked' })
        }
      } catch (err) {
        if (!/first|not accepted|no longer|cannot message|doesn’t accept/.test(err.message)) throw err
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
    for (const [from, to] of [['a', 'b'], ['b', 'a']]) {
      const { chats } = all[from]
      const stance = chats._stance(other[from])
      t.alike(all[from + 2].chats._stance(other[from]), stance)
      // Somebody who blocked the other one hears nothing from them until that ends.
      const isOpen = [chats.chat({ key: other[from] }), all[to].chats.chat({ key: other[to] })].every((c) => c.status === 'open')
      if (isOpen) t.is(all[to].chats._takesOf(other[to]), stance.on, 'they know what holds, seed ' + seed)
    }
    for (const name of ['a', 'b']) {
      await all[name].chats.block({ key: other[name], on: false })
      await all[name].chats.ignore({ key: other[name], on: false })
      await all[name].chats.setTakes({ on: true })
    }
    clock.now += 1000
    for (const name of ['a', 'b']) await all[name].chats.send({ key: other[name], text: 'last' }).catch(() => {})
    await carry()
    t.alike(view(all.a2, other.a), view(all.a, other.a), 'both devices of a agree, seed ' + seed)
    t.alike(view(all.b2, other.b), view(all.b, other.b), 'both devices of b agree, seed ' + seed)
    t.alike(all.a2.chats.state(), all.a.chats.state())
  }
})

test('whoever is ignored cannot tell it from private messages being off', async (t) => {
  // The same story twice, told by what b does. All that a's app ever learns has to be the same.
  const tell = async (know, stop, go) => {
    const { all, clock, carry } = await setup(t, ['a', 'b'])
    const [a, b] = [all.a.chats, all.b.chats]
    const [ann, bob] = [all.a.account.member, all.b.account.member]
    const seen = []
    const look = async () => {
      await carry()
      clock.now += 1000
      const { status, takes, canWrite, apart, messages, hasKeeper } = a.chat({ key: bob })
      const { bio, shared, blocked, apart: hidden } = a.person({ key: bob })
      const events = [...a._chat(bob).events.values()].map(({ t, ts, by, body }) => [t, ts, by === bob, 'of' in body || 'permit' in body ? null : body])
      const waits = [...a.outbox.values()].map((box) => box.events.size)
      seen.push({ status, takes, canWrite, apart, hasKeeper, bio, shared, blocked, hidden, events, waits, messages: messages.map(({ id, reply, from, reactions, ...m }) => [m, reactions]), chats: a.state().chats.length })
    }
    if (know) {
      await a.send({ key: bob, text: 'hello' })
      await carry()
      await b.accept({ key: ann })
      await carry()
      await a.send({ key: bob, text: 'how are you?' })
      clock.now += 1000
      await b.send({ key: ann, text: 'fine' })
      await look()
    }
    await stop(b, ann)
    if (know) await a.send({ key: bob, text: 'on its way' })
    await look()
    const failed = await a.send({ key: bob, text: 'more' }).then(() => null, (err) => err.message)
    seen.push(failed)
    seen.push([a.canTag(bob), a.showsTag(ann, bob), a.showsTag('f'.repeat(64), bob), a.showsTag(bob, ann), a.showsTag(bob, bob)])
    clock.now += 1000
    await go(b, ann)
    await look()
    seen.push([a.canTag(bob), a.showsTag(ann, bob)])
    await a.send({ key: bob, text: 'again' })
    await look()
    return seen
  }
  for (const know of [true, false]) {
    const off = await tell(know, (b) => b.setTakes({ on: false }), (b) => b.setTakes({ on: true }))
    const ignored = await tell(know, (b, key) => b.ignore({ key, on: true }), (b, key) => b.ignore({ key, on: false }))
    t.is(off.find((s) => typeof s === 'string'), 'This person doesn’t accept private messages')
    t.alike(off.filter((s) => typeof s[0] === 'boolean'), [[false, false, false, false, false], [true, true]], 'tags')
    t.alike(ignored, off, know ? 'after they talked' : 'if they never did')
  }
})

test('ignoring somebody closes the conversation for both, and keeps it', async (t) => {
  const { all, clock, carry } = await setup(t, ['a', 'a2', 'b'])
  const [a, b] = [all.a.chats, all.b.chats]
  const [ann, bob] = [all.a.account.member, all.b.account.member]
  await b.send({ key: ann, text: 'hello' })
  await carry()
  await a.accept({ key: bob })
  const id = await a.send({ key: bob, text: 'hi' })
  await carry()
  await a.ignore({ key: bob, on: true })
  await carry()
  for (const p of [a, all.a2.chats]) {
    t.alike([p.state().chats, p.state().ignored], [[], [{ key: bob, name: 'b' }]])
    t.absent(p.chat({ key: bob }).canWrite)
    t.ok(p.person({ key: bob }).ignored)
    t.absent(p.apart().size, 'their posts stay')
  }
  for (const run of [() => a.send({ key: bob, text: 'x' }), () => a.edit({ key: bob, id, text: 'x' }), () => a.react({ key: bob, id, emoji: 'a', on: true })]) {
    await t.exception(run(), /Stop ignoring/)
  }
  // Turning private messages off and on changes nothing about it.
  clock.now += 1000
  await a.setTakes({ on: false })
  clock.now += 1000
  await a.setTakes({ on: true })
  await carry()
  t.absent(b.chat({ key: ann }).takes)
  await a.ignore({ key: bob, on: false })
  await carry()
  t.is(a.state().ignored.length, 0)
  t.is(a.state().chats[0].last.text, 'hi')
  await b.send({ key: ann, text: 'back' })
  await carry()
  t.is(all.a2.chats.state().chats[0].last.text, 'back')

  // Blocking goes further, and unblocking ends both.
  await a.ignore({ key: bob, on: true })
  await a.block({ key: bob, on: true })
  t.alike([a.state().blocked.length, a.state().ignored.length], [1, 0])
  await t.exception(a.ignore({ key: bob, on: false }), /Unblock/)
  await a.block({ key: bob, on: false })
  await carry()
  t.alike([a.state().blocked.length, a.state().ignored.length], [0, 0])
  await b.send({ key: ann, text: 'anew' })
  await carry()
  t.is(a.state().chats[0].status, 'request')
})

test('a request from somebody who is ignored waits', async (t) => {
  const { all, carry } = await setup(t, ['a', 'b'])
  const [a, b] = [all.a.chats, all.b.chats]
  const [ann, bob] = [all.a.account.member, all.b.account.member]
  await b.send({ key: ann, text: 'hello' })
  await carry()
  await a.ignore({ key: bob, on: true })
  await carry()
  t.is(a.state().chats.length, 0)
  t.is(b.chat({ key: ann }).status, 'asked')
  await t.exception(a.accept({ key: bob }), /Stop ignoring/)
  await a.ignore({ key: bob, on: false })
  t.is(a.state().chats[0].status, 'request')
})

test('what two devices decide at the same time comes out right for the other person', async (t) => {
  const { all, clock, carry } = await setup(t, ['a', 'a2', 'b'])
  const [a, a2, b] = [all.a.chats, all.a2.chats, all.b.chats]
  const [ann, bob] = [all.a.account.member, all.b.account.member]
  await b.send({ key: ann, text: 'hello' })
  await carry()
  await a.accept({ key: bob })
  await a.setTakes({ on: false })
  await carry()
  clock.now += 1000
  await a.ignore({ key: bob, on: true })
  clock.now += 1000
  await a2.setTakes({ on: true }) // it does not know yet that bob is ignored
  await carry()
  t.absent(b.chat({ key: ann }).takes)
  clock.now += 1000
  await a2.ignore({ key: bob, on: false })
  await carry()
  t.ok(b.chat({ key: ann }).takes)
})

test('blocking is offered where it hides something', async (t) => {
  const { all, community } = await setup(t, ['a', 'b'])
  const { chats } = all.a
  const key = all.b.account.member
  const place = (id, runs) => ({ ...community, id, members: new Map([...community.members].map(([k, m]) => [k, { ...m, runs: k === runs }])) })
  await chats.setWorld([place('1', key)])
  t.absent(chats.chat({ key }).canBlock, 'they run the only community')
  await chats.setWorld([place('1', all.a.account.member), place('2')])
  t.ok(chats.chat({ key }).canBlock)
  t.absent(chats.person({ key, community: '1' }).canBlock)
  t.ok(chats.person({ key, community: '2' }).canBlock)
  await chats.setWorld([])
  t.ok(chats.chat({ key }).canBlock, 'they share nothing any more')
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
