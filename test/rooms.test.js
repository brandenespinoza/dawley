const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, synced } = require('./helpers')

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

  await owner.moveSection({ id: neighbors, by: -1 })
  await owner.moveSection({ id: neighbors, by: -1 }) // it is the first already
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
