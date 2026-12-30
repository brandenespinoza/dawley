const test = require('brittle')
const { setup, until, texts, forge, synced } = require('./helpers')
const { LEVEL, keys } = require('../lib/rules')

const opts = { timeout: 120000 }

const atLevel = (peers, level = LEVEL) =>
  until(async () => {
    for (const p of peers) if (((await p._meta()).level || 1) !== level) return false
    return true
  }, 'the new rules apply')

// The owner, two moderators and a member, of whom only the moderators stay online.
async function moderators(t, peerOpts) {
  const s = await setup(t)
  const owner = await s.peer('owner', peerOpts)
  await owner.create({ community: 'Test', name: 'Owner' })
  const ana = await s.member(owner, 'ana', peerOpts)
  const ben = await s.member(owner, 'ben', peerOpts)
  const carl = await s.member(owner, 'carl', peerOpts)
  for (const p of [ana, ben]) await owner.setRole({ key: p.me, role: 'mod' })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await atLevel([owner, ana, ben, carl], peerOpts && peerOpts.level)
  await synced(owner, ana, ben, carl)
  await owner.stop()
  await carl.stop()
  return { ...s, owner, ana, ben, carl, room }
}

for (const first of ['ana', 'ben']) {
  test('two moderators remove the same person while apart: ' + first, opts, async (t) => {
    const { peer, room, ...p } = await moderators(t)
    const [x, y] = first === 'ana' ? [p.ana, p.ben] : [p.ben, p.ana]
    await x.swarm.suspend()
    await x.removeMember({ key: p.carl.me })
    await y.removeMember({ key: p.carl.me })
    for (let i = 0; i < 3; i++) {
      await x.send({ room, text: 'x' + i })
      await y.send({ room, text: 'y' + i })
    }
    t.not((await x._meta()).epoch, (await y._meta()).epoch, 'each has a key of its own')
    await x.swarm.resume()
    await synced(x, y)
    const all = ['x0', 'x1', 'x2', 'y0', 'y1', 'y2']
    for (const q of [x, y]) await until(async () => (await texts(q, room)).sort().join() === all.join(), 'all can be read')

    // Someone who was away, and someone new, can read all of it too.
    const owner = await peer('owner')
    await synced(owner, x, y)
    await until(async () => (await texts(owner, room)).sort().join() === all.join(), 'the owner can read it')
    await x.send({ room, text: 'later' })
    await synced(owner, x, y)
    t.is((await texts(y, room)).length, 7)

    // The removed person has none of the new keys.
    for (const { id } of [await x._meta(), await y._meta()].map((m) => ({ id: m.epoch }))) {
      t.is(await x._get(keys.grant(p.carl.device, id)), null)
    }
    for (const id of (await x._epochIds()).slice(0)) {
      const { by } = await x._get(keys.epoch(id))
      if (by !== owner.me) t.is(await x._get(keys.grant(p.carl.device, id)), null, 'no key for the removed person')
    }
    for (const q of [x, y, owner]) t.alike(q.errors, [])
  })
}

test('two moderators replace the key at once', opts, async (t) => {
  const { ana, ben, room } = await moderators(t)
  await ana.swarm.suspend()
  const next = await ana._nextEpoch()
  const other = await ben._nextEpoch()
  // As after a recovery or when someone leaves, when every moderator's device does this by itself.
  for (const [p, epoch] of [[ana, next], [ben, other]]) await forge(p, { t: 'rotate', next: epoch })
  await ana.swarm.resume()
  await synced(ana, ben)
  const current = (await ana._meta()).epoch
  for (const id of [next.id, other.id]) {
    t.ok(await ana._get(keys.epoch(id)), 'known')
    t.not(current, id, 'nobody had asked for a new key, so the current one stays')
  }
  await ben.send({ room, text: 'hello' })
  await synced(ana, ben)
  t.alike(await texts(ana, room), ['hello'])
})

test('a member who is no moderator cannot add keys', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await atLevel([owner, ana])
  const before = await ana._epochIds()
  await forge(ana, { t: 'rotate', next: await ana._nextEpoch() })
  await forge(ana, { t: 'remove', key: owner.me, ts: Date.now(), next: await ana._nextEpoch() })
  await synced(owner, ana)
  t.alike(await owner._epochIds(), before)
})

test('two devices sign out a third one while apart', opts, async (t) => {
  const { community, device } = await setup(t)
  const [laptop] = await community()
  const phone = await device(laptop, 'phone')
  const lost = await device(laptop, 'lost')
  const room = await laptop.createRoom({ kind: 'room', name: 'General' })
  await atLevel([laptop, phone, lost])
  await synced(laptop, phone, lost)
  await lost.stop()
  await phone.swarm.suspend()
  await phone.signOut({ key: lost.device })
  await laptop.signOut({ key: lost.device })
  await phone.send({ room, text: 'phone' })
  await laptop.send({ room, text: 'laptop' })
  await phone.swarm.resume()
  await synced(laptop, phone)
  for (const p of [laptop, phone]) t.alike((await texts(p, room)).sort(), ['laptop', 'phone'])
})

test('nothing changes until the owner has the new rules', opts, async (t) => {
  const { ana, ben, carl, room } = await moderators(t, { level: 2 })
  await ana.swarm.suspend()
  await ana.removeMember({ key: carl.me })
  await ben.removeMember({ key: carl.me })
  await ana.send({ room, text: 'ana' })
  await ben.send({ room, text: 'ben' })
  // Ana gets the new version, but the community is still at level 2.
  ana.level = LEVEL
  await ana.swarm.resume()
  await synced(ana, ben)
  t.is((await texts(ana, room)).length, 1)
})

// The owner takes a moderator's role away, or removes them, while that moderator removes someone.
for (const how of ['demoted', 'removed']) {
  test('a key by a moderator who is being ' + how + ' stays readable', opts, async (t) => {
    const { community } = await setup(t)
    const [owner, ana, ben, carl] = await community('ana', 'ben', 'carl')
    await owner.setRole({ key: ana.me, role: 'mod' })
    const room = await owner.createRoom({ kind: 'room', name: 'General' })
    await atLevel([owner, ana, ben, carl])
    await synced(owner, ana, ben, carl)

    await owner.swarm.suspend()
    if (how === 'demoted') await owner.setRole({ key: ana.me, role: 'user' })
    else await owner.removeMember({ key: ana.me })
    await ana.removeMember({ key: carl.me })
    await synced(ana, ben)
    for (let i = 0; i < 3; i++) {
      await ana.send({ room, text: 'a' + i })
      await ben.send({ room, text: 'b' + i })
    }
    await synced(ana, ben)
    await owner.swarm.resume()
    await synced(owner, ben, carl)

    const all = [...(how === 'demoted' ? ['a0', 'a1', 'a2'] : []), 'b0', 'b1', 'b2']
    // Carl was not removed, and gets the key from the owner.
    for (const p of [owner, ben, carl]) {
      await until(async () => (await texts(p, room)).sort().join() === all.join(), 'all can be read')
    }
    t.is((await carl.state()).status, 'ready')
    if (how === 'removed') t.is((await ana.state()).status, 'removed')
    await ben.send({ room, text: 'later' })
    await synced(owner, ben, carl)
    t.is((await texts(owner, room)).length, all.length + 1)
  })
}

test('someone who was a moderator can add only a few keys', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await owner.setRole({ key: ana.me, role: 'mod' })
  await owner.setRole({ key: ana.me, role: 'user' })
  await atLevel([owner, ana])
  await owner.setRole({ key: ana.me, role: 'mod' })
  await owner.setRole({ key: ana.me, role: 'user' })
  await synced(owner, ana)
  const before = await owner._epochIds()
  const { epoch } = await owner._meta()
  for (let i = 0; i < 25; i++) await forge(ana, { t: 'rotate', next: await ana._nextEpoch() })
  await synced(owner, ana)
  t.is((await owner._epochIds()).length, before.length + 20)
  t.is((await owner._meta()).epoch, epoch, 'none of them is used')
})
