const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, texts, synced, oldChannel, comment } = require('./helpers')
const { range } = require('../lib/rules')
const box = require('../lib/crypto')

test('deleting a room or channel erases its files everywhere', { timeout: 120000 }, async (t) => {
  const { root, community, member, peer } = await setup(t)
  let [owner, ana, ben] = await community('ana', 'ben')
  const relay = await member(owner, 'relay', { mirror: true })
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, box.randomBytes(100000)) // two chunks
  const files = [{ path: file, name: 'photo.png', type: 'image/png' }]
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const channel = await oldChannel(owner)
  const kept = await owner.createRoom({ kind: 'room', name: 'Kept' })
  await synced(owner, ana, ben, relay)

  await ana.send({ room, files }) // Ana's chunks 0 and 1
  const post = await owner.send({ room: channel, text: 'post', files }) // the owner's 0 and 1
  await synced(owner, ana, ben, relay)
  await comment(ana, { room: channel, parent: post, text: '', files }) // Ana's 2 and 3
  const poll = { question: 'Q?', options: [{ text: 'A', file: files[0] }] }
  await owner.createPoll({ room: channel, ...poll }) // the owner's 2 and 3
  await ana.send({ room: kept, text: 'stays', files }) // Ana's 4 and 5
  await synced(owner, ana, ben, relay)
  const has = async (p, sender, from, to) => (await p._filesOf(sender.device)).has(from, to)
  await until(async () => (await has(relay, ana, 0, 6)) && has(relay, owner, 0, 4), 'relay stores the files')

  // Ben posts there while offline, and only comes back after the rooms are gone.
  await ben.stop()
  const alone = await peer('ben', { bootstrap: [] })
  await alone.send({ room, files })
  await alone.stop()

  await owner.deleteRoom({ id: room })
  await owner.deleteRoom({ id: channel })
  await synced(owner, ana, relay)
  ben = await peer('ben')
  await synced(owner, ana, ben, relay)

  const left = async (p, sender, chunks) => {
    const core = await p._filesOf(sender.device)
    for (const i of chunks) if (await core.has(i)) return true
    return false
  }
  for (const p of [owner, ana, ben, relay]) {
    await until(async () => !(await left(p, ana, [0, 1, 2, 3])), 'files of the member are erased')
    await until(async () => !(await left(p, owner, [0, 1, 2, 3])), 'files of the owner are erased')
    await until(async () => !(await left(p, ben, [0, 1])), 'files posted too late are erased')
  }
  t.ok(await has(relay, ana, 4, 6), 'files in other rooms stay')
  t.alike(await texts(ana, kept), ['stays'])
  const stored = []
  for await (const { key } of ana.base.view.createReadStream(range('msg/'))) stored.push(key)
  t.is(stored.length, 1, 'the messages are gone from the data too')
  t.is((await ana.state()).rooms.length, 1)
  for (const p of [owner, ana, ben, relay]) t.alike(p.errors, [])
})
