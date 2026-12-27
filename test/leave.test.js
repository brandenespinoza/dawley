const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, texts, synced } = require('./helpers')
const box = require('../lib/crypto')

const opts = { timeout: 120000 }
const has = async (peer, sender, i) => (await peer._filesOf(sender.device)).has(i)

test('leaving can erase everything a person put into the community', opts, async (t) => {
  const { root, community, member } = await setup(t)
  const [owner, mod, ana, ben] = await community('mod', 'ana', 'ben')
  await owner.setRole({ key: mod.me, role: 'mod' })
  await owner.setRole({ key: ana.me, role: 'admin' })
  const relay = await member(owner, 'relay', { mirror: true })
  const all = [owner, mod, ana, ben, relay]
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, box.randomBytes(1000))
  const files = [{ path: file, name: 'photo.png', type: 'image/png' }]
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  const channel = await owner.createRoom({ kind: 'channel', name: 'News' })
  const post = await owner.send({ room: channel, text: 'post' })
  const hello = await owner.send({ room, text: 'hello' })
  const lunch = { room, multiple: true, open: true, options: [{ text: 'Soup' }, { text: 'Rice' }] }
  const ended = await owner.createPoll({ ...lunch, question: 'Ended by hand?' })
  const timed = await owner.createPoll({ ...lunch, question: 'Ended by time?', closes: Date.now() + 20000 })
  await synced(...all)

  await ana.send({ room, text: 'photo', files })
  await ana.send({ room: channel, parent: post, text: 'comment' })
  const own = await ana.send({ room: channel, text: 'ana posts' })
  const mine = await ana.createPoll({ room, question: 'Mine?', options: [{ text: 'A' }] })
  const theirs = await ben.createPoll({ room, question: 'Lunch?', open: true, multiple: true, options: [{ text: 'Soup' }, { text: 'Rice' }] })
  await synced(...all)
  await ben.send({ room: channel, parent: own, text: 'under it' })
  await ben.vote({ id: mine, choices: ['0'] })
  const option = await ana.addOption({ id: theirs, text: 'Cake' })
  await synced(...all)
  await ana.vote({ id: theirs, choices: ['0', option] })
  await ben.vote({ id: theirs, choices: ['0'] })
  await mod.vote({ id: theirs, choices: [option] })
  await ana.react({ id: hello, emoji: '👍', on: true })
  await synced(...all)
  await ben.react({ id: hello, emoji: '👍', on: true })
  await ana.react({ id: hello, emoji: '🔥', on: true })
  // The owner makes Ana a plain member again, and a mod removes one of her messages.
  await owner.setRole({ key: ana.me, role: 'user' })
  const rude = await ana.send({ room, text: 'rude' })
  await synced(...all)
  await mod.remove({ id: rude })
  await synced(...all)
  await until(() => has(relay, ana, 0), 'relay stores the file')

  // Both polls end with a vote by Ana in them.
  for (const id of [ended, timed]) {
    const cake = await ana.addOption({ id, text: 'Cake' })
    await ana.vote({ id, choices: ['0', cake] })
  }
  await synced(...all)
  await owner.closePoll({ id: ended })
  await synced(...all)
  for (const p of all) p.now = () => Date.now() + 30000
  const results = async (id) => {
    const { poll } = await owner.message(id)
    return [poll.closed, poll.voters, ...poll.options.map((o) => [o.text, o.votes])]
  }
  const before = [await results(ended), await results(timed)]
  t.alike(before[0], [true, 1, ['Soup', 1], ['Rice', 0], ['Cake', 1]])
  t.alike(before[1], before[0])

  await ana.leave({ purge: true })
  await until(async () => {
    const { status, purging } = await ana.state()
    return status === 'left' && !purging
  }, 'another device has received it')
  const rest = [owner, mod, ben, relay]
  await synced(...rest)

  for (const p of rest) {
    const { messages } = await p.messages({ room })
    const hers = messages.filter((m) => m.from === ana.me)
    if (p === owner) {
      t.alike(hers.map((m) => [m.text, m.files.length, m.poll, m.removed.self]), [['', 0, null, true], ['', 0, null, true], ['', 0, null, false]])
    } else t.alike(hers, [])
    t.is(messages.length - hers.length, 4)
    t.alike(messages[0].reactions.map((r) => [r.emoji, r.count]), [['👍', 1]])
    t.alike(await texts(p, channel), p === owner ? ['post', ''] : ['post'])
    t.alike(await texts(p, channel, own), [])
    t.is((await p.messages({ room: channel })).messages[0].comments, 0)
    await until(async () => !(await has(p, ana, 0)), 'files are erased')
  }
  t.alike([await results(ended), await results(timed)], before, 'ended polls keep their results')
  const [soup] = await owner.pollVoters({ id: ended })
  t.alike([soup.voters, soup.erased], [[], 1], 'but not her name')
  const { poll } = await ben.message(theirs)
  t.alike(poll.options.map((o) => [o.text, o.votes]), [['Soup', 1], ['Rice', 0]])
  t.is(poll.voters, 1)
  t.alike((await owner._list('vote/')).map((v) => v.key), [`${theirs}/${ben.me}`])
  for (const p of all) t.alike(p.errors, [])
})

test('leaving keeps posts unless asked, and a purge waits for someone to receive it', opts, async (t) => {
  const { community, peer } = await setup(t)
  let [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  await ana.send({ room, text: 'from ana' })
  await ben.send({ room, text: 'from ben' })
  await synced(owner, ana, ben)
  await ben.leave()
  await synced(owner, ana)
  t.is((await texts(owner, room)).length, 2, 'posts stay')
  await ben.stop()

  await owner.stop()
  await until(async () => (await ana.state()).peers === 0, 'nobody online')
  await t.exception(ana.leave({ purge: true }), /Nobody else is online/)
  t.is((await ana.state()).status, 'ready', 'and nothing happened')

  // The connection drops just as Ana leaves.
  await ana.send({ room, text: 'written offline' })
  ana._peers = () => 1
  await ana.leave({ purge: true })
  delete ana._peers
  t.ok((await ana.state()).purging)
  await ana.stop()
  ana = await peer('ana')
  t.ok((await ana.state()).purging, 'still known after a restart')

  owner = await peer('owner')
  await until(async () => !(await ana.state()).purging, 'received')
  await ana.stop()
  await until(async () => (await texts(owner, room)).filter(Boolean).join() === 'from ben', 'erased for the owner')
  t.alike([...owner.errors, ...ana.errors], [])
})
