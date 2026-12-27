const test = require('brittle')
const fs = require('fs')
const path = require('path')
const box = require('../lib/crypto')
const { setup, until, texts, synced } = require('./helpers')

const opts = { timeout: 120000 }

test('an admin who keeps the community available passes on files, also after a restart', opts, async (t) => {
  const { root, community, peer, member } = await setup(t)
  let [owner, ana] = await community('ana')
  const ben = await member(owner, 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  await ana.stop()

  const data = box.randomBytes(200000)
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, data)
  const send = (text) => ben.send({ room, text, files: [{ path: file, name: 'photo.png', type: 'image/png' }] })
  const has = async (id) => {
    const ref = (await owner._get('file/' + id)).files[0]
    return (await owner._filesOf(ben.device)).has(ref.start, ref.start + ref.count)
  }

  const early = await send('early')
  await synced(owner, ben)
  t.is((await owner.state()).available, false, 'off at first')
  await new Promise((resolve) => setTimeout(resolve, 500))
  t.absent(await has(early), 'files are not copied while it is off')

  await owner.setAvailable({ on: true })
  t.is((await owner.state()).available, true)
  await until(() => has(early), 'older files are copied too')

  await owner.stop()
  owner = await peer('owner')
  t.is(owner.available, true, 'it stays on')
  const late = await send('late')
  await synced(owner, ben)
  await until(() => has(late), 'new files are copied')
  await ben.stop()

  ana = await peer('ana')
  await until(async () => (await texts(ana, room)).includes('late'))
  const out = path.join(root, 'out.png')
  await ana.saveFile({ id: late, index: 0, to: out })
  t.ok(fs.readFileSync(out).equals(data), 'the file arrives without its sender')
  t.is((await ana.state()).available, false, 'it only concerns one device')
})

test('only admins and the owner can keep a community available', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  await t.exception(ana.setAvailable({ on: true }), /Only admins/)

  await owner.setRole({ key: ana.me, role: 'admin' })
  await until(async () => (await ana.state()).canRunRooms, 'ana is an admin')
  await ana.setAvailable({ on: true })
  t.is((await ana.state()).available, true)
  await owner.setRole({ key: ana.me, role: 'user' })
  await until(() => !ana.available, 'it ends with the role')
  await owner.setRole({ key: ana.me, role: 'admin' })
  await until(async () => (await ana.state()).canRunRooms, 'ana is an admin again')
  t.is((await ana.state()).available, false, 'and does not come back by itself')
})

test('a device is available while any of its communities is', opts, async (t) => {
  const { client } = await setup(t)
  let ana = await client('ana')
  t.is(ana.available, false)
  const one = await ana.create({ community: 'One', name: 'Ana' })
  const two = await ana.create({ community: 'Two' })
  await ana.get(one).setAvailable({ on: true })
  await ana.get(two).setAvailable({ on: true })
  await ana.get(one).setAvailable({ on: false })
  t.is(ana.available, true)
  await ana.stop()
  ana = await client('ana')
  t.is(ana.available, true, 'known as soon as the communities are open')
  await ana.get(two).setAvailable({ on: false })
  t.is(ana.available, false)
})
