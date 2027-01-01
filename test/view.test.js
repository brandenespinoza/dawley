const test = require('brittle')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Corestore = require('corestore')
const View = require('../lib/view')
const rules = require('../lib/rules')

test('a view that moves to another core does not keep old blocks', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-view-'))
  const store = new Corestore(dir)
  t.teardown(async () => {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // The same number of blocks, with a different one at the end.
  const cores = []
  for (const value of ['old', 'new']) {
    const core = store.get({ name: value })
    const batch = core.session({ name: 'batch', writable: true })
    const writer = new View(batch.session({ writable: true }))
    await writer.put('a', 'first')
    await writer.put('b', value)
    cores.push(batch)
  }
  const [from, to] = cores

  const view = new View(from.session({ writable: false }))
  t.is((await view.get('b')).value, 'old')

  // This is how Autobase moves its views.
  await from.state.moveTo(to, to.length)

  t.is((await view.get('b')).value, 'new')
  const all = []
  for await (const { key, value } of view.createReadStream()) all.push([key, value])
  t.alike(all, [['a', 'first'], ['b', 'new']])
})

test('what was deleted is not found any more', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-view-'))
  const store = new Corestore(dir)
  t.teardown(async () => {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const view = new View(store.get({ name: 'view' }))
  // The last one splits the tree, which stores f to i together with it. They stay where they are when it
  // is deleted, and the change after that replaces the top of the tree.
  for (const key of ['a', 'b', 'c', 'd', 'f', 'g', 'h', 'i', 'e']) await view.put(key, 'value of ' + key)
  await view.put('a1', 1)
  await view.put('a2', 2)
  t.is((await view.get('e')).value, 'value of e')
  await view.del('e')
  await view.put('a3', 3)

  const all = []
  for await (const { key } of view.createReadStream()) all.push(key)
  t.alike(all, ['a', 'a1', 'a2', 'a3', 'b', 'c', 'd', 'f', 'g', 'h', 'i'])
  t.is(await view.get('e'), null)
  for (const key of all) t.is((await view.get(key)).key, key)
  for (const key of ['', 'a4', 'z']) t.is(await view.get(key), null)
})

test('the rules do not find what was deleted either, from level 6 on', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-view-'))
  const store = new Corestore(dir)
  t.teardown(async () => {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const hex = (n) => n.toString(16).padStart(64, '0')
  const [me, device] = [hex(1), Buffer.alloc(32, 2)]
  // same-rules.js asks for the keys, when it runs in the same process.
  const host = { key: device, base: { local: { key: device } }, interrupt: (reason) => t.fail(reason) }
  const write = async (view, op) => rules.apply([{ value: rules.encode(op), from: { key: device } }], view, host)

  // The same tree as in the test above, now with a community in it. Somebody replaces the label of
  // one that was deleted, which brings it back if it is found.
  const key = (name) => rules.keys.invite(hex(0xa0 + name))
  for (const level of [5, 6]) {
    const view = new View(store.get({ name: 'level ' + level }))
    await view.put(rules.keys.meta, { level })
    await view.put(rules.keys.member(me), { role: 'owner', status: 'active' })
    await view.put(rules.keys.device(device.toString('hex')), { member: me, status: 'active' })
    await view.put(rules.keys.epoch('e'.repeat(32)), {})
    for (const n of [1, 7, 11, 13, 9]) await view.put(key(n), { by: me })
    for (const n of [2, 3]) await view.put(key(n), { by: me })
    await view.del(key(9))
    await view.put(key(4), { by: me })
    t.is(await view.get(key(9)), null)
    t.ok(await view.batch().get(key(9)), 'Hyperbee finds it by mistake')
    await write(view, { t: 'invite-edit', id: hex(0xa0 + 9), epoch: 'e'.repeat(32), box: 'box' })
    t.is((await view.get(key(9))) !== null, level < 6)
    await write(view, { t: 'invite-edit', id: hex(0xa0 + 7), epoch: 'e'.repeat(32), box: 'box' })
    t.is((await view.get(key(7))).value.box, 'box', 'the others are found')
  }
})

test('a read that started before a change does not put old blocks in the cache', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-view-'))
  const store = new Corestore(dir)
  t.teardown(async () => {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const core = store.get({ name: 'view' })
  const view = new View(core)
  await view.put('a', 'first')
  const { length } = core
  await view.put('b', 'old')
  view._nodeCache.clear()
  view._keyCache.clear()

  // Holds back a read, with a snapshot from the moment that a new order is being stored: it has the
  // new fork and still the old blocks.
  let release
  const held = new Promise((resolve) => (release = resolve))
  const { _makeSnapshot } = view
  view._makeSnapshot = function () {
    const snapshot = _makeSnapshot.call(this)
    const { get } = snapshot
    snapshot.get = async function (...args) {
      const block = await get.apply(this, args)
      await held
      snapshot.state.fork = core.fork
      return block
    }
    return snapshot
  }
  const reading = view.get('b')
  await new Promise((resolve) => setTimeout(resolve, 50))
  view._makeSnapshot = _makeSnapshot
  await core.truncate(length)
  await view.put('b', 'new')
  view._nodeCache.clear()
  release()
  t.is((await reading).value, 'old')

  t.is((await view.get('b')).value, 'new')
})

test('a batch loads nothing more once a list was read', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-view-'))
  const store = new Corestore(dir)
  t.teardown(async () => {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const view = new View(store.get({ name: 'view' }))
  const key = (n) => String(n).padStart(4, '0')
  const filling = view.batch()
  for (let i = 0; i < 1000; i++) await filling.put(key(i), i)
  await filling.flush()

  // Parts of the tree that come from somebody else's computer arrive later.
  const batch = view.batch({ update: false })
  const { getBlock } = batch
  let loading = 0
  let count = 0
  batch.getBlock = async (seq) => {
    loading++
    await new Promise((resolve) => setTimeout(resolve, (count++ * 7) % 11))
    loading--
    return getBlock.call(batch, seq)
  }
  let late = 0
  for (let n = 0; n < 1000; n += 15) {
    const found = []
    for await (const { value } of batch.createReadStream({ gte: key(n), lt: key(n + 2) })) found.push(value)
    if (found.join() !== [n, n + 1].join()) t.fail('the list is complete')
    late += loading
  }
  t.is(late, 0)
  await batch.close()
})
