const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const test = require('brittle')
const { setup, until, synced } = require('./helpers')
const { findNote, makeNote, secretOf } = require('../lib/ended')

const opts = { timeout: 120000 }
const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }

const only = async (p) => (await p.state()).communities[0]
const at = (p) => p.get(p.entries[0].id)
const folders = (p) => fs.readdirSync(path.join(p.dir, 'communities'))
const isEnded = (p) => until(async () => (await only(p))?.status === 'ended', 'it is gone here too')

async function join(host, guest, name) {
  await guest.join({ invite: await at(host).createInvite({ label: name }), name })
  await until(async () => {
    const c = await only(guest)
    return c.status === 'ready' && !c.locked
  }, name + ' joins')
}

test('an owner who is alone can delete the community, with nobody online', opts, async (t) => {
  const { client } = await setup(t)
  let owner = await client('owner')
  const id = await owner.create({ community: 'Mistake', name: 'Owner' })
  const other = await owner.create({ community: 'Kept' })
  const invite = await owner.get(id).createInvite({ label: 'Test' })
  await t.exception(owner.leave({ id }), /Hand the community over/)
  await owner.deleteCommunity({ id })
  t.alike((await owner.state()).communities.map((c) => c.id), [other])
  t.alike(folders(owner), [other], 'erased from the disk')

  await owner.stop()
  owner = await client('owner')
  t.alike((await owner.state()).communities.map((c) => c.id), [other], 'and it stays away')
  await t.exception(owner.join({ invite }), /deleted by its owner/)
  t.alike(owner.errors, [])
})

test('members lose a deleted community, also those who were offline and only meet another member', opts, async (t) => {
  const { client, forget } = await setup(t)
  const owner = await client('owner', FAST)
  let ben = await client('ben', FAST)
  let cara = await client('cara', FAST)
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  await join(owner, cara, 'Cara')
  await synced(at(owner), at(ben), at(cara))
  await at(owner).setRole({ key: ben.account.member, role: 'admin' })
  await synced(at(owner), at(ben), at(cara))

  const [benKey, caraKey] = [ben.account.member, cara.account.member]
  const said = async (p, key) => (await p.chat({ key })).messages.map((m) => m.text)
  await until(async () => ben.chatSend({ key: caraKey, text: 'only for you' }).then(() => true), 'Ben can write')
  await until(async () => (await said(cara, benKey)).includes('only for you'), 'it arrives')
  await cara.stop()

  // Only the owner can, also with a modified app.
  await t.exception(ben.deleteCommunity({ id: ben.entries[0].id }), /Only the owner/)
  const { key, secret } = at(ben)._endKeys()
  at(ben).announceEnd(makeNote(key, secret, ben.account, Date.now()))
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.is((await only(owner)).status, 'ready', 'a note by an admin counts for nobody')
  t.is(at(owner)._notes.size, 1, 'although it arrived')
  at(ben).ended = null

  await owner.deleteCommunity({ id: owner.entries[0].id })
  t.alike((await owner.state()).communities, [])
  await isEnded(ben)
  t.is((await only(ben)).community, 'Test')
  await until(() => folders(ben).length === 0, 'erased from the disk')
  await owner.stop()

  await ben.stop()
  ben = await client('ben', FAST)
  t.is((await only(ben)).status, 'ended', 'still said after a restart')
  await ben.forget({ id: ben.entries[0].id })
  t.alike((await ben.state()).communities, [])
  t.ok(ben.account.member, 'Ben is still the same person')

  forget() // so that only Ben can tell her
  cara = await client('cara', FAST)
  await isEnded(cara)
  await until(() => folders(cara).length === 0, 'erased from the disk')
  t.alike(await said(cara, benKey), ['only for you'], 'private messages stay')
  t.alike(await said(ben, caraKey), ['only for you'])
  for (const p of [owner, ben, cara]) t.alike(p.errors, [])
})

test('an owner can hand the community over and leave, and then no longer delete it', opts, async (t) => {
  const { client } = await setup(t)
  const owner = await client('owner')
  const ben = await client('ben')
  let cara = await client('cara')
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  await join(owner, cara, 'Cara')
  await synced(at(owner), at(ben), at(cara))
  await cara.stop()

  // Made before, and heard after.
  const { key, secret } = at(owner)._endKeys()
  const stale = makeNote(key, secretOf(at(owner).base.encryptionKey), owner.account, Date.now())
  t.ok(secret)
  const heir = ben.account.member
  at(owner)._peers = () => 0
  await t.exception(owner.leave({ id: owner.entries[0].id, heir }), /Nobody else is online/)
  t.ok((await only(owner)).isOwner, 'and nothing happened')
  delete at(owner)._peers
  await owner.leave({ id: owner.entries[0].id, heir })
  t.alike((await owner.state()).communities, [])
  await until(async () => (await only(ben)).isOwner, 'Ben is the owner')
  at(ben)._heardEnd(stale)
  await new Promise((resolve) => setTimeout(resolve, 500))
  t.is((await only(ben)).status, 'ready', 'the former owner can no longer delete it')

  // Cara hears of the end before she knows that Ben is the owner.
  cara = await client('cara', { bootstrap: [{ host: '127.0.0.1', port: 1 }] })
  t.is((await only(cara)).members, undefined)
  const caras = at(cara)
  const note = (await at(ben).end()).note
  caras._heardEnd(note)
  await until(() => caras._notes.size === 1, 'the note is kept')
  t.is((await only(cara)).status, 'ready')
  await cara.stop()
  cara = await client('cara')
  await until(async () => (await at(cara)._get('member/' + ben.account.member)).role === 'owner', 'Cara catches up')
  await ben.deleteCommunity({ id: ben.entries[0].id })
  await isEnded(cara)
  for (const p of [owner, ben]) t.alike(p.errors, [])
})

test('a community is gone on all devices of the owner, but not by one that they signed out', opts, async (t) => {
  const { client } = await setup(t)
  const laptop = await client('laptop')
  const phone = await client('phone')
  await laptop.create({ community: 'Test', name: 'Owner' })
  await phone.link({ code: await at(laptop).createLinkCode() })
  await until(async () => (await only(phone))?.status === 'ready' && phone.account.chain, 'the phone is linked')
  const ben = await client('ben')
  await join(laptop, ben, 'Ben')
  const { key, secret } = at(phone)._endKeys()
  const stolen = makeNote(key, secret, phone.account, Date.now())
  const tablet = await client('tablet')
  await tablet.link({ code: await at(laptop).createLinkCode() })
  await until(async () => (await only(tablet))?.status === 'ready' && tablet.account.chain, 'the tablet is linked')

  await laptop.signOut({ install: phone.account.install })
  await until(async () => (await at(ben)._get('member/' + laptop.account.member)).signedOut.length === 1, 'Ben knows')
  at(ben)._heardEnd(stolen)
  await new Promise((resolve) => setTimeout(resolve, 500))
  t.is((await only(ben)).status, 'ready')

  await tablet.deleteCommunity({ id: tablet.entries[0].id })
  await isEnded(ben)
  await isEnded(laptop)
  t.is((await only(laptop)).own, true)
  t.is((await only(ben)).own, false)
})

test('a member who never meets anybody again can still find out', opts, async (t) => {
  const { client } = await setup(t)
  const owner = await client('owner')
  let ben = await client('ben')
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  await synced(at(owner), at(ben))
  const secret = secretOf(at(owner).base.encryptionKey)
  await ben.stop()
  await owner.deleteCommunity({ id: owner.entries[0].id })
  await until(() => findNote(owner.ended.swarm.dht, secret), 'the note is on the DHT')
  await owner.stop()

  ben = await client('ben')
  await isEnded(ben)
  await until(() => folders(ben).length === 0, 'erased from the disk')

  // The longest chain that still fits.
  const chain = Array.from({ length: 8 }, () => ({ install: '00'.repeat(32), sig: '00'.repeat(64) }))
  const { member, install } = ben.account
  const note = makeNote('00'.repeat(32), secret, { member, install, chain, sign: () => '00'.repeat(64) }, 1)
  t.ok(note.length / 2 <= 1000)
})

test('an always-on peer goes on telling members, also after a restart', opts, async (t) => {
  const { client, root, bootstrap, forget } = await setup(t)
  const owner = await client('owner')
  let ben = await client('ben')
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  const invite = await at(owner).createInvite({ label: 'Peer' })
  const run = async (line) => {
    const args = [path.join(__dirname, '../bin/peer.js'), '--storage', path.join(root, 'peer')]
    const child = spawn(process.execPath, [...args, '--bootstrap', bootstrap, '--invite', invite])
    let said = ''
    for (const out of [child.stdout, child.stderr]) out.on('data', (data) => (said += data))
    t.teardown(() => child.kill())
    await until(() => said.includes(line), line)
    return { child, exit: new Promise((resolve) => child.once('exit', resolve)) }
  }
  let peer = await run('ready in Test')
  await synced(at(owner), at(ben))
  await ben.stop()
  await owner.deleteCommunity({ id: owner.entries[0].id })
  await until(() => fs.readdirSync(path.join(root, 'peer', 'communities')).length === 0, 'the peer erases it')
  await owner.stop()
  peer.child.kill()
  await peer.exit

  peer = await run('ended in Test')
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is(peer.child.exitCode, null, 'it keeps running')
  forget()
  ben = await client('ben')
  await isEnded(ben)
  t.pass()
})

test('a note that comes before its writer is known counts once they are', opts, async (t) => {
  const { client } = await setup(t)
  const owner = await client('owner')
  const ben = await client('ben')
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  await synced(at(owner), at(ben))
  const bens = at(ben)
  const get = bens._get
  bens._get = (key) => (key === 'member/' + owner.account.member ? Promise.resolve(null) : get.call(bens, key))
  bens._heardEnd((await at(owner).end()).note)
  await new Promise((resolve) => setTimeout(resolve, 300))
  t.is(bens.ended, null)
  delete bens._get
  bens._changed()
  await isEnded(ben)
  t.alike(ben.errors, [])
})

test('a member who is online finds out soon, also if the note got lost on its way', opts, async (t) => {
  const { client } = await setup(t)
  const owner = await client('owner')
  const ben = await client('ben')
  await owner.create({ community: 'Test', name: 'Owner' })
  await join(owner, ben, 'Ben')
  await synced(at(owner), at(ben))
  at(owner).announceEnd = () => {}
  const listed = new Set()
  ben.on('update', () => listed.add(ben.entries.length))
  await owner.deleteCommunity({ id: owner.entries[0].id })
  await isEnded(ben)
  await until(() => folders(ben).length === 0, 'it is erased')
  t.alike([...listed], [1], 'the window always has something to show for it')
  t.alike([...owner.errors, ...ben.errors], [])
})

test('files that cannot be deleted yet hold nothing up, and go at the next start', opts, async (t) => {
  const { client } = await setup(t)
  let owner = await client('owner')
  const id = await owner.create({ community: 'Test', name: 'Owner' })
  const { rm } = fs.promises
  t.teardown(() => (fs.promises.rm = rm))
  let tries = 0
  fs.promises.rm = async () => {
    tries++
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  await owner.deleteCommunity({ id })
  t.ok(tries > 1, 'it tries again')
  t.alike((await owner.state()).communities, [])
  t.alike(folders(owner), [id])
  await owner.create({ community: 'Next' })
  await owner.stop()
  fs.promises.rm = rm
  owner = await client('owner')
  t.alike(folders(owner), [owner.entries[0].id])
  t.is((await only(owner)).community, 'Next')
  t.alike(owner.errors, [])
})
