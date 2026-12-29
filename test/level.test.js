const test = require('brittle')
const { setup, until, texts, synced } = require('./helpers')
const { LEVEL } = require('../lib/rules')

const status = async (p) => (await p.state()).status

// What the next version of the app would do, see LEVEL in rules.js.
const NEXT = { level: LEVEL + 1 }

test('older versions stop when the rules change, and catch up after an update', { timeout: 120000 }, async (t) => {
  const { community, peer, device } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  await ana.send({ room, text: 'one' })
  await synced(owner, ana, ben)

  // Only the owner's update raises the level.
  await ana.stop()
  const newAna = await peer('ana', NEXT)
  await until(async () => (await status(newAna)) === 'ready')
  await newAna.send({ room, text: 'two' })
  await newAna.base.append(JSON.stringify({ t: 'level', level: LEVEL + 1 }))
  await synced(owner, newAna, ben)
  t.is(await status(ben), 'ready')

  await owner.stop()
  const newOwner = await peer('owner', NEXT)
  await until(async () => (await status(ben)) === 'update-needed', 'the old version stops')
  await until(async () => (await newOwner._meta()).level === LEVEL + 1)
  await newOwner.send({ room, text: 'three' })
  await newAna.send({ room, text: 'four' })
  await synced(newOwner, newAna)
  t.is(await status(ben), 'update-needed')
  await t.exception(ben.send({ room, text: 'not sent' }))

  // Starting the old version again changes nothing.
  t.alike(ben.errors, [])
  await ben.stop()
  const again = await peer('ben')
  await until(async () => (await status(again)) === 'update-needed')
  t.alike(again.errors, [])
  await again.stop()

  const newBen = await peer('ben', NEXT)
  await until(async () => (await status(newBen)) === 'ready', 'the updated version goes on')
  await synced(newOwner, newAna, newBen)
  await newBen.send({ room, text: 'five' })
  await synced(newOwner, newAna, newBen)
  t.alike((await texts(newBen, room)).sort(), ['five', 'four', 'one', 'three', 'two'])
  t.alike(await texts(newOwner, room), await texts(newBen, room))

  // Somebody who joins with the old version hears that they need an update as well.
  const late = await peer('late')
  late.join({ invite: await newOwner.createInvite({ label: 'Late' }), name: 'Late' }).catch(() => {})
  await until(async () => (await status(late)) === 'update-needed', 'a newcomer hears it')
  for (const p of [newOwner, newAna, newBen]) t.alike(p.errors, [])
})
