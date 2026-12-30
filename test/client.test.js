const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const test = require('brittle')
const crypto = require('hypercore-crypto')
const { setup, until, texts, forge, synced } = require('./helpers')
const Community = require('../lib/community')
const identity = require('../lib/identity')
const rules = require('../lib/rules')

const opts = { timeout: 120000 }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Waits until a device is in a community with this name, and returns its id there.
const inside = (client, name) =>
  until(async () => {
    const found = (await client.state()).communities.find((c) => c.community === name)
    return found && found.status === 'ready' && !found.locked && found.id
  }, 'being in ' + name)

const names = async (client) =>
  (await client.state()).communities.filter((c) => c.status === 'ready').map((c) => c.community).sort()

const statusOf = async (client, id) =>
  ((await client.state()).communities.find((c) => c.id === id) || {}).status

const inviteTo = async (client, name) => client.get(await inside(client, name)).createInvite({ label: 'Test' })

// Lets a client into a community, and returns its id there.
async function enter(host, guest, community, name) {
  await guest.join({ invite: await inviteTo(host, community), name })
  return inside(guest, community)
}

test('one person in several communities, with one name and separate roles', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  t.alike((await ana.state()).communities, [])
  await t.exception(ana.create({ community: 'Books' }), /Enter your name/)
  const books = await ana.create({ community: 'Books', name: 'Ana' })
  const chess = await ana.create({ community: 'Chess' })
  t.not(books, chess)
  t.alike(await names(ana), ['Books', 'Chess'])

  await ben.create({ community: 'Garden', name: 'Ben' })
  const benBooks = await enter(ana, ben, 'Books')
  const benChess = await enter(ana, ben, 'Chess')
  await ana.get(books).setRole({ key: ben.account.member, role: 'admin' })
  await synced(ana.get(books), ben.get(benBooks))
  const roles = Object.fromEntries((await ben.state()).communities.map((c) => [c.community, c.me.role]))
  t.alike(roles, { Books: 'admin', Chess: 'user', Garden: 'owner' })
  t.is(ben.get(benBooks).me, ben.get(benChess).me, 'the same person in both')
  await t.exception(ben.join({ invite: await inviteTo(ana, 'Books') }), /already in/)

  // What is posted in one stays there.
  const room = await ana.get(books).createRoom({ kind: 'room', name: 'General' })
  await ana.get(books).send({ room, text: 'hello' })
  await synced(ana.get(books), ben.get(benBooks))
  const state = await ben.state({ selected: benChess })
  const at = (id) => state.communities.find((c) => c.id === id)
  t.is(at(benBooks).rooms[0].unread, 1)
  t.is(at(benChess).rooms.length, 0)
  t.is(at(benChess).members.length, 2)
  t.absent(at(benBooks).members, 'only the selected community comes with its members')

  // A new name reaches every community.
  await ben.setProfile({ name: 'Benjamin' })
  for (const id of [books, chess]) {
    await until(async () => {
      const { members } = await ana.get(id).state()
      return members.some((m) => m.name === 'Benjamin')
    }, 'the new name arrives')
  }

  // Being removed from one leaves the others alone.
  await ana.get(books).removeMember({ key: ben.account.member })
  await until(async () => (await statusOf(ben, benBooks)) === 'removed')
  t.alike(await names(ben), ['Chess', 'Garden'])
  await ben.forget({ id: benBooks })
  t.absent(fs.existsSync(path.join(ben.dir, 'communities', benBooks)), 'its storage is erased')

  // The ban holds, also after erasing the community, but only there.
  await ben.join({ invite: await inviteTo(ana, 'Books') })
  await until(async () => (await ben.state()).communities.some((c) => c.status === 'refused'), 'the ban holds')
  await ana.get(books).unban({ key: ben.account.member })

  // They come back as the same person, but with nothing of the old role.
  const again = await enter(ana, ben, 'Books')
  t.is(ben.get(again).me, ben.account.member)
  t.is((await ben.get(again).state()).me.role, 'user')
  t.alike(await texts(ben.get(again), room), ['hello'])
  await ben.get(again).send({ room, text: 'back' })
  await synced(ana.get(books), ben.get(again))
  t.alike(await texts(ana.get(books), room), ['hello', 'back'])

  // Leaving and restarting.
  await ben.leave({ id: benChess })
  await ben.stop()
  const later = await client('ben')
  await inside(later, 'Books')
  t.alike(await names(later), ['Books', 'Garden'])
  t.is((await later.state()).name, 'Benjamin')
  for (const p of [ana, ben, later]) t.alike(p.errors, [])
})

test('linking a device brings every community, now and later', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  const books = await ana.create({ community: 'Books', name: 'Ana' })
  await ana.create({ community: 'Chess' })
  await ben.create({ community: 'Garden', name: 'Ben' })

  const phone = await client('phone')
  await phone.link({ code: await ana.get(books).createLinkCode() })
  await inside(phone, 'Books')
  await inside(phone, 'Chess')
  t.is(phone.account.member, ana.account.member)
  t.is((await phone.state()).name, 'Ana')
  t.absent((await phone.state()).unsavedPhrase)
  t.is((await phone.state()).devices.length, 2)

  // What either device joins or creates later follows.
  await enter(ben, ana, 'Garden')
  await inside(phone, 'Garden')
  await until(() => phone.account.chain, 'the phone is vouched for')
  await phone.create({ community: 'Phone' })
  await inside(ana, 'Phone')
  await ben.get(await inside(ben, 'Garden')).setRole({ key: ana.account.member, role: 'mod' })
  const third = await client('third')
  await third.link({ code: await phone.get(await inside(phone, 'Phone')).createLinkCode() })
  for (const name of ['Books', 'Chess', 'Garden', 'Phone']) await inside(third, name)
  await until(() => third.account.chain, 'the third device is vouched for')
  await until(async () => {
    const garden = (await third.state()).communities.find((c) => c.community === 'Garden')
    return garden.me.role === 'mod'
  })
  await third.create({ community: 'Third' })
  await inside(ana, 'Third')
  await phone.setProfile({ name: 'Ana Ruiz' })
  await until(async () => (await ana.state()).name === 'Ana Ruiz', 'the name follows')
  await until(async () => (await third.state()).name === 'Ana Ruiz')

  // Nothing keeps being written once all are in step.
  await inside(phone, 'Third')
  const all = ana.entries.map((e) => e.community)
  await wait(2000)
  const before = all.map((c) => c.base.view.version)
  await wait(2500)
  t.alike(all.map((c) => c.base.view.version), before, 'it settles')
  for (const c of all) t.is((await c._list('invite/')).filter((i) => i.for).length, 0, 'no codes are left')

  // Nor is one that a device made while another one let the third device in.
  const last = ana.get(books)
  const codes = async () => (await last._list('invite/')).filter((i) => i.for).length
  await last._newLinkCode(third.account.install)
  t.is(await codes(), 1)
  await until(async () => (await codes()) === 0, 'it is revoked')

  // Signing a device out covers all communities, and nothing brings it back.
  await ana.signOut({ install: phone.account.install })
  await until(async () => (await phone.state()).communities.every((c) => c.status === 'signed-out'))
  await wait(1500)
  t.is((await ana.state()).devices.length, 2)
  t.is((await phone.state()).communities.length, 5)
  for (const { id } of (await phone.state()).communities) await phone.forget({ id })
  t.is(phone.account.member, null, 'the phone belongs to nobody now')

  // Leaving on one device leaves on all.
  const garden = await inside(ana, 'Garden')
  const other = await inside(third, 'Garden')
  await ana.leave({ id: garden })
  await until(async () => (await statusOf(third, other)) === 'left')
  await third.forget({ id: other })
  await wait(1000)
  t.absent((await names(third)).includes('Garden'))
  await third.signOut({ install: third.account.install })
  t.alike((await third.state()).communities, [])
  t.is((await ana.state()).devices.length, 1)
  for (const p of [ana, ben, phone, third]) t.alike(p.errors, [])
})

test('a recovery phrase brings back every community', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  const cara = await client('cara')
  await ben.create({ community: 'Books', name: 'Ben' })
  await cara.create({ community: 'Chess', name: 'Cara' })
  await cara.create({ community: 'Garden' })
  const books = await enter(ben, ana, 'Books', 'Ana')
  const { phrase } = await ana.recoveryPhrase()
  await ana.confirmPhrase()
  await t.exception(ana.recoveryPhrase(), /no longer on this device/)
  t.is((await ana.state()).home, 'Books')
  // Both joined after the phrase was saved and erased.
  await enter(cara, ana, 'Chess')
  await enter(cara, ana, 'Garden')
  const lists = async () => {
    for (const { community } of ana.entries) {
      if (!community.local.directory || JSON.parse(community.local.directory).length !== 3) return false
    }
    return true
  }
  await until(lists, 'the lists are written')
  const benBooks = ben.get(await inside(ben, 'Books'))
  await synced(ana.get(books), benBooks)
  await synced(ana.get(await inside(ana, 'Chess')), cara.get(await inside(cara, 'Chess')))
  await synced(ana.get(await inside(ana, 'Garden')), cara.get(await inside(cara, 'Garden')))
  await ana.stop()

  const fresh = await client('fresh')
  await fresh.recover({ phrase, others: true })
  for (const name of ['Books', 'Chess', 'Garden']) await inside(fresh, name)
  t.is(fresh.account.member, ana.account.member)
  await until(async () => (await fresh.state()).name === 'Ana')
  t.is((await fresh.state()).devices.length, 1)
  t.absent((await fresh.state()).unsavedPhrase)
  const old = await client('ana')
  await until(async () => (await old.state()).communities.every((c) => c.status === 'signed-out'))
  await old.stop()

  // The phrase leads to a community that they were removed from since. It still opens the list.
  await benBooks.removeMember({ key: ana.account.member })
  await fresh.stop()
  const second = await client('second')
  await second.recover({ phrase, others: true })
  await inside(second, 'Chess')
  await inside(second, 'Garden')
  await until(async () => (await second.state()).communities.some((c) => c.status === 'not-member'))
  await second.stop()

  // Nobody in that community is online. An invite to another one leads there instead.
  await ben.stop()
  const third = await client('third')
  await third.recover({ phrase, others: true, invite: await inviteTo(cara, 'Chess') })
  await inside(third, 'Chess')
  await inside(third, 'Garden')
  for (const p of [ana, cara, fresh, second, third]) t.alike(p.errors, [])
})

test('members keep a phrase working after the network forgot where it leads', opts, async (t) => {
  const { client, forget } = await setup(t)
  const ana = await client('ana')
  let ben = await client('ben')
  await ben.create({ community: 'Books', name: 'Ben' })
  const books = await enter(ben, ana, 'Books', 'Ana')
  const { phrase } = await ana.recoveryPhrase()
  t.is(phrase.split(' ').length, 12)
  await ana.confirmPhrase()
  const { pointer, member } = ana.account.data
  t.ok(pointer, 'the pointer outlasts the phrase')
  const at = ben.get(await inside(ben, 'Books'))
  await until(() => at._published.has(member), 'Ben keeps the pointer')

  // Whoever has a device but not the phrase cannot lead it astray.
  const { locator, ...signed } = pointer
  await forge(ana.get(books), { t: 'pointer', ...signed, seq: signed.seq + 1 })
  await forge(ana.get(books), { t: 'pointer', ...signed, seq: signed.seq + 1, sig: null, value: {} })
  await synced(ana.get(books), at)
  t.alike(await at._get(rules.keys.pointer(member)), signed)
  await ana.stop()

  await ben.stop()
  forget()
  const fresh = await client('fresh')
  const recovering = fresh.recover({ phrase, others: true })
  await wait(1500)
  ben = await client('ben')
  await recovering
  await inside(fresh, 'Books')
  t.is(fresh.account.member, member)
  await t.exception((await client('other')).recover({ phrase: identity.toPhrase(identity.newSecret()) }), /Nothing was found/)
  for (const p of [ana, ben, fresh]) t.alike(p.errors, [])
})

test('nobody can pass for someone else in a community of their own', opts, async (t) => {
  const { client, peer } = await setup(t)
  const ana = await client('ana')
  await ana.create({ community: 'Books', name: 'Ana' })
  const { member, chain } = ana.account

  // A modified app claims to be Ana, with the chain that it saw in a shared community.
  const thief = await peer('thief')
  await thief.account.start('Thief')
  const own = thief.account.data.member
  Object.assign(thief.account.data, { member, chain })
  await thief.create({ community: 'Trap', name: 'Ana' })
  t.is(await thief._meta(), null, 'the community does not come into being')

  t.ok(rules.chainOk(chain, member, ana.account.install))
  t.absent(rules.chainOk(chain, member, thief.account.install))
  t.absent(rules.chainOk(chain, own, ana.account.install))
  t.absent(rules.chainOk([], member, member))
  const pair = crypto.keyPair()
  const install = pair.publicKey.toString('hex')
  const sig = crypto.sign(rules.installPayload(member, install), pair.secretKey).toString('hex')
  t.absent(rules.chainOk([{ install, sig }], member, install), 'nobody can vouch for themselves')

  const books = await inviteTo(ana, 'Books')
  const guest = await peer('guest')
  await guest.account.start('Guest')
  Object.assign(guest.account.data, { member, chain })
  await guest.join({ invite: books, name: 'Ana' })
  const other = await peer('other')
  await other.account.start('Other')
  const pretend = crypto.keyPair().publicKey.toString('hex')
  other.account.data.member = pretend
  await other.join({ invite: books, name: 'Other' })
  await wait(3000)
  t.is((await guest.state()).status, 'refused')
  t.is((await other.state()).status, 'refused')
  t.is((await ana.get(await inside(ana, 'Books')).state()).members.length, 1)
})

test('a member who lets someone in cannot choose their name elsewhere', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  await ana.create({ community: 'Books', name: 'Ana' })
  await ben.create({ community: 'Chess', name: 'Ben' })
  const chess = ben.get(await inside(ben, 'Chess'))
  const append = chess._append.bind(chess)
  chess._append = async (op) => {
    if (op.t === 'join') {
      const { epoch } = await chess._meta()
      const sealed = require('../lib/crypto').seal({ name: 'Fool' }, await chess._key(epoch))
      op = { ...op, profile: { epoch, box: sealed, ts: Date.now() * 2 } }
    }
    return append(op)
  }
  await enter(ben, ana, 'Chess')
  await until(async () => (await chess.state()).members.some((m) => m.name === 'Ana'))
  t.is((await ana.state()).name, 'Ana')
})

test('a community that cannot be opened leaves the others alone', opts, async (t) => {
  const { client } = await setup(t)
  let ana = await client('ana')
  const books = await ana.create({ community: 'Books', name: 'Ana' })
  const chess = await ana.create({ community: 'Chess' })
  const garden = await ana.create({ community: 'Garden' })
  await ana.stop()
  const file = (id) => path.join(ana.dir, 'communities', id, 'local.json')
  fs.writeFileSync(file(chess), '{ broken')
  const { format, ...earlier } = JSON.parse(fs.readFileSync(file(garden), 'utf8'))
  fs.writeFileSync(file(garden), JSON.stringify(earlier))

  ana = await client('ana')
  t.is(await statusOf(ana, books), 'ready')
  t.is(await statusOf(ana, chess), 'failed')
  t.is(await statusOf(ana, garden), 'outdated')
  await ana.forget({ id: chess })
  await ana.forget({ id: garden })
  t.is((await ana.state()).communities.length, 1)
  await t.exception(ana.forget({ id: books }), /Leave the community first/)

  // A crash of one is repaired without the others noticing.
  ana.get(books).emit('crash', new Error('test'))
  await inside(ana, 'Books')
})

test('a device has one person', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const ben = await client('ben')
  const books = await ana.create({ community: 'Books', name: 'Ana' })
  const chess = await ben.create({ community: 'Chess', name: 'Ben' })
  const code = await ana.get(books).createLinkCode()
  await t.exception(ben.link({ code }), /somebody else/)
  const { phrase } = await ana.recoveryPhrase()
  await t.exception(ben.recover({ phrase }), /somebody else/)
  await t.exception(ana.link({ code }), /already on this device/)
  await t.exception(ana.leave({ id: books }), /Hand the community over/)
  t.is(await statusOf(ben, chess), 'ready')

  // Giving up on a link leaves the device free for someone new.
  const phone = await client('phone')
  await ana.stop()
  const id = await phone.link({ code })
  t.is(await statusOf(phone, id), 'joining')
  await t.exception(phone.create({ community: 'Mine', name: 'x' }), /still being linked/)
  await phone.forget({ id })
  await phone.create({ community: 'Mine', name: 'Phil' })
  t.not(phone.account.member, ana.account.member)
  t.exception(() => Community.parseLink('link.x.y'), /not valid/)
})

test('one always-on peer serves several communities', opts, async (t) => {
  const { client, root, bootstrap } = await setup(t)
  const ana = await client('ana')
  await ana.create({ community: 'Books', name: 'Ana' })
  await ana.create({ community: 'Chess' })
  const books = ana.get(await inside(ana, 'Books'))
  const room = await books.createRoom({ kind: 'room', name: 'General' })
  const invites = [await inviteTo(ana, 'Books'), await inviteTo(ana, 'Chess')]

  // Runs the peer until it is in this many communities, and returns how to stop it.
  const run = async (...codes) => {
    const args = [path.join(__dirname, '../bin/peer.js'), '--storage', path.join(root, 'peer')]
    args.push('--bootstrap', bootstrap, ...codes.flatMap((code) => ['--invite', code]))
    const child = spawn(process.execPath, args)
    const exit = new Promise((resolve) => child.once('exit', resolve))
    t.teardown(() => child.kill(), { order: -Infinity })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    return { exit, out: () => out, stop: () => (child.kill(), exit) }
  }
  const first = await run(invites[0])
  await until(() => first.out().includes('ready in Books'))
  await first.stop()
  const peer = await run(...invites)
  await until(() => peer.out().includes('ready in Books') && peer.out().includes('ready in Chess'), 'both')
  t.is((await books.state()).members.length, 2, 'the first invite is not used twice')
  await books.send({ room, text: 'while others sleep' })
  // `_isSent` is always true for the owner, who settles the history alone. Look at what the peer has.
  const { local } = books.base
  await until(() => local.peers.some((p) => p.remoteContiguousLength >= local.length), 'the peer has it')
  await ana.stop()

  const ben = await client('ben')
  await ben.join({ invite: invites[0], name: 'Ben' })
  const id = await inside(ben, 'Books')
  await ben.join({ invite: invites[1] })
  await inside(ben, 'Chess')
  await until(async () => (await texts(ben.get(id), room)).join() === 'while others sleep')
  await peer.stop()
})

test('a banned person cannot rejoin from the same open app, with an old or a new code', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  const david = await client('david')
  const books = ana.get(await ana.create({ community: 'Books', name: 'Ana' }))
  const old = await books.createInvite({ label: 'Test' })
  await david.join({ invite: old, name: 'David' })
  const first = await inside(david, 'Books')
  const { member } = david.account
  const room = await books.createRoom({ kind: 'room', name: 'General' })
  await synced(books, david.get(first))
  await david.get(first).send({ room, text: 'hello' })
  await synced(books, david.get(first))
  await books.removeMember({ key: member, posts: true })
  await until(async () => (await statusOf(david, first)) === 'removed')
  const fresh = await books.createInvite({ label: 'Test' })
  t.is((await books.state()).invites.length, 2, 'the code from before the ban still exists')

  const refused = async (id) => (await statusOf(david, id)) === 'refused'
  const alone = async (what) => {
    const { members, bans } = await books.state()
    t.alike([members.map((m) => m.name), bans.map((m) => m.key)], [['Ana'], [member]], what)
  }
  // Straight from the "You were removed" screen, with the new code.
  let id = await david.join({ invite: fresh })
  await until(() => refused(id), 'refused with a new code')
  await alone('new code')
  // Then after erasing the community, which leaves none, with either code.
  await david.forget({ id })
  t.is(david.account.member, member, 'erasing it keeps the identity')
  id = await david.join({ invite: fresh, name: 'David' })
  await until(() => refused(id), 'refused after erasing')
  await alone('new code after erasing')
  await david.forget({ id })
  id = await david.join({ invite: old, name: 'David' })
  await until(() => refused(id), 'refused with the old code')
  await alone('old code')
  for (const p of [ana, david]) t.alike(p.errors, [])
})

test('someone banned right after joining stays banned', opts, async (t) => {
  const { client } = await setup(t)
  const ana = await client('ana')
  // Never reaches its background work, as when the ban comes at once.
  const david = await client('david', { syncDelay: 1e6 })
  const books = ana.get(await ana.create({ community: 'Books', name: 'Ana' }))
  const code = await books.createInvite({ label: 'Website' })
  let id = await david.join({ invite: code, name: 'David' })
  await until(async () => (await statusOf(david, id)) === 'ready')
  const { member } = david.account
  await books.removeMember({ key: member })
  await until(async () => (await statusOf(david, id)) === 'removed')
  await david.forget({ id })
  t.is(david.account.member, member, 'erasing the community keeps the identity')
  id = await david.join({ invite: code, name: 'David' })
  await until(async () => (await statusOf(david, id)) === 'refused')
  t.is((await books.state()).members.length, 1)
})
