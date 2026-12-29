// What a person has read, on one device and across all of theirs.
const test = require('brittle')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Keeper = require('../lib/keeper')
const { setup, until, synced } = require('./helpers')

const opts = { timeout: 120000 }
const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const roomOf = async (p, id, room) => (await p.state()).communities.find((c) => c.id === id).rooms.find((r) => r.id === room)
const unread = async (p, id, room) => (await roomOf(p, id, room)).unread

test('a message counts as read up to the one that was seen', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const ids = []
  for (const text of ['1', '2', '3']) ids.push(await owner.send({ room, text }))
  await synced(owner, ana)
  const left = async () => (await ana.state()).rooms[0].unread
  t.is(await left(), 3)
  await ana.markRead({ room, id: ids[1] })
  t.is(await left(), 1)
  await ana.markRead({ room, id: ids[0] })
  t.is(await left(), 1, 'it never goes back')
  t.alike(await ana.readPositions(), [{ room, id: ids[1], n: 2 }])

  await ana.takeRead([{ room, id: 'f'.repeat(32), n: 3 }, { room, id: ids[2], n: 9 }])
  t.is(await left(), 1, 'nothing changes before the message has arrived')
  await ana.takeRead([{ room, id: ids[2], n: 3 }])
  t.is(await left(), 0)
  await owner.remove({ id: ids[2] })
  await synced(owner, ana)
  t.is((await ana.readPositions())[0].n, 3, 'also when it is gone')
})

test('open polls that somebody has not voted in', opts, async (t) => {
  let now = Date.now()
  const { peer, member, ready } = await setup(t)
  const owner = await peer('owner')
  await owner.create({ community: 'Test', name: 'Owner' })
  const ana = await member(owner, 'ana', { now: () => now })
  await ready(ana)
  const room = await owner.createRoom({ kind: 'channel', name: 'News', comments: true })
  const poll = (question, more) => owner.createPoll({ room, question, options: [{ text: 'Yes' }, { text: 'No' }], ...more })
  const first = await poll('First?')
  const second = await poll('Second?')
  const post = await owner.send({ room, text: 'Hi' })
  await poll('Third?', { parent: post })
  await synced(owner, ana)
  const open = async (p) => (await p.state()).openPolls.map((x) => x.question)
  t.alike(await open(owner), [], 'not your own')
  t.alike(await open(ana), ['Third?', 'Second?', 'First?'])
  await ana.vote({ id: first, choices: ['0'] })
  await owner.closePoll({ id: second })
  await synced(owner, ana)
  t.alike(await open(ana), ['Third?'])
  now += 15 * 24 * 60 * 60 * 1000
  t.alike(await open(ana), [], 'nobody is asked for ever')
})

// Ann's two devices are never on together, and nobody who runs the community is there either.
test('devices that are never on together share what was read', opts, async (t) => {
  const { client } = await setup(t)
  const start = (name) => client(name, FAST)
  const isReady = (p, id) => until(async () => (await p.state()).communities.find((c) => c.id === id)?.status === 'ready', 'joins')
  const cat = await start('cat')
  const home = await cat.create({ community: 'Home', name: 'Cat' })
  await isReady(cat, home)
  const join = async (p, name) => {
    const id = await p.join({ invite: await cat.get(home).createInvite({ label: 'Test' }), name })
    await isReady(p, id)
    return id
  }
  const ben = await start('ben')
  const atBen = await join(ben, 'Ben')
  let mac = await start('mac')
  const atMac = await join(mac, 'Ann')
  let old = await start('old')
  await old.link({ code: await mac.get(atMac).createLinkCode() })
  await until(async () => (await old.state()).communities[0]?.status === 'ready', 'links')
  const atOld = old.entries[0].id
  await until(() => old.account.chain, 'is vouched for')

  const [one, two] = [await cat.get(home).createRoom({ kind: 'room', name: 'One' }), await cat.get(home).createRoom({ kind: 'room', name: 'Two' })]
  for (const room of [one, two]) for (const text of ['a', 'b']) await cat.get(home).send({ room, text })
  await synced(cat.get(home), ben.get(atBen), mac.get(atMac), old.get(atOld))
  await until(() => ben.chats.world.communities[0]?.devices.length === 4 && old.chats.world.communities[0]?.devices.length === 4, 'all know each other')
  await until(() => mac.chats.world.communities[0]?.devices.length === 4, 'all know each other')
  const [macKey, oldKey] = [mac.account.install, old.account.install]
  await cat.stop()
  await old.stop()

  await mac.get(atMac).markRead({ room: one })
  await until(() => ben.keeper.seenFor().includes(oldKey), 'ben holds it')
  t.absent(ben.keeper.on, 'ben holds nothing else')
  await mac.get(atMac).send({ room: two, text: 'c' })
  await synced(mac.get(atMac), ben.get(atBen))
  await mac.stop()

  old = await start('old')
  await until(async () => (await unread(old, atOld, one)) === 0, 'it arrives')
  t.is(await unread(old, atOld, two), 2, 'the other room is still new')
  await until(() => !ben.keeper.seenFor().includes(oldKey), 'ben erases it')
  await old.get(atOld).markRead({ room: two })
  await until(() => ben.keeper.seenFor().includes(macKey), 'ben holds the answer')
  await old.stop()

  mac = await start('mac')
  await until(async () => (await unread(mac, atMac, two)) === 0, 'it arrives')
  t.is(await unread(mac, atMac, one), 0)

  // Ben comes later than the device that he has something for.
  await mac.get(atMac).send({ room: one, text: 'd' })
  await synced(mac.get(atMac), ben.get(atBen))
  const last = await ben.get(atBen).send({ room: one, text: 'e' })
  await until(() => mac.get(atMac).message(last), 'ben writes')
  const before = [...ben.keeper.letters.keys()].join()
  await mac.markAllRead({ rooms: [{ community: atMac, room: one, id: last }] })
  await until(() => ben.keeper.seenFor().includes(oldKey) && [...ben.keeper.letters.keys()].join() !== before, 'ben holds it')
  await mac.stop()
  await until(async () => (await ben.state()).communities[0].peers === 0, 'mac is off')
  await ben.stop()
  old = await start('old')
  await new Promise((resolve) => setTimeout(resolve, 2000))
  const again = await start('ben')
  await until(async () => (await roomOf(old, atOld, one)).last.id === last && (await unread(old, atOld, one)) === 0, 'ben brings it')
  t.alike([...mac.errors, ...old.errors, ...again.errors].map((e) => e.stack), [])
})

test('what a member holds for others about reading', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-'))
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }))
  const [a, a2, b, x] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(64))
  const [ann, bob] = ['1', '2'].map((c) => c.repeat(64))
  const devices = [[a, ann], [a2, ann], [b, bob]].map(([install, member]) => ({ install, member, active: true }))
  const keeper = new Keeper(dir)
  await keeper.open()
  await keeper.serve([], { everywhere: [{ devices }] })
  t.absent(keeper.on)
  t.is(await keeper.putSeen({ to: a2, box: 'AAAA' }, a), null)
  t.is(await keeper.putSeen({ to: a2, box: 'BBBB' }, a), null)
  t.is(keeper.waitingFor(a2).length, 1, 'only the newest')
  t.is(await keeper.read(keeper.waitingFor(a2)[0]), 'BBBB')
  t.is(await keeper.putSeen({ to: b, box: 'AAAA' }, a), 'refused', 'nothing between two people')
  t.is(await keeper.putSeen({ to: a2, box: 'AAAA' }, x), 'refused', 'nothing from strangers')
  t.is(await keeper.putSeen({ to: x, box: 'AAAA' }, a), 'unknown')
  t.is(await keeper.putSeen({ to: a2, box: 'A'.repeat(200000) }, a), 'broken')

  const again = new Keeper(dir)
  await again.open()
  await again.serve([], { everywhere: [{ devices }] })
  t.alike(again.seenFor(), [a2])
  await again.serve([], { everywhere: [] })
  t.alike(again.seenFor(), [], 'they are no longer in a community with this person')
  await again.close()
})
