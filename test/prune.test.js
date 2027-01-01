// What expired or was deleted is erased from the stored history, see lib/prune.js.
const test = require('brittle')
const { setup, until, synced, texts } = require('./helpers')
const { PRUNE_AFTER, viewOf } = require('../lib/prune')

const opts = { timeout: 120000 }

// Lets the time pass that erasing waits for, twice: once for what was noted before, and once for now.
async function pruneAll(...peers) {
  for (const p of peers) {
    for (let i = 0; i < 2; i++) {
      await until(() => !p._pruning, 'it is done')
      await p._prune()
      const later = p.now() + PRUNE_AFTER
      p.now = () => later
    }
    await p._prune()
  }
}

const settled = (...peers) =>
  until(async () => {
    for (const p of peers) await p.base.update()
    return peers.every((p) => viewOf(p.base).signedLength === p.base.view.core.length)
  }, 'everything is final')

// How many stored blocks of the shared history have a text, which is searched as it was sealed.
async function stored(p, sealed) {
  const core = viewOf(p.base)
  let found = 0
  for (let i = 0; i < core.length; i++) {
    if ((await core.has(i)) && (await core.get(i, { valueEncoding: 'binary' })).includes(sealed)) found++
  }
  return found
}

// How much of what a device wrote is stored on `p`.
async function logOf(p, key) {
  const core = p.base.store.get({ key: Buffer.from(key, 'hex'), active: false })
  await core.ready()
  let blocks = 0
  for (let i = 0; i < core.length; i++) if (await core.has(i)) blocks++
  await core.close()
  return blocks
}

async function start(t, ...names) {
  const all = await setup(t)
  const peers = await all.community(...names)
  const room = await peers[0].createRoom({ kind: 'room', name: 'General' })
  const ids = []
  for (let i = 0; i < 80; i++) ids.push(await peers[0].send({ room, text: 'message ' + i }))
  await synced(...peers)
  return { ...all, peers, room, ids }
}

test('deleted text is gone from every device, and newcomers do not get it', opts, async (t) => {
  const { peers, room, ids, member } = await start(t, 'ana')
  const [owner, ana] = peers
  const { box } = await owner._stored(ids[3])
  t.ok((await stored(ana, box)) > 0)
  for (const id of ids.slice(0, 40)) await owner.remove({ id })
  await synced(owner, ana)
  await settled(owner, ana)
  for (const p of peers) t.ok((await logOf(p, owner.device)) > 120)
  await pruneAll(owner, ana)
  for (const p of peers) t.is(await stored(p, box), 0)
  for (const p of peers) t.ok((await logOf(p, owner.device)) < 50)
  t.is((await texts(ana, room)).length, 40)

  const ben = await member(owner, 'ben')
  await synced(owner, ana, ben)
  t.is(await stored(ben, box), 0)
  t.alike(await texts(ben, room), await texts(owner, room))
  await ben.react({ id: ids[45], emoji: '👍', on: true })
  await ana.send({ room, text: 'after that' })
  await synced(owner, ana, ben)
})

test('what was erased does not come back from a device that still has it', opts, async (t) => {
  const { peers, ids, peer } = await start(t, 'ana')
  const [owner, ana] = peers
  const { box } = await owner._stored(ids[3])
  await owner.remove({ id: ids[3] })
  await synced(owner, ana)
  for (let i = 0; i < 40; i++) await owner.react({ id: ids[i + 10], emoji: '👍', on: true })
  await synced(owner, ana)
  await settled(owner, ana)
  await pruneAll(ana)
  t.ok((await stored(owner, box)) > 0)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.is(await stored(ana, box), 0)
  await ana.stop()
  const again = await peer('ana')
  await synced(owner, again)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.is(await stored(again, box), 0)
})

for (const [name, missed] of [['a little', 2], ['a lot', 150]]) {
  test(`someone who missed ${name} catches up after the others erased`, opts, async (t) => {
    const { peers, room, ids, peer } = await start(t, 'ana', 'ben')
    const [owner, ana, ben] = peers
    await ben.send({ room, text: 'see you' })
    await synced(...peers)
    await ben.stop()
    for (let i = 0; i < missed; i++) await ana.send({ room, text: 'missed ' + i })
    await owner.remove({ id: ids[0] })
    await synced(owner, ana)
    await settled(owner, ana)
    await pruneAll(owner, ana)
    const back = await peer('ben')
    await synced(owner, ana, back)
    await back.send({ room, text: 'I am back' })
    await synced(owner, ana, back)
  })
}

test('the history can move after something was erased', opts, async (t) => {
  const { peers, room, ids, member } = await start(t, 'ana')
  const [owner, ana] = peers
  const { box } = await owner._stored(ids[3])
  for (const id of ids.slice(0, 40)) await owner.remove({ id })
  await synced(owner, ana)
  await settled(owner, ana)
  const old = viewOf(ana.base).key
  await pruneAll(owner, ana)
  await owner.transferOwnership({ key: ana.me })
  await until(() => ana.base.isIndexer && !owner.base.isIndexer, 'the new owner settles history')
  for (let i = 0; i < 5; i++) await owner.send({ room, text: 'after ' + i })
  await synced(owner, ana)
  await settled(owner, ana)
  await pruneAll(owner, ana)
  t.is(await stored(ana, box), 0)
  const core = ana.base.store.get({ key: old, active: false })
  await core.ready()
  let left = 0
  for (let i = 0; i < core.length; i++) if (await core.has(i)) left++
  t.ok(left < core.length / 2, 'the old core is smaller too')
  await core.close()
  const ben = await member(ana, 'ben')
  await synced(owner, ana, ben)
})
