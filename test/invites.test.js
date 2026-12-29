const test = require('brittle')
const { setup, until, forge, synced } = require('./helpers')

const opts = { timeout: 120000 }
const labels = async (p) => {
  const { invites } = await p.state()
  return invites && invites.map((i) => i.label).sort()
}
const labelled = async (p, label) => (await p.state()).invites.find((i) => i.label === label)
const statusIn = async (client, id) =>
  ((await client.state()).communities.find((c) => c.id === id) || {}).status

test('a code outlives bans, but never lets in anyone who is banned', opts, async (t) => {
  const { client, peer, ready } = await setup(t)
  const host = await client('owner')
  const owner = host.get(await host.create({ community: 'Test', name: 'Owner' }))
  const code = await owner.createInvite({ label: 'Website' })
  const bad = await client('bad')
  let id = await bad.join({ invite: code, name: 'Bad' })
  await until(async () => (await statusIn(bad, id)) === 'ready', 'joins')
  const { member } = bad.account

  await owner.removeMember({ key: member })
  await until(async () => (await statusIn(bad, id)) === 'removed', 'removed')
  t.is((await labelled(owner, 'Website')).code, code, 'the code stays')

  // From the same app, and after erasing the community there.
  for (const what of ['at once', 'after erasing']) {
    if (what === 'after erasing') await bad.forget({ id })
    id = await bad.join({ invite: code, name: 'Bad' })
    await until(async () => (await statusIn(bad, id)) === 'refused', 'refused ' + what)
    t.is((await owner.state()).members.length, 1, 'refused ' + what)
  }

  const ana = await peer('ana')
  await ana.join({ invite: code, name: 'Ana' })
  await ready(ana, 'somebody else still joins, with the new community key')

  await owner.unban({ key: member })
  await bad.forget({ id })
  id = await bad.join({ invite: code, name: 'Bad' })
  await until(async () => (await statusIn(bad, id)) === 'ready', 'joins after the ban is lifted')
  t.is((await owner.state()).members.find((m) => m.key === member).role, 'user')
})

test('any member can let someone in while the admins are offline', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, ana] = await community('ana')
  const code = await owner.createInvite({ label: 'Website' })
  await synced(owner, ana)
  await owner.stop()
  const ben = await peer('ben')
  await ben.join({ invite: code, name: 'Ben' })
  await ready(ben, 'joins')
  t.is((await ana.state()).members.length, 3)
})

test('someone who looks for the community just before it can be found still gets in', opts, async (t) => {
  const { peer, ready } = await setup(t)
  const owner = await peer('owner')
  await owner.create({ community: 'Test', name: 'Owner' })
  const code = await owner.createInvite({ label: 'Website' })
  await owner.stop()

  const ana = await peer('ana')
  // Members also look for people who are waiting, but not all the time. Leave that out.
  const { addCandidate } = ana.pairing
  ana.pairing.addCandidate = function (...args) {
    const candidate = addCandidate.apply(this, args)
    candidate._announce = async () => {}
    return candidate
  }
  await ana.join({ invite: code, name: 'Ana' })
  await until(() => ana.candidate, 'waits')
  await ana.swarm.flush()
  await peer('owner')
  await ready(ana, 'joins soon after')
})

test('only admins and the owner have codes, and each manages their own', opts, async (t) => {
  const { community, peer } = await setup(t)
  const [owner, admin, mod, ana] = await community('admin', 'mod', 'ana')
  const all = [owner, admin, mod, ana]
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  for (const { id } of (await owner.state()).invites) await owner.deleteInvite({ id })
  await synced(...all)

  await t.exception(owner.createInvite({ label: ' ' }), /label/)
  await t.exception(mod.createInvite({ label: 'Mine' }), /cannot make invite codes/)
  await t.exception(ana.createInvite({ label: 'Mine' }), /cannot make invite codes/)
  await owner.createInvite({ label: 'Owner' })
  const code = await admin.createInvite({ label: 'Flyer' })
  await admin.createInvite({ label: 'Website' })
  await synced(...all)
  t.alike(await labels(owner), ['Owner'], 'admins do not see the codes of others')
  t.alike(await labels(admin), ['Flyer', 'Website'])
  t.is(await labels(mod), null)
  t.is(await labels(ana), null)

  const flyer = await labelled(admin, 'Flyer')
  await admin.editInvite({ id: flyer.id, label: 'Spring flyer' })
  t.alike(await labelled(admin, 'Spring flyer'), { ...flyer, label: 'Spring flyer' }, 'only the label changes')
  await t.exception(admin.editInvite({ id: flyer.id, label: '' }), /label/)

  // Nobody else can change, replace or delete a code, also not with a modified app.
  const stored = await owner._get('invite/' + flyer.id)
  await t.exception(owner.editInvite({ id: flyer.id, label: 'x' }), /not yours/)
  await t.exception(owner.deleteInvite({ id: flyer.id }), /not yours/)
  for (const p of [owner, mod]) {
    const { epoch, box } = await owner._get('invite/' + (await labelled(owner, 'Owner')).id)
    await forge(p, { t: 'invite-edit', id: flyer.id, epoch, box })
    await forge(p, { t: 'invite', id: flyer.id, publicKey: mod.me, epoch, box, ts: 1 })
    await forge(p, { t: 'revoke', id: flyer.id })
    // Being ignored, those change nothing to wait for, but this comes after them.
    await p.createLinkCode()
  }
  await synced(...all)
  const after = await owner._get('invite/' + flyer.id)
  t.alike({ ...after, epoch: 0, box: 0 }, { ...stored, epoch: 0, box: 0 })
  t.alike(await labels(admin), ['Spring flyer', 'Website'])

  await admin.deleteInvite({ id: flyer.id })
  await synced(...all)
  t.alike(await labels(admin), ['Website'], 'one can be deleted by itself')
  const late = await peer('late')
  await late.join({ invite: code, name: 'Late' })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await late.state()).status, 'joining', 'a deleted code does not work')
  for (const p of all) t.alike(p.errors, [])
})

test('codes stop working with the role of their manager', opts, async (t) => {
  const { community, peer } = await setup(t)
  const [owner, a, b, c] = await community('a', 'b', 'c')
  for (const p of [a, b, c]) await owner.setRole({ key: p.me, role: 'admin' })
  await synced(owner, a, b, c)
  const code = await a.createInvite({ label: 'A' })
  for (const p of [b, c]) await p.createInvite({ label: 'Theirs' })
  await synced(owner, a, b, c)
  const managers = async () => new Set((await owner._list('invite/')).map((i) => i.by))
  t.alike(await managers(), new Set([owner.me, a.me, b.me, c.me]))

  await owner.setRole({ key: a.me, role: 'mod' })
  t.alike(await managers(), new Set([owner.me, b.me, c.me]), 'demoted')
  await owner.removeMember({ key: b.me })
  t.alike(await managers(), new Set([owner.me, c.me]), 'banned')
  await synced(owner, a, c)
  await c.leave()
  await until(async () => (await managers()).size === 1, 'left')
  await owner.setRole({ key: a.me, role: 'admin' })
  await synced(owner, a)
  t.alike(await labels(a), [], 'becoming an admin again does not bring codes back')
  const late = await peer('late')
  await late.join({ invite: code, name: 'Late' })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await late.state()).status, 'joining', 'the code of a demoted admin does not work')
})

test('codes move to the new owner with the ownership', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, ana, other] = await community('ana', 'other')
  for (const { id } of (await owner.state()).invites) await owner.deleteInvite({ id })
  for (const p of [ana, other]) await owner.setRole({ key: p.me, role: 'admin' })
  await synced(owner, ana, other)
  const code = await owner.createInvite({ label: 'Website' })
  await ana.createInvite({ label: 'Flyer' })
  await other.createInvite({ label: 'Other' })
  await synced(owner, ana, other)

  await owner.transferOwnership({ key: ana.me })
  await synced(owner, ana, other)
  t.alike(await labels(ana), ['Flyer', 'Website'], 'the new owner has both')
  t.alike(await labels(owner), [], 'the former owner has none')
  t.alike(await labels(other), ['Other'], 'other admins keep theirs')
  const ben = await peer('ben')
  await ben.join({ invite: code, name: 'Ben' })
  await ready(ben, 'the code still works')

  // The code no longer depends on the former owner.
  await ana.setRole({ key: owner.me, role: 'user' })
  t.alike(await labels(ana), ['Flyer', 'Website'])
  const website = await labelled(ana, 'Website')
  await ana.editInvite({ id: website.id, label: 'Home page' })
  await ana.deleteInvite({ id: website.id })
  t.alike(await labels(ana), ['Flyer'])
})

test('User Invite Codes lets everyone invite, and turning it off deletes their codes for good', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, admin, mod, ana, ben] = await community('admin', 'mod', 'ana', 'ben')
  const all = [owner, admin, mod, ana, ben]
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  for (const { id } of (await owner.state()).invites) await owner.deleteInvite({ id })
  await synced(...all)
  t.alike((await owner.state()).inviteSettings, { admin: true, user: false }, 'in a new community')

  for (const p of [mod, ana]) await t.exception(p.setInvites({ group: 'user', on: true }), /Only admins/)
  await admin.setInvites({ group: 'user', on: true })
  await synced(...all)
  await owner.createInvite({ label: 'Owner' })
  const adminCode = await admin.createInvite({ label: 'Admin' })
  await mod.createInvite({ label: 'Mod' })
  const anaCode = await ana.createInvite({ label: 'Ana' })
  await ben.createInvite({ label: 'Ben' })
  await synced(...all)
  for (const [p, label] of [[owner, 'Owner'], [admin, 'Admin'], [mod, 'Mod'], [ana, 'Ana'], [ben, 'Ben']]) {
    t.alike(await labels(p), [label], 'each sees only their own')
  }
  t.is(await owner.countInvites({ group: 'user' }), 3)
  const carl = await peer('carl')
  await carl.join({ invite: anaCode, name: 'Carl' })
  await ready(carl, 'joins with the code of a member')

  // Going between mod and member keeps the codes. So does becoming an admin, until the switch.
  await owner.setRole({ key: mod.me, role: 'user' })
  await owner.setRole({ key: ana.me, role: 'mod' })
  await owner.setRole({ key: ben.me, role: 'admin' })
  await synced(...all)
  await ben.createInvite({ label: 'Ben as admin' })
  t.alike(await labels(mod), ['Mod'])
  t.alike(await labels(ana), ['Ana'])
  t.alike(await labels(ben), ['Ben', 'Ben as admin'])
  await synced(...all)

  await owner.setInvites({ group: 'user', on: false })
  await synced(...all)
  t.is(await labels(mod), null)
  t.is(await labels(ana), null)
  t.alike(await labels(ben), ['Ben', 'Ben as admin'], 'his codes are those of an admin now')
  t.alike(await labels(admin), ['Admin'])
  await t.exception(ana.createInvite({ label: 'More' }), /cannot make invite codes/)

  await admin.setInvites({ group: 'user', on: true })
  await synced(...all)
  t.alike(await labels(mod), [])
  t.alike(await labels(ana), [], 'turning it on again brings nothing back')
  // Any member can let people in, also Carl, so he has to know about this too.
  await synced(...all, carl)
  const late = await peer('late')
  await late.join({ invite: anaCode, name: 'Late' })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await late.state()).status, 'joining', 'the old code does not work')
  const dora = await peer('dora')
  await dora.join({ invite: adminCode, name: 'Dora' })
  await ready(dora, 'the code of an admin still works')

  // Banning a member stops their codes, as it does an admin's.
  await ana.createInvite({ label: 'Again' })
  await synced(...all)
  await owner.removeMember({ key: ana.me })
  t.is(await owner.countInvites({ group: 'user' }), 0)
  for (const p of all) t.alike(p.errors, [])
})

test('a member cannot bring in a code from before User Invite Codes was turned off', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await owner.setInvites({ group: 'user', on: true })
  await synced(owner, ana)
  await ana.createInvite({ label: 'Old' })
  const { id } = await labelled(ana, 'Old')
  const { by, ...old } = await ana._get('invite/' + id)
  await owner.setInvites({ group: 'user', on: false })
  await owner.setInvites({ group: 'user', on: true })
  await synced(owner, ana)
  // As when it was written offline, and arrives only now, or as if someone else had made it.
  await forge(ana, { t: 'invite', id, ...old, group: 'user', turn: 1 })
  for (const group of ['admin', 'owner', undefined]) await forge(ana, { t: 'invite', id, ...old, group, turn: 0 })
  await ana.createInvite({ label: 'New' })
  await synced(owner, ana)
  t.alike(await labels(ana), ['New'])
})

test('only the owner can turn off the codes of admins, without touching those of others', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, admin, ana, ben] = await community('admin', 'ana', 'ben')
  const all = [owner, admin, ana, ben]
  await owner.setRole({ key: admin.me, role: 'admin' })
  for (const { id } of (await owner.state()).invites) await owner.deleteInvite({ id })
  await owner.setInvites({ group: 'user', on: true })
  await synced(...all)
  const ownerCode = await owner.createInvite({ label: 'Owner' })
  const adminCode = await admin.createInvite({ label: 'Admin' })
  await ana.createInvite({ label: 'Ana' })
  await ben.createInvite({ label: 'Ben' })
  await synced(...all)
  for (const p of [admin, ana]) {
    await t.exception(p.setInvites({ group: 'admin', on: false }), /Only the owner/)
  }
  t.is(await owner.countInvites({ group: 'admin' }), 1)

  await owner.setInvites({ group: 'admin', on: false })
  await synced(...all)
  t.is(await labels(admin), null)
  await t.exception(admin.createInvite({ label: 'More' }), /cannot make invite codes/)
  t.alike(await labels(owner), ['Owner'])
  t.alike(await labels(ana), ['Ana'])

  // Someone who becomes an admin now may not invite, so their codes go too.
  await owner.setRole({ key: ana.me, role: 'admin' })
  await synced(...all)
  t.is(await labels(ana), null)
  await owner.setInvites({ group: 'admin', on: true })
  await synced(...all)
  t.alike(await labels(admin), [], 'turning it on again brings nothing back')
  t.alike(await labels(ana), [])
  const late = await peer('late')
  await late.join({ invite: adminCode, name: 'Late' })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await late.state()).status, 'joining', 'the old code does not work')

  // A new owner's codes are the owner's, whatever they were before.
  await admin.createInvite({ label: 'Admin' })
  await synced(...all)
  await owner.transferOwnership({ key: admin.me })
  await synced(...all)
  await owner.createInvite({ label: 'Former' })
  await synced(...all)
  await admin.setInvites({ group: 'admin', on: false })
  await synced(...all)
  t.alike(await labels(admin), ['Admin', 'Owner'])
  t.is(await labels(owner), null, 'the former owner is an admin')
  t.alike(await labels(ben), ['Ben'])
  const dora = await peer('dora')
  await dora.join({ invite: ownerCode, name: 'Dora' })
  await ready(dora, 'the code that moved to the new owner works')
  for (const p of all) t.alike(p.errors, [])
})
