const test = require('brittle')
const { setup, until, forge, synced } = require('./helpers')

const opts = { timeout: 120000 }
const picture = (text, size = 100) => ({
  type: 'image/webp',
  data: Buffer.alloc(size, text).toString('base64')
})

const icon = async (p) => {
  const { icon: id } = await p.state()
  return id && (await p.picture({ id })).data
}
const face = async (p, key) => {
  const { members } = await p.state()
  const { picture: id } = members.find((m) => m.key === key)
  return id && (await p.picture({ id })).data
}
const shows = (get, wanted, what) =>
  until(async () => (await get()) === (wanted && wanted.data), what)

const inside = (client, name) =>
  until(async () => {
    const found = (await client.state()).communities.find((c) => c.community === name)
    return found && found.status === 'ready' && !found.locked && found.id
  }, 'being in ' + name)
async function enter(host, guest, name, as) {
  const invite = await host.get(await inside(host, name)).createInvite({ label: 'Test' })
  await guest.join({ invite, name: as })
  return inside(guest, name)
}

// Whether a device holds what a picture's id stands for.
async function holds(p, id) {
  const [device, start, count] = id.split('/')
  return (await p._filesOf(device)).has(+start, +start + +count)
}
// Lets a minute pass once a picture is out of use, and waits until it is erased.
async function erased(id, ...peers) {
  for (const p of peers) {
    await until(() => !p.local.pictures[id] || p.local.pictures[id].unused, 'out of use')
    const { now } = p
    p.now = () => now() + 61000
    p._changed()
    await until(async () => !(await holds(p, id)), 'erased')
  }
}

test('admins and the owner set the icon, and old ones are erased', opts, async (t) => {
  const { community, member } = await setup(t)
  const [owner, admin, mod, ana] = await community('admin', 'mod', 'ana')
  const all = [owner, admin, mod, ana]
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  await synced(...all)

  const [one, two] = [picture('1', 150000), picture('2')]
  await owner.setIcon({ picture: one })
  for (const p of all) await shows(() => icon(p), one, 'everyone gets the icon')
  const first = (await owner.state()).icon
  await owner.setCommunity({ name: 'Renamed' })
  await synced(...all)
  t.is((await ana.state()).community, 'Renamed')
  t.is(await icon(ana), one.data, 'a new name keeps the icon')

  for (const p of [mod, ana]) {
    await t.exception(p.setIcon({ picture: two }), /Only admins/)
    await t.exception(p.setIcon({ picture: null }), /Only admins/)
    const { info } = await p._meta()
    await forge(p, { t: 'community', epoch: info.epoch, box: 'x' })
    await p.createLinkCode()
  }
  await t.exception(owner.setIcon({ picture: { type: 'image/svg+xml', data: 'AAAA' } }), /PNG/)
  await t.exception(owner.setIcon({ picture: picture('x', 300000) }), /too large/)
  await synced(...all)
  t.is(await icon(owner), one.data, 'nobody else can change it')

  await admin.setIcon({ picture: two })
  for (const p of all) await shows(() => icon(p), two, 'an admin changes it')
  t.is((await ana.state()).community, 'Renamed', 'the name stays')
  t.ok(await holds(owner, first), 'not erased in haste')
  await erased(first, ...all)
  const second = (await owner.state()).icon
  for (const p of all) t.ok(await holds(p, second), 'the new one is not')

  // A newcomer gets it from the others.
  await admin.stop()
  const late = await member(owner, 'late')
  await shows(() => icon(late), two, 'a newcomer gets it')

  await owner.setIcon({ picture: null })
  const rest = [owner, mod, ana, late]
  for (const p of rest) await shows(() => icon(p), null, 'removed')
  await erased(second, ...rest)
  for (const p of all) t.alike(p.errors, [])
})

test('a picture can be read as soon as it is listed', opts, async (t) => {
  const { community } = await setup(t)
  const [owner] = await community()
  const one = picture('1')
  // The window asks once, right after it is told. It may not ask again for a long time.
  const asked = new Promise((resolve) =>
    owner.on('update', async () => {
      const { icon: id } = await owner.state()
      if (id) resolve(owner.picture({ id }).then((p) => p.data, (err) => err.message))
    })
  )
  await owner.setIcon({ picture: one })
  t.is(await asked, one.data)
})

test('a device that was offline erases an old icon when it is back', opts, async (t) => {
  const { community, peer } = await setup(t)
  let [owner, ana] = await community('ana')
  await owner.setIcon({ picture: picture('1') })
  await shows(() => icon(ana), picture('1'), 'arrives')
  const { icon: id } = await ana.state()
  await ana.stop()
  await owner.setIcon({ picture: null })
  ana = await peer('ana')
  await shows(() => icon(ana), null, 'removed')
  await until(() => ana.local.pictures[id].unused, 'noticed')
  await ana.stop()
  ana = await peer('ana', { now: () => Date.now() + 61000 })
  await until(async () => !(await holds(ana, id)), 'erased, also after another restart')
  t.alike([...owner.errors, ...ana.errors], [])
})

test('one picture for a person, in all communities and on all devices', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  const relay = await client('relay', { mirror: true })
  const books = await ana.create({ community: 'Books', name: 'Ana' })
  const chess = await ana.create({ community: 'Chess' })
  const benBooks = await enter(ana, ben, 'Books', 'Ben')
  const benChess = await enter(ana, ben, 'Chess', 'Ben')
  await enter(ana, relay, 'Books', 'Relay')
  const [me, him] = [ana.account.member, ben.account.member]

  const [one, two] = [picture('1'), picture('2')]
  t.is((await ana.state()).hasPicture, false)
  await ana.setPicture({ picture: one })
  t.is((await ana.state()).hasPicture, true)
  for (const id of [benBooks, benChess]) await shows(() => face(ben.get(id), me), one, 'in both')
  t.is(await face(ben.get(benBooks), him), null)

  const second = await client('ana-2')
  await second.link({ code: await ana.get(books).createLinkCode() })
  const books2 = await inside(second, 'Books')
  await inside(second, 'Chess')
  await until(() => second.account.picture, 'the new device has it')
  await second.setPicture({ picture: two })
  for (const id of [benBooks, benChess]) await shows(() => face(ben.get(id), me), two, 'changed')
  await until(() => ana.account.picture.data === two.data, 'on the first device')

  // Changing the name keeps it, and a new community gets it.
  await ana.setProfile({ name: 'Ana Ruiz' })
  await ana.create({ community: 'Garden' })
  const garden = await enter(ana, ben, 'Garden', 'Ben')
  await shows(() => face(ben.get(garden), me), two, 'in the new one')
  await until(async () => (await ben.get(benBooks).state()).members.some((m) => m.name === 'Ana Ruiz'), 'new name')
  t.is(await face(ben.get(benBooks), me), two.data)

  // The always-on peer passes it on.
  await until(async () => (await relay.state({ selected: relay.entries[0].id })).communities[0].members.find((m) => m.key === me).picture, 'the peer has it')
  const invite = await ana.get(books).createInvite({ label: 'Late' })
  await synced(ana.get(books), relay.get(relay.entries[0].id))
  for (const p of [ana, second, ben]) await p.stop()
  const late = await client('late')
  await late.join({ invite, name: 'Late' })
  const lateBooks = await inside(late, 'Books')
  await shows(() => face(late.get(lateBooks), me), two, 'while everyone else is offline')

  const again = await client('ana')
  await again.setPicture({ picture: null })
  await shows(() => face(late.get(lateBooks), me), null, 'removed')
  for (const p of [ana, second, ben, relay, late, again]) t.alike(p.errors, [])
  t.ok(books2 && chess)
})

test('mods remove a picture, but not of someone above them', opts, async (t) => {
  const { client } = await setup(t)
  const people = {}
  for (const name of ['owner', 'admin', 'mod', 'mod2', 'ana', 'ben']) people[name] = await client(name)
  const { owner, ana } = people
  await owner.create({ community: 'Test', name: 'owner' })
  await owner.create({ community: 'Other' })
  const at = { owner: owner.get(await inside(owner, 'Test')) }
  for (const name of ['admin', 'mod', 'mod2', 'ana', 'ben']) {
    at[name] = people[name].get(await enter(owner, people[name], 'Test', name))
  }
  const other = ana.get(await enter(owner, ana, 'Other', 'ana'))
  for (const [name, role] of [['admin', 'admin'], ['mod', 'mod'], ['mod2', 'mod']]) {
    await at.owner.setRole({ key: at[name].me, role })
  }
  for (const [name, p] of Object.entries(people)) await p.setPicture({ picture: picture(name) })
  for (const who of Object.keys(people)) {
    for (const p of Object.values(at)) await shows(() => face(p, at[who].me), picture(who), who)
  }
  await shows(() => face(other, at.ana.me), picture('ana'), 'elsewhere')

  const can = async (name) =>
    (await at[name].state()).members.filter((m) => m.canRemovePicture).map((m) => m.name).sort()
  t.alike(await can('owner'), ['admin', 'ana', 'ben', 'mod', 'mod2'])
  t.alike(await can('admin'), ['ana', 'ben', 'mod', 'mod2'])
  t.alike(await can('mod'), ['ana', 'ben', 'mod2'])
  t.alike(await can('ana'), [])
  await t.exception(at.mod.removePicture({ key: at.admin.me }), /cannot remove/)
  await t.exception(at.admin.removePicture({ key: at.owner.me }), /cannot remove/)
  await t.exception(at.ben.removePicture({ key: at.ana.me }), /cannot remove/)

  const { picture: id } = (await at.ben.state()).members.find((m) => m.key === at.ana.me)
  await at.mod.removePicture({ key: at.ana.me })
  for (const p of Object.values(at)) await shows(() => face(p, at.ana.me), null, 'removed for all')
  t.is((await at.ana.state()).pictureRemoved, true)
  t.is((await at.ben.state()).pictureRemoved, false)
  t.is(await face(other, at.ana.me), picture('ana').data, 'the other community keeps it')
  await erased(id, ...Object.values(at))

  // Neither a new name nor coming back brings it back, but another picture is fine.
  await ana.setProfile({ name: 'Ana Ruiz' })
  await until(async () => (await at.ben.state()).members.some((m) => m.name === 'Ana Ruiz'), 'renamed')
  t.is(await face(at.ben, at.ana.me), null)
  const key = at.ana.me
  await ana.leave({ id: await inside(ana, 'Test') })
  await enter(owner, ana, 'Test', 'ana')
  await until(async () => (await at.ben.state()).members.some((m) => m.key === key && m.name === 'Ana Ruiz'), 'back')
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.is(await face(at.ben, key), null, 'still removed')
  await ana.setPicture({ picture: picture('new') })
  await shows(() => face(at.ben, key), picture('new'), 'another one')
  for (const p of Object.values(people)) t.alike(p.errors, [])
})

test('pictures of people who leave or are banned are erased, and nobody can erase files of others', opts, async (t) => {
  const { client } = await setup(t)
  const [owner, ana, ben] = [await client('owner'), await client('ana'), await client('ben')]
  await owner.create({ community: 'Test', name: 'Owner' })
  const host = owner.get(await inside(owner, 'Test'))
  const his = ben.get(await enter(owner, ben, 'Test', 'Ben'))
  const hers = ana.get(await enter(owner, ana, 'Test', 'Ana'))
  await owner.setPicture({ picture: picture('owner') })
  await ana.setPicture({ picture: picture('ana') })
  await ben.setPicture({ picture: picture('ben') })
  for (const key of [ana, ben]) await until(() => face(host, key.account.member), 'both arrive')
  const ids = Object.fromEntries((await host.state()).members.map((m) => [m.name, m.picture]))

  // A modified app claims the owner's file as its own picture, then drops it.
  const me = await his._get('member/' + his.me)
  const ownerRecord = await his._get('member/' + host.me)
  const { picture: stolen } = await his._open(ownerRecord.profile)
  await his._appendSealed({ t: 'profile', ts: me.profile.ts + 1 }, { name: 'Ben', picture: stolen, pictureTime: Date.now() + 1000 })
  await synced(host, his, hers)
  t.is(await face(host, his.me), null, 'not accepted')

  await ana.leave({ id: await inside(ana, 'Test') })
  await host.removeMember({ key: ben.account.member })
  await until(async () => (await host.state()).members.length === 1, 'gone')
  for (const name of ['Ana', 'Ben']) await erased(ids[name], host)
  t.ok(await holds(host, ids.Owner))
  t.is(await face(host, host.me), picture('owner').data)
  t.alike(owner.errors, [])
})
