const fs = require('fs')
const path = require('path')
const test = require('brittle')
const { setup, until, texts, forge, synced } = require('./helpers')
const rules = require('../lib/rules')

const opts = { timeout: 120000 }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('a linked device is the same person, with their role and history', opts, async (t) => {
  const { community, device, peer } = await setup(t)
  const [owner, ana] = await community('ana')
  await owner.setRole({ key: ana.me, role: 'mod' })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana)
  const id = await ana.send({ room, text: 'from the laptop' })

  const code = await ana.createLinkCode()
  const phone = await peer('phone')
  await phone.link({ code })
  await until(async () => (await phone.state()).status === 'ready')
  await synced(owner, ana, phone)
  t.is(phone.me, ana.me)
  const state = await phone.state()
  t.is(state.members.length, 2, 'no extra member appears')
  t.is(state.me.role, 'mod')
  t.is(state.devices.length, 2)
  t.absent(state.unsavedPhrase)

  await phone.edit({ id, text: 'edited on the phone' })
  await phone.send({ room, text: 'from the phone' })
  await synced(owner, ana, phone)
  t.alike(await texts(owner, room), ['edited on the phone', 'from the phone'])
  t.ok((await ana.messages({ room })).messages.every((m) => m.own))

  const other = await peer('other')
  await other.link({ code })
  await wait(2500)
  t.is((await other.state()).status, 'joining', 'a device code works only once')
  await t.exception(other.join({ invite: code, name: 'x' }), /linking a device/)

  await owner.removeMember({ key: ana.me })
  await until(async () => (await phone.state()).status === 'removed', 'removal covers every device')
  await until(async () => (await ana.state()).status === 'removed')
})

test('signing out a lost device cuts it off', opts, async (t) => {
  const { community, device } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const phone = await device(ana, 'phone')
  await synced(owner, ana, phone)

  await t.exception(owner.signOut({ key: phone.device }), /could not be signed out/)
  await ana.signOut({ key: phone.device })
  await until(async () => (await phone.state()).status === 'signed-out')
  await until(async () => !(await owner._meta()).rotate, 'a moderator replaces the key')
  await synced(owner, ana, phone)
  await until(async () => !(await ana.state()).locked)
  await ana.send({ room, text: 'secret' })
  await synced(owner, ana, phone)
  t.ok((await phone.messages({ room })).messages[0].locked)
  await t.exception(phone.send({ room, text: 'hi' }), /not a member/)
  await forge(phone, { t: 'sign-out', key: ana.device }).catch(() => {})
  await synced(owner, ana)
  t.is((await ana.state()).status, 'ready')
  await t.exception(ana.signOut({ key: ana.device }), /could not be signed out/, 'the last device stays')
})

test('the owner loses their only device and recovers with the phrase', opts, async (t) => {
  const { community, peer, member, ready } = await setup(t)
  let [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  for (let i = 0; i < 10; i++) await owner.send({ room, text: 'm' + i })
  const { phrase } = owner.recoveryPhrase()
  t.is(phrase.split(' ').length, 24)
  await owner.confirmPhrase()
  await t.exception(async () => owner.recoveryPhrase(), /no longer on this device/)
  await synced(owner, ana, ben)
  await owner.stop()

  // Only ordinary members are online, and there is no invite to use.
  const fresh = await peer('fresh')
  await t.exception(fresh.recover({ phrase: phrase.replace(/^\w+/, 'zebraz') }), /not a valid/)
  await fresh.recover({ phrase: ' ' + phrase.toUpperCase().replaceAll(' ', '\n') + ' ', others: true })
  await ready(fresh, 'the owner is back')
  t.is(fresh.me, owner.me)
  t.is((await fresh.state()).me.role, 'owner')
  t.is((await fresh.state()).devices.length, 1)
  await fresh.setRole({ key: ana.me, role: 'admin' })
  await fresh.send({ room, text: 'back' })
  await synced(fresh, ana, ben)
  t.is((await texts(ben, room)).length, 11)
  await ben.send({ room, text: 'hello again' })

  // Whoever has the old device gets nothing from it.
  owner = await peer('owner')
  await until(async () => (await owner.state()).status === 'signed-out')
  await until(async () => !(await fresh._meta()).rotate)
  await fresh.send({ room, text: 'secret' })
  await synced(owner, fresh, ana, ben)
  t.ok((await owner.messages({ room })).messages.at(-1).locked)
  const cara = await member(fresh, 'cara')
  await synced(fresh, ana, ben, cara)
  t.is((await texts(cara, room)).length, 13)
  for (const p of [fresh, ana, ben, cara]) t.alike(p.errors, [])
})

test('a thief with a device cannot act after a recovery', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, ana] = await community('ana')
  await synced(owner, ana)
  const { phrase } = ana.recoveryPhrase()
  const code = await ana.createLinkCode() // the thief prepares another way in
  await synced(owner, ana)
  const fresh = await peer('fresh')
  await fresh.recover({ phrase, others: true })
  await ready(fresh, 'recovered')
  await until(async () => (await ana.state()).status === 'signed-out')
  const second = await peer('second')
  await second.link({ code })
  await wait(2500)
  t.is((await second.state()).status, 'joining', 'codes made earlier are cancelled')
  t.is((await fresh.state()).devices.length, 1)
})

test('nobody can add a device to someone else, or revive a removed person', opts, async (t) => {
  const { community, peer } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  await synced(owner, ana, ben)
  const { phrase } = ben.recoveryPhrase()
  const epoch = (await owner._meta()).epoch
  const label = { epoch, box: 'AAAA' }
  const { install } = ana.account
  const base = { member: owner.me, key: 'ab'.repeat(32), install, boxKey: ana.device, files: ana.device }
  const crypto = require('hypercore-crypto')
  const own = crypto.keyPair()
  const sign = (op) => ({
    ...op,
    label,
    grants: {},
    ts: 1,
    sig: crypto.sign(rules.devicePayload(op), own.secretKey).toString('hex'),
    proof: ana.account.sign(rules.devicePayload(op))
  })
  const id = 'cd'.repeat(32)
  await forge(ana, { t: 'link-code', id, publicKey: own.publicKey.toString('hex') })
  await forge(ana, sign({ t: 'link', invite: id, ...base }))
  await forge(ana, sign({ t: 'recover', ...base, others: true }))
  await forge(ana, { t: 'offer', key: owner.device, box: 'AAAA' })
  await forge(ana, { t: 'sign-out', key: owner.device })
  await forge(ana, { t: 'settle' })
  await forge(ana, { t: 'retire', key: owner.device })
  await synced(owner, ana, ben)
  t.is((await owner.state()).devices.length, 1)
  t.is((await owner._list('offer/')).length, 0)
  t.ok(owner.base.isIndexer)

  // The same, but allowed, to show that only the signature and the code were in the way.
  const allowed = { ...base, member: ana.me }
  await forge(ana, sign({ t: 'link', invite: id, ...allowed }))
  await synced(owner, ana, ben)
  t.is((await ana.state()).devices.length, 2)

  await owner.removeMember({ key: ben.me })
  const again = await peer('again')
  await again.recover({ phrase })
  await wait(2500)
  t.is((await again.state()).status, 'joining', 'a removed person cannot recover')
})

test('several owner devices, going on and offline', opts, async (t) => {
  const { community, device, peer } = await setup(t)
  let [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  let phone = await device(owner, 'phone')
  await synced(owner, ana, phone)
  await owner.stop()
  for (let i = 0; i < 10; i++) await [phone, ana][i % 2].send({ room, text: 'p' + i })
  await wait(1000)
  t.absent(phone.base.isIndexer, 'it leaves the job alone while the first device still belongs')
  await synced(phone, ana)
  await phone.stop()
  owner = await peer('owner')
  await owner.send({ room, text: 'laptop' })
  await synced(owner, ana)
  phone = await peer('phone')
  await synced(owner, ana, phone)
  await owner.signOut({ key: owner.device })
  await ana.send({ room, text: 'end' })
  await synced(ana, phone)
  t.is((await texts(phone, room)).length, 12)
  for (const p of [ana, phone]) t.alike(p.errors, [])
})

test('recovery, then a transfer, then newcomers, with everyone still writing', opts, async (t) => {
  const { community, peer, member, ready } = await setup(t)
  let [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  let sent = 0
  const chat = async (...peers) => {
    for (let i = 0; i < 12; i++) await peers[i % peers.length].send({ room, text: 'm' + sent++ })
  }

  const { phrase } = owner.recoveryPhrase()
  await chat(owner, ana, ben)
  await synced(owner, ana, ben)
  await owner.stop()
  const second = await peer('second')
  await second.recover({ phrase, others: true })
  await ready(second, 'recovered')
  await chat(ana, ben)
  await second.transferOwnership({ key: ana.me })
  await chat(second, ben)
  await chat(ana, second, ben)
  await synced(ana, ben, second)

  const late = []
  for (let i = 0; i < 6; i++) late.push(await member(ana, 'late' + i))
  await chat(...late)
  await ana.stop()
  ana = await peer('ana')
  await synced(ana, ben, second, ...late)
  t.is((await ana.messages({ room, limit: 100 })).messages.length, sent)
  for (const p of [ana, ben, second, ...late]) t.alike(p.errors, [])
})

test('a community from an earlier version is reported, not opened', async (t) => {
  const { peer, community } = await setup(t)
  const [owner] = await community()
  await owner.stop()

  const file = path.join(owner.dir, 'local.json')
  const { format, ...earlier } = JSON.parse(fs.readFileSync(file, 'utf8'))
  t.ok(format, 'the format is recorded')
  fs.writeFileSync(file, JSON.stringify(earlier))

  const again = await peer('owner')
  t.is((await again.state()).status, 'outdated')
})

test('the device that a recovery signs out can let its replacement in', opts, async (t) => {
  const { peer, community } = await setup(t)
  const [owner, ana] = await community('ana')
  const { phrase } = await ana.recoveryPhrase()
  await owner.stop()

  const fresh = await peer('fresh')
  await fresh.recover({ phrase, others: true })
  await until(async () => (await fresh.state()).status === 'ready', 'the new device is in')
  await until(async () => (await ana.state()).status === 'signed-out', 'the old device is out')
})
