const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, synced } = require('./helpers')
const { LEVEL } = require('../lib/rules')

const opts = { timeout: 120000 }
const names = async (p) => (await p.state()).sections.map((s) => s.name)
const sectionOf = async (p, id) => {
  const { rooms, sections } = await p.state()
  const { section } = rooms.find((r) => r.id === id)
  return section && sections.find((s) => s.id === section).name
}

test('admins and the owner put rooms into sections', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, admin, mod] = await community('admin', 'mod')
  const all = [owner, admin, mod]
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  await synced(...all)

  const building = await owner.addSection({ name: '  The   building ' })
  await synced(...all)
  const neighbors = await admin.addSection({ name: 'Neighbors' })
  const repairs = await admin.createRoom({ kind: 'room', name: 'Repairs', section: building })
  const general = await admin.createRoom({ kind: 'room', name: 'General' })
  await synced(...all)
  for (const p of all) {
    t.alike(await names(p), ['The building', 'Neighbors'])
    t.is(await sectionOf(p, repairs), 'The building')
    t.is(await sectionOf(p, general), null)
  }
  for (const change of [
    () => mod.addSection({ name: 'Mine' }),
    () => mod.deleteSection({ id: building }),
    () => owner.addSection({ name: ' ' })
  ]) await t.exception(change())

  // Changing something else keeps the section, and the sections.
  await owner.editRoom({ id: repairs, name: 'Repairs log' })
  await owner.setCommunity({ name: 'Harbor Street' })
  await owner.editRoom({ id: general, name: 'General', section: neighbors })
  await synced(...all)
  t.is(await sectionOf(mod, repairs), 'The building')
  t.is(await sectionOf(mod, general), 'Neighbors')

  await owner.moveSection({ id: neighbors, before: building })
  await owner.moveSection({ id: neighbors, before: building }) // it is there already
  await owner.renameSection({ id: building, name: 'House' })
  await synced(...all)
  t.alike(await names(mod), ['Neighbors', 'House'])

  // The rooms of a section that is gone stay.
  await owner.deleteSection({ id: building })
  await owner.editRoom({ id: general, name: 'General', section: null })
  await synced(...all)
  t.alike(await names(mod), ['Neighbors'])
  t.is(await sectionOf(mod, repairs), null)
  t.is(await sectionOf(mod, general), null)
  for (const p of all) t.alike(p.errors, [])
})

test('admins who change the community at once do not undo each other', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const all = [owner, ana, ben]
  for (const p of [ana, ben]) await owner.setRole({ key: p.me, role: 'admin' })
  // One section from before the community had the new rules.
  const old = 'b'.repeat(32)
  await owner._appendSealed({ t: 'community' }, { name: 'Test', sections: [{ id: old, name: 'Old' }] })
  await until(async () => (await owner._meta()).level === LEVEL, 'the new rules apply')
  const [one, two] = [await owner.addSection({ name: 'One' }), await owner.addSection({ name: 'Two' })]
  await synced(...all)
  t.alike(await names(ana), ['Old', 'One', 'Two'])
  const picture = { type: 'image/webp', data: Buffer.alloc(2000, '1').toString('base64') }

  await ana.swarm.suspend()
  await ana.setCommunity({ name: 'Harbor Street' })
  await ana.addSection({ name: 'From Ana' })
  await ana.renameSection({ id: old, name: 'Older' })
  await ana.renameSection({ id: two, name: 'Second' })
  await ben.setIcon({ picture })
  await ben.setBanner({ picture })
  await ben.addSection({ name: 'From Ben' })
  await ben.moveSection({ id: two, before: old })
  await ben.deleteSection({ id: one })
  await ana.swarm.resume()
  await synced(...all)

  for (const p of all) {
    const state = await p.state()
    t.is(state.community, 'Harbor Street')
    t.ok(state.hasIcon && state.hasBanner)
    const list = state.sections.map((s) => s.name)
    t.alike(list.slice(0, 2), ['Second', 'Older'])
    t.alike(list.slice(2).sort(), ['From Ana', 'From Ben'])
    t.alike(list, await names(owner), 'the same order for everyone')
  }

  // A deleted section does not come back because someone else renames it at the same time.
  await ana.swarm.suspend()
  await ana.renameSection({ id: old, name: 'Back' })
  await ben.deleteSection({ id: old })
  await ana.swarm.resume()
  await synced(...all)
  for (const p of all) t.absent((await names(p)).includes('Back'))
  for (const p of all) t.alike(p.errors, [])
})

test('rooms, channels and sections can be put in order', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, mod] = await community('ana', 'mod')
  const all = [owner, ana, mod]
  await owner.setRole({ key: ana.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  const lists = async (p) => {
    const { groups, sections, rooms } = await p.state()
    return groups.map((g) => {
      const { name } = sections.find((s) => s.id === g) || { name: g }
      return [name, ...rooms.filter((r) => (r.section || r.kind) === g).sort((a, b) => a.place - b.place).map((r) => r.name)].join(' ')
    })
  }
  const same = async (expected) => {
    await synced(...all)
    for (const p of all) t.alike(await lists(p), expected)
  }
  const make = (name, kind = 'room', section = null) => owner.createRoom({ kind, name, section })
  const house = await owner.addSection({ name: 'House' })
  const [a, b, c] = [await make('A'), await make('B'), await make('C')]
  const news = await make('News', 'channel')
  await owner.send({ room: a, text: 'Hi' })
  await same(['House', 'channel News', 'room A C B']) // until somebody moves one, the last active is first

  await ana.moveRoom({ id: b, before: a })
  await owner.send({ room: c, text: 'Hi' })
  await same(['House', 'channel News', 'room B A C'])
  const d = await make('D')
  await owner.send({ room: d, text: 'Hi' })
  await same(['House', 'channel News', 'room B A C D']) // what is new comes last

  // Into a section and out of it. Rooms and channels mix there, and everything else about them stays.
  await owner.editRoom({ id: news, name: 'News', about: 'What is new', comments: false })
  await owner.moveRoom({ id: news, section: house })
  await owner.moveRoom({ id: a, section: house, before: news })
  await same(['House A News', 'channel', 'room B C D'])
  const { about, comments } = (await ana.state()).rooms.find((r) => r.id === news)
  t.alike([about, comments], ['What is new', false])
  await ana.moveRoom({ id: a, section: null })
  await ana.moveRoom({ id: d, before: b })
  await same(['House News', 'channel', 'room D B C A'])

  // The places without a section move too, and moving them keeps the order of the rooms.
  await owner.moveSection({ id: 'room', before: house })
  await same(['room D B C A', 'House News', 'channel'])
  await owner.moveSection({ id: 'room' })
  await owner.moveSection({ id: 'channel', before: 'room' })
  await owner.addSection({ name: 'Later' })
  await same(['House News', 'Later', 'channel', 'room D B C A'])

  for (const change of [
    () => mod.moveRoom({ id: a, before: d }),
    () => mod.moveSection({ id: 'room', before: house }),
    () => owner.moveRoom({ id: a, section: 'c'.repeat(32) }),
    () => owner.moveSection({ id: 'c'.repeat(32) })
  ]) await t.exception(change())
  await owner.deleteRoom({ id: b })
  await owner.deleteSection({ id: house })
  await same(['Later', 'channel News', 'room D C A'])
  for (const p of all) t.alike(p.errors, [])
})

test('the community can be changed before it has the new rules', opts, async (t) => {
  const { peer, member } = await setup(t)
  const owner = await peer('owner', { level: 2 })
  await owner.create({ community: 'Test', name: 'Owner' })
  const ana = await member(owner, 'ana')
  await owner.setRole({ key: ana.me, role: 'admin' })
  await until(async () => (await owner._meta()).level === 2)
  await synced(owner, ana)
  const id = await ana.addSection({ name: 'One' })
  await ana.addSection({ name: 'Two' })
  await ana.moveSection({ id })
  await ana.setCommunity({ name: 'Harbor Street' })
  await synced(owner, ana)
  for (const p of [owner, ana]) {
    t.alike(await names(p), ['Two', 'One'])
    t.is((await p.state()).community, 'Harbor Street')
  }

  // And then the owner updates.
  await owner.stop()
  const updated = await peer('owner')
  await until(async () => (await ana._meta()).level === LEVEL, 'the new rules apply')
  await updated.deleteSection({ id })
  await updated.addSection({ name: 'Three' })
  await synced(updated, ana)
  t.alike(await names(ana), ['Two', 'Three'])
  t.is((await ana.state()).community, 'Harbor Street')
})

test('only admins change parts of the community', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await until(async () => (await ana._meta()).level === LEVEL, 'the new rules apply')
  const section = await owner.addSection({ name: 'One' })
  await synced(owner, ana)
  await ana._appendSealed({ t: 'community-part', part: 'name' }, { name: 'Mine' })
  await ana._append({ t: 'community-part', part: 'section', id: section, gone: true })
  await owner._appendSealed({ t: 'community-part', part: 'other' }, { other: 1 })
  await owner._appendSealed({ t: 'community-part', part: 'order' }, { order: 'x' })
  await synced(owner, ana)
  const state = await owner.state()
  t.is(state.community, 'Test')
  t.is(state.sections.length, 1)
})

test('what another app wrote as sections cannot break the list', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const id = 'a'.repeat(32)
  for (const sections of ['x', [null, 5, { id: 'short', name: 'A' }, { id, name: 7 }, { id, name: 'Fine' }, { id, name: 'Twice' }]]) {
    await owner._appendSealed({ t: 'community' }, { name: 'Test', sections })
  }
  await synced(owner, ana)
  t.alike(await names(ana), ['Twice'])
})

test('the banner reaches everyone and stays when something else changes', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const picture = (text) => ({ type: 'image/webp', data: Buffer.alloc(200000, text).toString('base64') })
  const shown = async (p, what) => {
    const id = (await p.state())[what]
    return id && (await p.picture({ id })).data
  }
  const [banner, icon] = [picture('1'), picture('2')]
  await owner.setBanner({ picture: banner })
  await owner.setIcon({ picture: icon })
  await owner.setCommunity({ name: 'Harbor Street' })
  await until(async () => (await shown(ana, 'banner')) === banner.data, 'the banner arrives')
  await until(async () => (await shown(ana, 'icon')) === icon.data, 'the icon arrives')
  await t.exception(ana.setBanner({ picture: null }))

  const { banner: id } = await ana.state()
  await owner.setBanner({ picture: null })
  await synced(owner, ana)
  t.is((await ana.state()).hasBanner, false)
  await until(() => !ana.local.pictures[id] || ana.local.pictures[id].unused, 'out of use')
  const { now } = ana
  ana.now = () => now() + 61000
  ana._changed()
  const [device, start] = id.split('/')
  await until(async () => !(await (await ana._filesOf(device)).has(+start)), 'erased')
  t.is(await shown(ana, 'icon'), icon.data)
})

test('lists what was shared in a room, without downloading it', opts, async (t) => {
  const { community, root } = await setup(t)
  const [owner, ana] = await community('ana')
  const file = (name, type) => {
    fs.writeFileSync(path.join(root, name), Buffer.alloc(100000, 7))
    return { path: path.join(root, name), name, type }
  }
  const png = file('flyer.png', 'image/png')
  const pdf = file('agenda.pdf', 'application/pdf')
  const news = await owner.createRoom({ kind: 'channel', name: 'News' })
  const other = await owner.createRoom({ kind: 'room', name: 'Other' })
  const post = await owner.send({ room: news, text: 'See https://a.example/x. And https://a.example/x.', files: [png, pdf] })
  const elsewhere = await owner.send({ room: other, text: 'https://b.example', files: [pdf] })
  await owner.createPoll({ room: news, question: 'Quiz', quiz: true, options: [{ text: 'A', correct: true, file: png }, { text: 'B' }] })
  await synced(owner, ana)
  const comment = await ana.send({ room: news, parent: post, text: '(https://c.example/y)', files: [pdf] })
  const gone = await owner.send({ room: news, text: 'https://d.example', files: [pdf] })
  await owner.remove({ id: gone })
  await synced(owner, ana)

  const list = async (p, kind) => p.shared({ room: news, kind })
  t.alike((await list(ana, 'pictures')).map((i) => [i.id, i.index, i.file.name, i.here, i.name]), [[post, 0, 'flyer.png', false, 'Owner']])
  t.alike((await list(ana, 'files')).map((i) => [i.id, i.index, i.parent, i.here]), [[comment, 0, post, true], [post, 1, null, false]])
  t.alike((await list(ana, 'links')).map((i) => i.url), ['https://c.example/y', 'https://a.example/x'])
  await ana.readImage({ id: post, index: 0 })
  t.is((await list(ana, 'pictures'))[0].here, true)

  // The same for one member, everywhere.
  const of = async (from, kind) => (await ana.shared({ from, kind })).map((i) => i.id)
  t.alike(await of(owner.me, 'files'), [elsewhere, post])
  t.alike(await of(owner.me, 'pictures'), [post])
  t.alike(await of(owner.me, 'links'), [elsewhere, post])
  t.alike(await of(ana.me, 'files'), [comment])

  // What somebody reported is gone from their lists, with its comments.
  await until(async () => (await ana.message(post)).canReport)
  await ana.report({ id: post })
  await synced(owner, ana)
  for (const kind of ['pictures', 'files', 'links']) t.alike(await list(ana, kind), [])
  t.is((await list(owner, 'files')).length, 2)
  t.alike(await of(owner.me, 'files'), [elsewhere])

  // A deleted room takes everything along.
  await owner.deleteRoom({ id: other })
  await synced(owner, ana)
  t.alike(await of(owner.me, 'files'), [])
})
