const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, synced } = require('./helpers')
const { LEVEL, THEMES, keys } = require('../lib/rules')

const opts = { timeout: 120000 }
const list = async (p) => (await p.state()).rooms.sort((a, b) => a.place - b.place).map((r) => r.name).join(' ')

test('admins and the owner put rooms and channels in order', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, mod] = await community('ana', 'mod')
  const all = [owner, ana, mod]
  await owner.setRole({ key: ana.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  const same = async (expected) => {
    await synced(...all)
    for (const p of all) t.is(await list(p), expected)
  }
  const make = (name, kind = 'room') => owner.createRoom({ kind, name })
  const [a, b, news] = [await make('A'), await make('B'), await make('News', 'channel')]
  await owner.send({ room: a, text: 'Hi' })
  await same('A B News') // what is new comes last, and messages move nothing

  await ana.moveRoom({ id: news, before: b })
  await same('A News B')
  await make('C')
  await owner.moveRoom({ id: a })
  await same('News B C A')
  await owner.moveRoom({ id: a, before: a })
  await owner.moveRoom({ id: b, before: 'c'.repeat(32) }) // that one was deleted meanwhile
  await same('News C A B')

  await t.exception(mod.moveRoom({ id: a }))
  await t.exception(owner.moveRoom({ id: 'c'.repeat(32) }))
  await owner.deleteRoom({ id: a })
  await make('D', 'channel')
  await same('News C B D')
  for (const p of all) t.alike(p.errors, [])
})

test('admins who change the community at once do not undo each other', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const all = [owner, ana, ben]
  for (const p of [ana, ben]) await owner.setRole({ key: p.me, role: 'admin' })
  await until(async () => (await owner._meta()).level === LEVEL, 'the new rules apply')
  const [a] = [await owner.createRoom({ kind: 'room', name: 'A' }), await owner.createRoom({ kind: 'room', name: 'B' })]
  await synced(...all)
  const picture = { type: 'image/webp', data: Buffer.alloc(2000, '1').toString('base64') }

  await ana.swarm.suspend()
  await ana.setCommunity({ name: 'Harbor Street' })
  await ana.createRoom({ kind: 'room', name: 'C' })
  await ben.setIcon({ picture })
  await ben.setBanner({ picture })
  await ben.setTheme({ theme: 'iris' })
  await ben.moveRoom({ id: a })
  await ana.swarm.resume()
  await synced(...all)
  for (const p of all) {
    const state = await p.state()
    t.is(state.community, 'Harbor Street')
    t.is(state.theme, 'iris')
    t.ok(state.hasIcon && state.hasBanner)
    t.is(await list(p), 'B A C')
    t.alike(p.errors, [])
  }
})

test('the community can be changed before it has the new rules', opts, async (t) => {
  const { peer, member } = await setup(t)
  const owner = await peer('owner', { level: 2 })
  await owner.create({ community: 'Test', name: 'Owner' })
  const ana = await member(owner, 'ana')
  await owner.setRole({ key: ana.me, role: 'admin' })
  await until(async () => (await owner._meta()).level === 2)
  const [a, b] = [await owner.createRoom({ kind: 'room', name: 'A' }), await owner.createRoom({ kind: 'room', name: 'B' })]
  await synced(owner, ana)
  await ana.moveRoom({ id: b, before: a })
  await ana.setCommunity({ name: 'Harbor Street' })
  await synced(owner, ana)
  for (const p of [owner, ana]) {
    t.is(await list(p), 'B A')
    t.is((await p.state()).community, 'Harbor Street')
  }

  // And then the owner updates.
  await owner.stop()
  const updated = await peer('owner')
  await until(async () => (await ana._meta()).level === LEVEL, 'the new rules apply')
  t.is(await list(updated), 'B A')
  await updated.moveRoom({ id: b })
  await synced(updated, ana)
  t.is(await list(ana), 'A B')
  t.is((await ana.state()).community, 'Harbor Street')
})

test('only admins change parts of the community', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await until(async () => (await ana._meta()).level === LEVEL, 'the new rules apply')
  await owner.createRoom({ kind: 'room', name: 'A' })
  // Sections come from versions before 0.4.2.
  const id = 'a'.repeat(32)
  const section = { t: 'community-part', part: 'section', id }
  await owner._appendSealed(section, { name: 'One' })
  await synced(owner, ana)
  await ana._appendSealed({ t: 'community-part', part: 'name' }, { name: 'Mine' })
  await ana._append({ ...section, gone: true })
  await owner._appendSealed({ t: 'community-part', part: 'other' }, { other: 1 })
  await owner._appendSealed({ t: 'community-part', part: 'order' }, { order: 'x', rooms: [null, 5, 'x'] })
  await synced(owner, ana)
  t.is((await owner.state()).community, 'Test')
  t.is(await list(ana), 'A')
  const stored = () => ana._get(keys.section(id))
  t.is((await stored()).gone, undefined)

  // One that was deleted stays deleted, also if someone else renames it at the same time.
  await owner._append({ ...section, gone: true })
  await owner._appendSealed(section, { name: 'Back' })
  await synced(owner, ana)
  t.is((await stored()).gone, true)
})

test('sections from earlier versions stay as they are for those who still have one', opts, async (t) => {
  const { community } = await setup(t)
  const [owner] = await community()
  await until(async () => (await owner._meta()).level === LEVEL, 'the new rules apply')
  const [one, two] = ['a', 'b'].map((c) => c.repeat(32))
  const [a, b] = [await owner.createRoom({ kind: 'room', name: 'A' }), await owner.createRoom({ kind: 'channel', name: 'B' })]
  await owner._appendSealed({ t: 'community-part', part: 'order' }, { order: [two, one] })
  await owner._appendSealed({ t: 'room-edit', id: a, ts: owner.now() }, { name: 'A', about: '', section: one })
  t.is(await list(owner), 'A B')
  await owner.editRoom({ id: a, name: 'Lobby' })
  await owner.moveRoom({ id: b, before: a })
  t.is(await list(owner), 'B Lobby')
  t.is((await owner._open(await owner._get(keys.room(a)))).section, one)
  t.alike((await owner._open(await owner._get(keys.info('order')))).order, [two, one])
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
  const news = await owner.createRoom({ kind: 'room', name: 'News' })
  const other = await owner.createRoom({ kind: 'room', name: 'Other' })
  const post = await owner.send({ room: news, text: 'See https://a.example/x. And https://a.example/x.', files: [png, pdf] })
  const elsewhere = await owner.send({ room: other, text: 'https://b.example', files: [pdf] })
  await owner.createPoll({ room: news, question: 'Quiz', quiz: true, options: [{ text: 'A', correct: true, file: png }, { text: 'B' }] })
  await synced(owner, ana)
  const own = await ana.send({ room: news, text: '(https://c.example/y)', files: [pdf] })
  const gone = await owner.send({ room: news, text: 'https://d.example', files: [pdf] })
  await owner.remove({ id: gone })
  await synced(owner, ana)

  const list = async (p, kind) => p.shared({ room: news, kind })
  t.alike((await list(ana, 'pictures')).map((i) => [i.id, i.index, i.file.name, i.here, i.name]), [[post, 0, 'flyer.png', false, 'Owner']])
  t.alike((await list(ana, 'files')).map((i) => [i.id, i.index, i.here]), [[own, 0, true], [post, 1, false]])
  t.alike((await list(ana, 'links')).map((i) => i.url), ['https://c.example/y', 'https://a.example/x'])
  await ana.readImage({ id: post, index: 0 })
  t.is((await list(ana, 'pictures'))[0].here, true)

  // The same for one member, everywhere.
  const of = async (from, kind) => (await ana.shared({ from, kind })).map((i) => i.id)
  t.alike(await of(owner.me, 'files'), [elsewhere, post])
  t.alike(await of(owner.me, 'pictures'), [post])
  t.alike(await of(owner.me, 'links'), [elsewhere, post])
  t.alike(await of(ana.me, 'files'), [own])

  // What somebody reported is gone from their lists.
  await until(async () => (await ana.message(post)).canReport)
  await ana.report({ id: post })
  await synced(owner, ana)
  t.alike((await list(ana, 'files')).map((i) => i.id), [own])
  t.alike(await list(ana, 'pictures'), [])
  t.is((await list(owner, 'files')).length, 2)
  t.alike(await of(owner.me, 'files'), [elsewhere])

  // A deleted room takes everything along.
  await owner.deleteRoom({ id: other })
  await synced(owner, ana)
  t.alike(await of(owner.me, 'files'), [])
})

test('the theme can be chosen once the community has the rules for it', opts, async (t) => {
  const { peer } = await setup(t)
  const before = { level: THEMES - 1 }
  let owner = await peer('owner', before)
  await owner.create({ community: 'Test', name: 'Owner' })
  const old = await owner.state()
  t.is(old.theme, null)
  t.is(old.canTheme, false)
  await t.exception(owner.setTheme({ theme: 'pine' }), /update/)
  // What an app does that does not check this.
  await owner._appendSealed({ t: 'community-part', part: 'theme' }, { theme: 'pine' })
  t.is((await owner.state()).theme, null, 'it has no effect')
  await owner.stop()
  owner = await peer('owner')
  await until(async () => (await owner.state()).canTheme, 'the new rules apply')
  t.is((await owner.state()).theme, null, 'also not later')
  await owner.setTheme({ theme: 'pine' })
  t.is((await owner.state()).theme, 'pine')
  t.alike(owner.errors, [])
})

test('the owner and admins choose the theme for everybody', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await owner.setRole({ key: ana.me, role: 'admin' })
  await until(async () => (await ana.state()).canTheme, 'an admin can')
  t.is((await ben.state()).canTheme, false)
  await ana.setTheme({ theme: 'sky' })
  await synced(owner, ana, ben)
  await t.exception(ben.setTheme({ theme: 'plum' }))
  await ben._appendSealed({ t: 'community-part', part: 'theme' }, { theme: 'plum' })
  for (const theme of [null, 7, '', 'No Theme', 'x'.repeat(40)]) await t.exception(ana.setTheme({ theme }))
  await synced(owner, ana, ben)
  for (const p of [owner, ana, ben]) t.is((await p.state()).theme, 'sky')

  // Two at once: both end up with the same one.
  await ana.swarm.suspend()
  await ana.setTheme({ theme: 'clay' })
  await owner.setTheme({ theme: 'plum' })
  await ana.swarm.resume()
  await synced(owner, ana, ben)
  const last = (await owner.state()).theme
  t.ok(['clay', 'plum'].includes(last))
  for (const p of [ana, ben]) t.is((await p.state()).theme, last)
  for (const p of [owner, ana, ben]) t.alike(p.errors, [])
})
