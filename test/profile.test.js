const test = require('brittle')
const { setup, until, synced } = require('./helpers')

const opts = { timeout: 120000 }
const picture = (text) => ({ type: 'image/webp', data: Buffer.alloc(100, text).toString('base64') })
const inside = (client, name) =>
  until(async () => {
    const found = (await client.state()).communities.find((c) => c.community === name)
    return found && found.status === 'ready' && !found.locked && found.id
  }, 'being in ' + name)
async function enter(host, guest, name, as) {
  const invite = await host.get(await inside(host, name)).createInvite({ label: 'Test' })
  await guest.join({ invite, name: as })
  return guest.get(await inside(guest, name))
}
const member = async (p, key) => (await p.state()).members.find((m) => m.key === key)
const shows = (p, key, bio, what) => until(async () => (await member(p, key))?.bio === bio, what || `"${bio}" shows`)

test('what people write about themselves shows in all their communities', opts, async (t) => {
  const { client } = await setup(t)
  const [owner, mod, ana] = [await client('owner'), await client('mod'), await client('ana')]
  await owner.create({ community: 'Test', name: 'Owner' })
  await owner.create({ community: 'Books' })
  await owner.create({ community: 'Secret' })
  const host = owner.get(await inside(owner, 'Test'))
  const books = owner.get(await inside(owner, 'Books'))
  const mods = await enter(owner, mod, 'Test', 'Mod')
  const hers = await enter(owner, ana, 'Test', 'Ana')
  await enter(owner, ana, 'Books')
  await host.setRole({ key: mods.me, role: 'mod' })
  const key = hers.me

  await ana.setBio({ bio: '  I fix bikes.\nAsk me!  ' })
  for (const p of [host, books, mods]) await shows(p, key, 'I fix bikes.\nAsk me!')
  await t.exception(ana.setBio({ bio: 'x'.repeat(301) }), /300/)

  // The card names shared communities only.
  await until(async () => {
    const { shared, bio } = await owner.person({ key })
    return shared.length === 2 && bio !== ''
  }, 'known in both')
  const card = await owner.person({ key })
  t.alike(card.shared.map((c) => c.title).sort(), ['Books', 'Test'])
  t.alike(card.shared.map((c) => c.role), ['user', 'user'])
  t.alike([card.name, card.bio, card.blocked], ['Ana', 'I fix bikes.\nAsk me!', false])
  await until(async () => (await mod.person({ key })).shared.length === 1)
  t.alike((await mod.person({ key })).shared.map((c) => c.title), ['Test'], 'not told about Books')
  await books.setRole({ key, role: 'admin' })
  await until(async () => (await owner.person({ key })).shared.find((c) => c.title === 'Books').role === 'admin', 'admin in one of them')
  t.is((await owner.person({ key })).shared.find((c) => c.title === 'Test').role, 'user')
  t.is((await owner.person({ key })).canBlock, false, 'the owner cannot block members')

  // Another name or picture keeps the text, and all of the person's devices have it.
  await ana.setProfile({ name: 'Ana Ruiz' })
  await ana.setPicture({ picture: picture('1') })
  await until(async () => (await member(mods, key)).picture, 'the picture arrives')
  t.is((await member(mods, key)).bio, 'I fix bikes.\nAsk me!')
  t.is((await member(mods, key)).name, 'Ana Ruiz')

  // One removal covers the picture and the text, in this community only.
  t.is((await member(mods, key)).canRemovePicture, true)
  t.is((await member(mods, host.me)).canRemovePicture, false)
  await mods.removePicture({ key })
  for (const p of [host, mods, hers]) await shows(p, key, '', 'removed')
  t.is((await member(mods, key)).picture, null)
  t.is((await member(mods, key)).canRemovePicture, false)
  t.is((await hers.state()).bioRemoved, true)
  t.is((await member(books, key)).bio, 'I fix bikes.\nAsk me!')
  await ana.setBio({ bio: 'New here' })
  for (const p of [books, mods]) await shows(p, key, 'New here')
  t.is((await member(mods, key)).picture, null, 'the picture stays away')
  t.is((await member(mods, key)).canRemovePicture, true, 'a text alone can be removed too')
  await mods.removePicture({ key })
  await shows(mods, key, '', 'removed again')

  await ana.setBio({ bio: '' })
  await shows(books, key, '', 'taken away')
  t.is((await hers.state()).bioRemoved, false)
  for (const p of [owner, mod, ana]) t.alike(p.errors, [])
})

test('the text is the same on all devices of a person', opts, async (t) => {
  const { community, device } = await setup(t)
  const [owner, ana] = await community('ana')
  const at = Date.now()
  await ana.setProfile({ name: 'ana', ts: at, bio: 'One', bioTime: at })
  await synced(owner, ana)
  const phone = await device(ana, 'phone')
  await synced(owner, ana, phone)
  t.is((await phone.personal()).bio, 'One')

  // An older one from another device does not win.
  await phone.setProfile({ name: 'ana', ts: at + 1, bio: 'Old', bioTime: at - 1 })
  await synced(owner, ana, phone)
  await shows(owner, ana.me, 'One')

  // What a modified app writes cannot break the list.
  await ana._appendSealed({ t: 'profile', ts: at + 2 }, { name: 'ana', bio: { a: 1 }, bioTime: at + 5 })
  await synced(owner, ana, phone)
  t.is((await member(owner, ana.me)).bio, '')
})
