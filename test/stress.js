// Many members who post, moderate, lose their connection, close the app and come back, over and over, on a
// private test network. At the end everybody is online again, and all devices must have the same history,
// with every message in it, and no errors.
//
//   npm run test:stress                      a few rounds, each with another seed
//   npm run test:stress -- --seed 7          only that one
//   npm run test:stress -- --minutes 60      as many as fit
//
// Also: --rounds, --members, --steps, and --keep to keep the data of a round that failed.
//
// The seed decides who does what, in which order, and which device has which key, because Autobase sorts by
// key what was written at the same time. How fast things travel differs between runs, so a seed that
// failed can pass the next time. Running it several times, or with the computer busy, brings it back.

const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')
const Corestore = require('corestore')
const crypto = require('hypercore-crypto')
const { setup, synced, until } = require('./helpers')
const { keys } = require('../lib/rules')

const { values: args } = parseArgs({
  options: {
    seed: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    minutes: { type: 'string' },
    members: { type: 'string', default: '12' },
    steps: { type: 'string', default: '80' },
    keep: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false }
  }
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// mulberry32
function randomFrom(seed) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const below = (n) => Math.floor(next() * n)
  return { next, below, pick: (list) => list[below(list.length)], chance: (p) => next() < p }
}

// Something that never ends is a failure too.
async function inTime(doing, what, ms = 40000) {
  let timer
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Stuck: ${what}`)), ms)
  })
  try {
    return await Promise.race([doing, late])
  } finally {
    clearTimeout(timer)
  }
}

async function round(seed) {
  const random = randomFrom(seed)
  const undo = []
  const s = await setup({ teardown: (fn) => undo.push(fn) })
  const log = []
  const start = Date.now()
  const note = (text) => {
    log.push(`${((Date.now() - start) / 1000).toFixed(2).padStart(7)}  ${text}`)
    if (args.verbose) console.log(log[log.length - 1])
  }

  const devices = [] // { name, peer, online, person, out }
  const sent = new Map() // text -> the person who wrote it
  const erased = new Set() // texts whose message somebody deleted
  const gone = new Set() // people and devices that were shut out, whose last messages may be lost
  const errors = []
  const known = [] // problems with an issue of their own, which do not make a round fail
  let room
  let writing = 0
  let recovered = false
  let banned = false
  let demoted = false // someone who could ban
  const moderated = new Set() // people who could

  const open = async (name) => {
    const dir = path.join(s.root, name)
    if (!fs.existsSync(dir)) {
      const store = new Corestore(path.join(dir, 'store'), { primaryKey: crypto.hash(Buffer.from(`${seed}/${name}`)), unsafe: true })
      await store.ready()
      await store.close()
    }
    const peer = await s.peer(name)
    peer.on('crash', (err) => errors.push(`${name} crashed: ${err.stack}`))
    return peer
  }
  const active = () => devices.filter((d) => d.peer && !d.out)
  const online = () => active().filter((d) => d.online)

  const join = async (name, host, code) => {
    const device = { name, peer: await open(name), online: true, out: false }
    if (code) await device.peer.link({ code })
    else await device.peer.join({ invite: await host.peer.createInvite({ label: name }), name })
    await until(async () => {
      const state = await device.peer.state()
      return state.status === 'ready' && !state.locked
    }, name + ' joins', 90000)
    await whole(device)
    device.person = device.peer.account.member
    devices.push(device)
    return device
  }

  // Nobody can do anything offline before they have the history.
  const whole = (device) =>
    until(() => {
      const views = device.peer.base._viewStore.getViews()
      return views.every(({ core }) => core.contiguousLength === core.length)
    }, device.name + ' has the whole history', 10000).catch(() => {
      // Whoever has the rest is not connected. So this one stays connected.
      note(`${device.name} has only a part of the history`)
      device.partial = true
    })

  const post = async (device) => {
    const text = `${device.name} ${++writing}`
    try {
      device.doing = `sending "${text}"`
      await device.peer.send({ room, text })
      sent.set(text, device)
    } catch (err) {
      note(`${device.name} could not send: ${err.message}`)
      // A moderator may not have passed on the new key yet.
      if (!gone.has(device.name) && !err.message.startsWith('Waiting for a moderator')) {
        const { me } = await device.peer.state()
        if (me) errors.push(`${device.name} could not send "${text}": ${err.message}`)
      }
    }
    device.doing = null
  }

  const keepErrors = ({ name, peer, out }) => {
    for (const err of peer.errors) {
      // It was shut out while it was looking after something.
      if (out && /^(You are not a member|Not writable)/.test(err.message)) continue
      errors.push(`${name}: ${err.stack}`)
    }
  }

  const close = async (device) => {
    await device.posting
    keepErrors(device)
    const { peer } = device
    device.doing = 'closing'
    await peer.stop()
    device.peer = null
    device.doing = null
  }

  const shutOut = (which) => {
    for (const d of devices) {
      if (!which(d)) continue
      d.out = true
      gone.add(d.name)
    }
  }

  // What can happen, how often, and what it needs. Each returns nothing if it is not possible now.
  const things = [
    [30, 'post at once', async () => {
      const who = active().filter(() => random.chance(0.5))
      const many = 1 + random.below(3)
      note(`${who.map((d) => d.name).join(', ')} post ${many}`)
      // The next things happen while they are still at it.
      for (const d of who) {
        d.posting = (d.posting || Promise.resolve()).then(async () => {
          for (let i = 0; i < many; i++) await post(d)
        })
      }
      if (random.chance(0.5)) await Promise.all(who.map((d) => d.posting))
    }],
    [16, 'drop', async () => {
      const device = random.pick(online().filter((d) => !d.partial))
      if (!device || online().length < 3) return
      note(`${device.name} loses the connection`)
      device.online = false
      await device.peer.swarm.suspend()
    }],
    [16, 'return', async () => {
      const device = random.pick(active().filter((d) => !d.online))
      if (!device) return
      note(`${device.name} is connected again`)
      device.online = true
      await device.peer.swarm.resume()
    }],
    [12, 'restart', async () => {
      const device = random.pick(active())
      note(`${device.name} restarts`)
      await close(device)
      device.peer = await open(device.name)
      device.online = true
    }],
    [8, 'close', async () => {
      const device = random.pick(active().filter((d) => !d.partial))
      if (!device || active().length < 4) return
      note(`${device.name} closes the app`)
      await close(device)
    }],
    [12, 'open', async () => {
      const device = random.pick(devices.filter((d) => !d.peer && !d.out))
      if (!device) return
      note(`${device.name} opens the app`)
      device.peer = await open(device.name)
      device.online = true
    }],
    [4, 'role', async () => {
      const owner = await ownerDevice()
      const target = random.pick(active())
      if (!owner || target.person === owner.person) return
      const role = random.pick(['admin', 'mod', 'mod', 'user'])
      note(`${owner.name} makes ${target.name} ${role}`)
      if (role === 'user') demoted = true
      if (await attempt(owner.peer.setRole({ key: target.person, role })) && role !== 'user') moderated.add(target.person)
    }],
    [3, 'ban', async () => {
      const actor = random.pick(await moderators())
      const target = random.pick(active())
      if (!actor || target.person === actor.person || people().size < 5) return
      note(`${actor.name} bans ${target.name}`)
      if (await attempt(actor.peer.removeMember({ key: target.person }))) {
        if (moderated.has(target.person)) demoted = true
        banned = true
        shutOut((d) => d.person === target.person)
      }
    }],
    [4, 'delete', async () => {
      const actor = random.pick(active())
      const own = [...sent].filter(([text, d]) => d.person === actor.person && !erased.has(text)).map(([text]) => text)
      const text = random.pick(own)
      if (!text) return
      const { messages } = await actor.peer.messages({ room, limit: 10000 })
      const message = messages.find((m) => m.text === text)
      if (!message) return
      note(`${actor.name} deletes "${text}"`)
      erased.add(text)
      await attempt(actor.peer.remove({ id: message.id }))
    }],
    [2, 'transfer', async () => {
      const owner = await ownerDevice()
      const target = random.pick(online())
      if (!owner || !owner.online || !target || target.person === owner.person) return
      note(`${owner.name} makes ${target.name} the owner`)
      await attempt(owner.peer.transferOwnership({ key: target.person }))
    }],
    [3, 'link', async () => {
      const host = random.pick(online())
      if (!host || devices.length > args.members * 2) return
      const name = `${host.name}+${devices.length}`
      note(`${host.name} adds ${name}`)
      await join(name, host, await host.peer.createLinkCode())
    }],
    [3, 'sign out', async () => {
      const by = random.pick(active())
      const other = random.pick(active().filter((d) => d !== by && d.person === by.person))
      if (!other) return
      note(`${by.name} signs out ${other.name}`)
      if (await attempt(by.peer.signOut({ key: other.peer.device }))) shutOut((d) => d === other)
    }],
    // The owner's device is the only one that settles the order of history. After this, none does.
    [4, 'recover', async () => {
      const owner = await ownerDevice()
      const helper = online().find((d) => d !== owner)
      if (!owner || !helper || recovered) return
      let phrase
      try {
        phrase = owner.peer.recoveryPhrase().phrase
      } catch {
        return // only a person's first device has it
      }
      recovered = true
      const name = `${owner.name}+${devices.length}`
      note(`${owner.name} loses every device, and recovers as ${name}`)
      const device = { name, peer: await open(name), online: true, out: false, person: owner.person }
      await device.peer.recover({ phrase, others: true })
      await until(async () => {
        const state = await device.peer.state()
        return state.status === 'ready' && !state.locked
      }, name + ' recovers', 30000)
      await whole(device)
      shutOut((d) => d.person === owner.person)
      for (const d of devices) if (d.person === owner.person && d.peer) await close(d)
      devices.push(device)
    }],
    [4, 'newcomer', async () => {
      const owner = await ownerDevice()
      if (!owner || !owner.online || devices.length > args.members * 2) return
      const name = 'm' + devices.length
      note(`${name} joins through ${owner.name}`)
      await join(name, owner)
    }]
  ]
  const total = things.reduce((sum, [weight]) => sum + weight, 0)

  const people = () => new Set(devices.filter((d) => !d.out).map((d) => d.person))
  const roleOf = async (d) => {
    const { me } = await d.peer.state()
    return me ? me.role : null
  }
  const withRole = async (roles) => {
    const found = []
    for (const d of active()) if (roles.includes(await roleOf(d))) found.push(d)
    return found
  }
  const ownerDevice = async () => (await withRole(['owner']))[0]
  const moderators = () => withRole(['owner', 'admin', 'mod'])
  // Some of what is asked for is refused, because the device has not heard of a change yet.
  const attempt = async (doing) => {
    try {
      await doing
      return true
    } catch (err) {
      note('refused: ' + err.message)
      return false
    }
  }

  let failure = null
  try {
    const first = { name: 'm0', peer: await open('m0'), online: true, out: false }
    await first.peer.create({ community: 'Stress', name: 'm0' })
    first.person = first.peer.account.member
    devices.push(first)
    room = await first.peer.createRoom({ kind: 'room', name: 'General' })
    for (let i = 1; i < args.members; i++) await join('m' + i, first)
    note('everybody joined')

    for (let i = 0; i < args.steps; i++) {
      let at = random.below(total)
      const [, what, act] = things.find(([weight]) => (at -= weight) < 0)
      await inTime(act(), what)
      if (random.chance(0.5)) await wait(random.below(400))
    }

    await inTime(Promise.all(devices.map((d) => d.posting)), 'the last posts')
    note('everybody comes back')
    for (const d of devices) {
      if (d.out) {
        if (d.peer) await close(d)
      } else if (!d.peer) d.peer = await open(d.name)
      else if (!d.online) await d.peer.swarm.resume()
      d.online = !d.out
    }
    await agree(active(), 'before a restart')
    await findForgotten()
    await complete(active())
    note('everybody agrees')

    // What is on disk must say the same as what was in memory.
    for (const d of active()) {
      await close(d)
      d.peer = await open(d.name)
    }
    await agree(active(), 'after a restart')
    await complete(active())
    for (const d of active()) keepErrors(d)
    const refused = (err) => banned && demoted && err.endsWith('You cannot post here')
    known.push(...errors.filter(refused))
    if (errors.some((err) => !refused(err))) throw new Error('Errors on the way:\n' + errors.join('\n'))
  } catch (err) {
    failure = err
  }

  async function agree(list, when) {
    const peers = list.map((d) => d.peer)
    const end = Date.now() + 90000
    for (;;) {
      try {
        return await synced(...peers)
      } catch (err) {
        if (Date.now() < end) continue
        throw new Error(`Not the same ${when}\n${await differences(list)}`)
      }
    }
  }

  // A device that was let in by someone whom a moderator banned at that time, while not connected, is not a
  // member once the two meet, and what it wrote is gone. That is a known problem, so it only says so.
  async function findForgotten() {
    const { peer } = active()[0]
    for (const d of active()) {
      if ((await peer._get(keys.device(d.peer.device))) !== null) continue
      note(`${d.name} was let in by someone who was banned at that time`)
      if (!banned) throw new Error(`${d.name} is not a member any more`)
      d.forgotten = true
      known.push(`forgot ${d.name}`)
    }
  }

  // Every message is there, unless its writer was shut out or it was deleted.
  async function complete(list) {
    const { peer } = list[0]
    const { messages } = await peer.messages({ room, limit: 100000 })
    const count = new Map()
    for (const { text, removed } of messages) if (!removed) count.set(text, (count.get(text) || 0) + 1)
    const lost = [...sent].filter(([text, d]) => !count.has(text) && !erased.has(text) && !gone.has(d.name) && !d.forgotten)
    const double = [...count].filter(([, n]) => n > 1)
    if (lost.length && banned && demoted) {
      // When a moderator bans someone while the owner, not connected, takes that role away, everything that
      // others wrote with the new key is gone. Also a known problem.
      note(`Lost, maybe because of a moderator who lost the role: ${lost.map(([text]) => text).join(', ')}`)
      known.push(`${lost.length} lost`)
    } else if (lost.length) throw new Error('Lost: ' + lost.map(([text]) => text).join(', '))
    if (double.length) throw new Error('Twice: ' + double.map(([text]) => text).join(', '))
  }

  if (failure && failure.message.startsWith('Stuck')) {
    for (const d of devices) if (d.doing) note(`${d.name} is still ${d.doing}`)
  }
  const seconds = Math.round((Date.now() - start) / 1000)
  if (failure) {
    console.log(`seed ${seed}: FAILED after ${seconds} s\n${log.join('\n')}\n${failure.stack}`)
    if (errors.length) console.log(errors.join('\n'))
  } else console.log(`seed ${seed}: passed, ${devices.length} devices, ${sent.size} messages, ${seconds} s${known.length ? `, known problems: ${known.join(', ')}` : ''}`)

  if (failure && args.keep) {
    for (const d of devices) if (d.peer) await d.peer.stop()
    console.log('Data: ' + s.root)
  } else for (const fn of undo) await fn()
  return failure === null
}

// Which devices have something else than most, and whether they miss history or only sort it differently.
async function differences(list) {
  const lines = []
  const groups = new Map()
  for (const d of list) {
    const { base } = d.peer
    const view = []
    for await (const { key, value } of base.view.createReadStream()) view.push(key + ' ' + JSON.stringify(value))
    const heads = base.system.heads.map((h) => `${h.key.toString('hex').slice(0, 6)}:${h.length}`).sort().join(' ')
    const order = base._applyState.updates.map((u) => `${u.key.toString('hex').slice(0, 6)}:${u.length}`)
    const id = crypto.hash(Buffer.from(view.join('\n'))).toString('hex').slice(0, 8)
    if (!groups.has(id)) groups.set(id, { names: [], view, heads, order })
    groups.get(id).names.push(d.name)
    const info = `settled ${base.indexedLength}, unsettled ${order.length}, view ${id}, ${base.system.heads.length} heads`
    const me = await d.peer._get(keys.device(d.peer.device))
    lines.push(`  ${d.name} ${d.peer.device.slice(0, 6)}: ${info}, ${me ? me.status : 'unknown'}, writable ${base.writable}, peers ${d.peer.swarm.connections.size}`)
  }
  const [most, ...others] = [...groups.values()].sort((a, b) => b.names.length - a.names.length)
  for (const g of others) {
    lines.push(`${g.names.join(', ')} against ${most.names.join(', ')}:`)
    lines.push(`  heads ${g.heads === most.heads ? 'the same' : `differ:\n    ${g.heads}\n    ${most.heads}`}`)
    const at = g.order.findIndex((u, i) => u !== most.order[i])
    lines.push(`  unsettled history differs from ${at} on:\n    ${g.order.slice(Math.max(0, at - 2), at + 12).join(' ')}\n    ${most.order.slice(Math.max(0, at - 2), at + 12).join(' ')}`)
    lines.push(`  same operations: ${[...g.order].sort().join() === [...most.order].sort().join()}`)
    lines.push('  records only there: ' + g.view.filter((v) => !most.view.includes(v)).map((v) => v.slice(0, 160)).slice(0, 5).join('\n    '))
  }
  return lines.join('\n')
}

async function main() {
  for (const name of ['members', 'steps', 'rounds']) args[name] = Number(args[name])
  const seeds = args.seed === undefined ? null : args.seed.split(',').map(Number)
  const end = args.minutes ? Date.now() + args.minutes * 60000 : 0
  let failed = 0
  let done = 0
  const next = () => (seeds ? seeds[done] : Math.floor(Math.random() * 1e9))
  const more = () => (seeds ? done < seeds.length : end ? Date.now() < end : done < args.rounds)
  while (more()) {
    if (!(await round(next()))) failed++
    done++
  }
  console.log(`${failed} of ${done} rounds failed`)
  process.exit(failed ? 1 : 0)
}

main()
