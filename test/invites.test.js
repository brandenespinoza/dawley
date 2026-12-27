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

test('only admins and the owner have codes, and each manages their own', opts, async (t) => {
  const { community, peer } = await setup(t)
  const [owner, admin, mod, ana] = await community('admin', 'mod', 'ana')
  const all = [owner, admin, mod, ana]
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  for (const { id } of (await owner.state()).invites) await owner.deleteInvite({ id })
  await synced(...all)

  await t.exception(owner.createInvite({ label: ' ' }), /label/)
  await t.exception(mod.createInvite({ label: 'Mine' }), /Only admins/)
  await t.exception(ana.createInvite({ label: 'Mine' }), /Only admins/)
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
