const test = require('brittle')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Corestore = require('corestore')
const Autobase = require('../lib/history')

const opts = {
  valueEncoding: 'json',
  ackInterval: 0,
  open: (store) => store.get('view', { valueEncoding: 'json' }),
  apply: async (nodes, view, host) => {
    for (const { value } of nodes) {
      if (value.add) await host.addWriter(Buffer.from(value.add, 'hex'), { indexer: false })
      if (value.settle) await host.addWriter(Buffer.from(value.settle, 'hex'), { indexer: true })
      if (value.retire) await host.removeWriter(Buffer.from(value.retire, 'hex'))
      await view.append(value)
    }
  }
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-history-'))
  const bases = new Set()
  t.teardown(async () => {
    for (const base of bases) await base.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const open = async (name, key) => {
    const base = new Autobase(new Corestore(path.join(root, name)), key, opts)
    await base.ready()
    bases.add(base)
    return base
  }
  const close = async (base) => {
    bases.delete(base)
    await base.close()
  }
  return { open, close }
}

// Connects two or more devices until they have the same.
async function sync(...bases) {
  const streams = []
  for (const [i, a] of bases.entries()) {
    for (const b of bases.slice(i + 1)) {
      const [x, y] = [a.store.replicate(true), b.store.replicate(false)]
      for (const s of [x, y]) s.on('error', () => {})
      x.pipe(y).pipe(x)
      streams.push(x, y)
    }
  }
  for (let i = 0; i < 200; i++) {
    for (const base of bases) await base.update()
    const heads = bases.map((b) => b.system.heads.map((h) => h.key.toString('hex') + h.length).sort().join())
    if (heads.every((h) => h === heads[0])) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await Promise.all(streams.map((s) => new Promise((resolve) => s.once('close', resolve).destroy())))
}

async function read(base) {
  const all = []
  for (let i = 0; i < base.view.length; i++) all.push(await base.view.get(i))
  return all.map((v) => v.text || 'add')
}

// Someone who settles the order and then goes away, and others who can write.
async function community({ open }, names) {
  const first = await open('first')
  const others = {}
  for (const name of names) {
    others[name] = await open(name, first.key)
    await first.append({ add: others[name].local.key.toString('hex') })
  }
  await sync(first, ...Object.values(others))
  return others
}

const listed = async (state) => {
  const updates = await state.localState.listUpdates()
  return updates.length ? updates[updates.length - 1].systemLength : state.indexedLength
}

test('the history and the list of its end are saved together', async (t) => {
  const { a, b } = await community(setup(t), ['a', 'b'])
  await b.append({ text: 'b' })

  // Looks at what is on disk after each time that something was saved, as if the app closed then.
  const seen = []
  const { store } = b._applyState
  const { flush } = store
  store.flush = async () => {
    await flush.call(store)
    seen.push([await listed(b._applyState), b.system.core.length])
  }
  await a.append({ text: 'from a' })
  await sync(a, b)
  await b.append({ text: 'from b' })
  t.ok(seen.length >= 4)
  for (const [list, history] of seen) t.is(list, history)
})

test('a history that was saved without its end in the list is repaired', async (t) => {
  const s = setup(t)
  const all = Object.entries(await community(s, ['a', 'b', 'c']))
  // What is written at the same time is sorted by key.
  const [[, low], [name, mid], [, high]] = all.sort((x, y) => Buffer.compare(x[1].local.key, y[1].local.key))
  await high.append({ text: 'two' })
  await sync(low, high)
  await mid.append({ text: 'one' })
  await sync(mid, high)

  // What a version without the fix left behind when it closed while it added "two".
  const state = mid._applyState
  const updates = await state.localState.listUpdates()
  state.localState.deleteUpdate(updates[updates.length - 1])
  await state.localState.flush()
  await state.store.flush()
  await s.close(mid)
  const again = await s.open(name, mid.key)

  // An answer to "two", from someone who has not seen "one".
  await low.append({ text: 'three' })
  await sync(low, high, again)
  t.alike(await read(high), await read(low))
  t.alike(await read(again), await read(low))
})

// Before and after it is noted that the history has moved.
for (const step of ['_reboot', '_moveTo']) {
  test('closing while other devices take over settling the order: ' + step, { timeout: 30000 }, async (t) => {
    const s = setup(t)
    const first = await s.open('first')
    const [second, ...others] = await Promise.all(['a', 'b', 'c'].map((name) => s.open(name, first.key)))
    const [watcher, writer] = others
    for (const base of [second, ...others]) await first.append({ add: base.local.key.toString('hex') })
    await sync(first, second, ...others)
    await watcher.append({ text: 'mine' })

    // It gets all of this at once: the change, and what others wrote around it.
    await first.append({ settle: second.local.key.toString('hex') })
    await sync(first, second, writer)
    for (let i = 0; i < 3; i++) {
      await writer.append({ text: 'w' + i })
      await first.append({ text: 'f' + i })
      await sync(first, second, writer)
      await second.append({ text: 's' + i })
      await sync(first, second, writer)
    }

    // This is not settled yet when the watcher gets it.
    await second.append({ retire: first.local.key.toString('hex') })

    let stopped
    const reached = new Promise((resolve) => (stopped = resolve))
    watcher[step] = async () => {
      stopped()
      while (!watcher.closing) await new Promise((resolve) => setTimeout(resolve, 5))
      throw new Error('Closed')
    }
    const syncing = sync(watcher, second).catch(() => {})
    await reached
    await s.close(watcher).catch(() => {})
    const again = await s.open('b', first.key)
    await syncing
    for (let i = 0; i < 4; i++) {
      await sync(first, second, writer, again)
      await writer.append({ text: 'later w' + i })
      await sync(first, second, writer, again)
      await second.append({ text: 'later s' + i })
    }
    await sync(first, second, writer, again)
    t.alike(await read(again), await read(first))
    t.is(again.indexedLength, first.indexedLength)
  })
}
