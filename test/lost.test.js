// A lost device: what whoever has it can still do as its former owner.
const test = require('brittle')
const { setup, until } = require('./helpers')

const opts = { timeout: 120000 }
const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const inside = (client, name) =>
  until(async () => {
    const found = (await client.state()).communities.find((c) => c.community === name)
    return found && found.status === 'ready' && !found.locked && found.id
  }, 'being in ' + name)

const inviteTo = async (client, name) => client.get(await inside(client, name)).createInvite({ label: 'Test' })

// Resolves with how it went: 'ready' or 'refused'.
async function tries(guest, host, community, name) {
  const id = await guest.join({ invite: await inviteTo(host, community), name })
  return until(async () => {
    const { status } = (await guest.state()).communities.find((c) => c.id === id)
    return ['ready', 'refused'].includes(status) && status
  }, 'an answer')
}

// Ana has two devices. The first one, which vouched for the second, is stolen. The thief also has
// another device, for which the stolen one vouched without telling anybody.
async function stolen(t) {
  const { client } = await setup(t)
  const start = (name) => client(name, FAST)
  const [ana, second, ben, cara] = [await start('ana'), await start('second'), await start('ben'), await start('cara')]
  await ben.create({ community: 'Books', name: 'Ben' })
  await cara.create({ community: 'Chess', name: 'Cara' })
  await tries(ana, ben, 'Books', 'Ana')
  const { phrase } = await ana.recoveryPhrase()
  await ana.confirmPhrase()
  await second.link({ code: await ana.get(await inside(ana, 'Books')).createLinkCode() })
  await inside(second, 'Books')
  await until(() => second.account.chain, 'the first device vouches for the second')
  t.is(second.account.chain.length, 2)

  const thief = await start('thief')
  await thief.account.adopt(ana.account.member)
  await thief.account.trust(ana.account.vouch(thief.account.install))
  await thief.account.rename('Ana')
  t.ok(thief.account.chain)
  return { start, client, ana, second, ben, cara, thief, phrase }
}

test('blocking a stolen device keeps it out of new communities', opts, async (t) => {
  const { start, ana, second, ben, cara, thief, phrase } = await stolen(t)
  const third = await start('third')
  await third.link({ code: await ana.get(await inside(ana, 'Books')).createLinkCode() })
  await until(() => third.account.chain, 'the first device vouches for the third')
  t.is((await second.state()).exposed, 0)

  await until(async () => (await second.state()).devices.length === 3, 'all three are known')
  await second.signOut({ install: ana.account.install })
  await until(async () => (await second.state()).exposed === 1, 'the app says that it is not blocked yet')
  const other = await start('other')
  await other.create({ community: 'Other', name: 'Other' })
  const { phrase: wrong } = await other.recoveryPhrase()
  await t.exception(second.block({ phrase: wrong }), /not the words of this account/)
  await t.exception(second.block({ phrase: 'one two' }), /not a valid recovery phrase/)

  await second.block({ phrase })
  t.is((await second.state()).exposed, 0)
  t.is(second.account.chain.length, 1, 'the stolen device is no longer what vouches for this one')
  t.absent(JSON.stringify(second.account.data).includes(phrase.split(' ')[0]))
  t.absent(second.account.data.secret || second.account.data.blocking, 'the phrase is not kept')
  await until(() => third.account.chain[0].install === second.account.install, 'nor for the third')
  t.is((await third.state()).exposed, 0)

  await until(async () => (await ben.get(await inside(ben, 'Books'))._published.size) > 0, 'Ben keeps it on the network')
  await second.stop()
  await wait(1500)
  t.is(await tries(ana, cara, 'Chess'), 'refused', 'the stolen device')
  t.is(await tries(thief, cara, 'Chess'), 'refused', 'and the one that it vouched for')
  t.is(await tries(third, cara, 'Chess'), 'ready', 'a device that is not lost')
  for (const p of [ana, second, third, ben, cara, thief, other]) t.alike(p.errors, [])
})

test('a recovery that signs out all other devices also blocks them', opts, async (t) => {
  const { start, ana, second, ben, cara, thief, phrase } = await stolen(t)
  await ana.stop()
  await second.stop()
  const fresh = await start('fresh')
  await fresh.recover({ phrase, others: true })
  await inside(fresh, 'Books')
  await until(() => fresh.account.record && fresh.account.data.blocking === null, 'they are blocked')
  t.ok(fresh.account.isBlocked(ana.account.install))
  t.ok(fresh.account.isBlocked(second.account.install))
  const books = ben.get(await inside(ben, 'Books'))
  await until(() => [...books._published.values()].some((p) => p.seq >= fresh.account.record.seq), 'the network knows')
  t.is(await tries(thief, cara, 'Chess'), 'refused')
  t.is(await tries(fresh, cara, 'Chess'), 'ready')

  // The record still leads the phrase to the community.
  const next = await start('next')
  await next.recover({ phrase, others: false })
  await inside(next, 'Books')
  await until(async () => (await next.state()).exposed === 0)
  for (const p of [fresh, next, ben, cara, thief]) t.alike(p.errors, [])
})

test('a thief cannot start private conversations as the former owner', opts, async (t) => {
  const { ana, second, ben, cara, thief, phrase } = await stolen(t)
  // In a community of the thief's own, nobody refuses them.
  await thief.create({ community: 'Trap' })
  t.is(await tries(cara, thief, 'Trap'), 'ready')
  t.is(await tries(ben, thief, 'Trap'), 'ready')
  const [member, carasKey, bensKey] = [ana.account.member, cara.account.member, ben.account.member]
  const knows = (p, key) => until(() => p.chats.world.communities.some((c) => c.members.has(key)), 'knows them')

  await second.signOut({ install: ana.account.install })
  await until(async () => (await second.state()).exposed === 1)
  await second.block({ phrase })
  const books = ben.get(await inside(ben, 'Books'))
  await until(() => [...books._published.values()].some((p) => p.seq >= second.account.record.seq), 'the network knows')

  await knows(thief, carasKey)
  await knows(cara, member)
  await thief.chatSend({ key: carasKey, text: 'it is me' })
  await ben.chatSend({ key: member, text: 'hi Ana' })
  await until(async () => (await second.state()).chats.some((c) => c.key === bensKey), 'Ana gets the message to her')
  await wait(3000)
  t.absent((await cara.state()).chats.some((c) => c.key === member), 'Cara does not hear from the thief')

  // Ana's own device was vouched for by the stolen one, and still works.
  await second.chatAccept({ key: bensKey })
  await second.chatSend({ key: bensKey, text: 'hi Ben' })
  await until(() => ben.chat({ key: member }).messages.some((m) => m.text === 'hi Ben'), 'Ben gets the answer')
})

test('messages go on after the first device was signed out without blocking it', opts, async (t) => {
  const { ana, second, ben } = await stolen(t)
  const [anasKey, bensKey] = [ana.account.member, ben.account.member]
  await until(() => second.chats.world.communities.some((c) => c.members.has(bensKey)), 'knows Ben')
  await second.chatSend({ key: bensKey, text: 'hello' })
  await until(async () => (await ben.state()).chats.some((c) => c.key === anasKey), 'the request arrives')
  await ben.chatAccept({ key: anasKey })
  await until(async () => (await second.state()).chats.some((c) => c.key === bensKey && c.status === 'open'), 'open')
  await second.signOut({ install: ana.account.install })
  await until(() => ben.chats._person(anasKey).gone.has(ana.account.install), 'Ben hears that it is gone')
  await second.chatSend({ key: bensKey, text: 'still here' })
  await until(() => ben.chat({ key: anasKey }).messages.some((m) => m.text === 'still here'), 'it arrives')
})
