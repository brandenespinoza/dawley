const test = require('brittle')
const { setup, until, forge, synced } = require('./helpers')

const opts = { timeout: 120000 }
const labels = async (p) => (await p.state()).invites.map((i) => i.label)
const statusIn = async (client, id) => {
  const { communities } = await client.state()
  const found = communities.find((c) => c.id === id)
  return found && found.status
}

test('a persistent code outlives bans, but never lets in anyone who is banned', opts, async (t) => {
  const { client, peer, ready } = await setup(t)
  const host = await client('owner')
  const owner = host.get(await host.create({ community: 'Test', name: 'Owner' }))
  const code = await owner.createLastingInvite({ label: 'Website' })
  const bad = await client('bad')
  let id = await bad.join({ invite: code, name: 'Bad' })
  await until(async () => (await statusIn(bad, id)) === 'ready', 'joins')
  const { member } = bad.account
  const temporary = await owner.createInvite()

  await owner.removeMember({ key: member })
  await until(async () => (await statusIn(bad, id)) === 'removed', 'removed')
  t.is(await owner.invite(), null, 'the temporary code is cancelled')
  t.not(await owner.createInvite(), temporary)
  t.is((await owner.state()).invites[0].code, code, 'the persistent code stays')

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

test('any member can let someone in with a persistent code while the admins are offline', opts, async (t) => {
  const { community, peer, ready } = await setup(t)
  const [owner, ana] = await community('ana')
  const code = await owner.createLastingInvite({ label: 'Website' })
  await synced(owner, ana)
  await owner.stop()
  const ben = await peer('ben')
  await ben.join({ invite: code, name: 'Ben' })
  await ready(ben, 'joins')
  t.is((await ana.state()).members.length, 3)
})

test('persistent codes: who can make, see, replace and cancel them', opts, async (t) => {
  const { community, peer } = await setup(t)
  const [owner, admin, mod, ana] = await community('admin', 'mod', 'ana')
  await owner.setRole({ key: admin.me, role: 'admin' })
  await owner.setRole({ key: mod.me, role: 'mod' })
  await synced(owner, admin, mod, ana)

  await t.exception(owner.createLastingInvite({ label: ' ' }), /name/)
  await t.exception(mod.createLastingInvite({ label: 'Mine' }), /Only admins/)
  await t.exception(ana.createLastingInvite({ label: 'Mine' }), /Only admins/)
  const code = await admin.createLastingInvite({ label: 'Flyer' })
  await admin.createLastingInvite({ label: 'Website' })
  await synced(owner, admin, mod, ana)
  t.alike(await labels(owner), ['Flyer', 'Website'])
  t.is((await mod.state()).invites, null)
  t.is((await ana.state()).invites, null)

  // The temporary code is separate, and cancelling it leaves the others alone.
  t.not(await mod.createInvite(), code)
  await mod.revokeInvites()
  t.is(await mod.invite(), null)
  const [flyer, website] = (await owner.state()).invites
  await t.exception(mod.revokeLastingInvite({ id: flyer.id }), /Only admins/)
  const { key, ...stored } = (await mod._list('invite/')).find((i) => i.key === flyer.id)
  await forge(mod, { t: 'invite', id: key, publicKey: website.id, epoch: stored.epoch, box: stored.box })
  // Being ignored, that changes nothing to wait for, but this comes after it.
  await mod.createInvite()
  await synced(owner, admin, mod, ana)
  t.alike(await labels(owner), ['Flyer', 'Website'], 'a mod cannot cancel them')
  t.is((await owner._get('invite/' + key)).publicKey, stored.publicKey, 'or replace them')

  await owner.revokeLastingInvite({ id: flyer.id })
  await synced(owner, admin, mod, ana)
  t.alike(await labels(admin), ['Website'], 'one can be cancelled by itself')
  const late = await peer('late')
  await late.join({ invite: code, name: 'Late' })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await late.state()).status, 'joining', 'a cancelled code does not work')
  for (const p of [owner, admin, mod, ana]) t.alike(p.errors, [])
})

test('persistent codes go when their maker is no longer an admin', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, a, b, c] = await community('a', 'b', 'c')
  for (const p of [a, b, c]) await owner.setRole({ key: p.me, role: 'admin' })
  await synced(owner, a, b, c)
  await owner.createLastingInvite({ label: 'Owner' })
  await a.createLastingInvite({ label: 'A' })
  await b.createLastingInvite({ label: 'B' })
  await c.createLastingInvite({ label: 'C' })
  await synced(owner, a, b, c)
  t.is((await labels(owner)).length, 4)

  await owner.setRole({ key: a.me, role: 'mod' })
  t.alike((await labels(owner)).sort(), ['B', 'C', 'Owner'], 'demoted')
  await owner.removeMember({ key: b.me })
  t.alike((await labels(owner)).sort(), ['C', 'Owner'], 'banned')
  await owner.transferOwnership({ key: c.me })
  await synced(owner, a, c)
  t.alike((await labels(owner)).sort(), ['C', 'Owner'], 'handing over ownership keeps them')
  await until(() => c.base.isIndexer && !owner.base.isIndexer, 'handover')
  await owner.leave()
  await until(async () => (await labels(c)).join() === 'C', 'left')
})
