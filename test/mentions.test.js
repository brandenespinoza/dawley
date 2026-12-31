const test = require('brittle')
const { setup, until, oldChannel, comment } = require('./helpers')
const { tagsIn, renewTags } = require('../lib/mentions')

const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const key = (n) => String(n).repeat(64)

test('tags are found in a text by the names that were picked', async (t) => {
  const [ann, lee, other] = [{ key: key(1), name: 'Ann' }, { key: key(2), name: 'Ann Lee' }, { key: key(3), name: 'Ann' }]
  t.alike(tagsIn('@Ann Lee and @Ann, not @Anna or me@Ann', [ann, lee]), [lee, ann], 'the longest name, and whole words')
  t.alike(tagsIn('hi @Ann', [ann, other]), [other], 'the one picked last')
  t.alike(tagsIn('@Ann and @Ann', [ann, other]), [ann, other])
  t.alike(tagsIn('@Ann and @Ann', [ann]), [ann, ann])
  t.alike(tagsIn('nobody', [ann]), [])
  const odd = { key: key(4), name: 'J.-P. (x) [y] $1/{2}' }
  t.alike(tagsIn(`(@${odd.name})`, [odd]), [odd], 'signs in a name')
  for (const bad of [null, 'x', {}, [null], [{ key: 'x', name: 'Ann' }], [{ key: key(1), name: '' }], [{ key: key(1), name: 5 }]]) {
    t.alike(await renewTags('@Ann', bad, async () => 'B'), { text: '@Ann', mentions: [] })
  }
  const names = { [key(1)]: 'Anna $& B', [key(3)]: null }
  t.alike(await renewTags('@Ann, @Ann and @Ann', [ann, other], async (k) => names[k]), { text: '@Anna $& B, @Ann and @Ann', mentions: [{ key: key(1), name: 'Anna $& B' }] })
})

async function group(t) {
  const { client } = await setup(t)
  const people = {}
  let id = null
  for (const name of ['ann', 'bob', 'cat']) {
    const p = await client(name, FAST)
    const args = { name: name[0].toUpperCase() + name.slice(1) }
    p.home = id === null ? await p.create({ community: 'Home', ...args }) : await p.join({ invite: await people.ann.get(people.ann.home).createInvite({ label: 'Test' }), ...args })
    id = p.home
    await until(async () => (await p.state()).communities[0].status === 'ready', name + ' joins')
    p.key = p.account.member
    p.here = p.get(p.home)
    p.mentions = async () => (await p.state()).communities[0].mentions
    people[name] = p
  }
  const all = Object.values(people)
  for (const p of all) await until(() => p.chats.world.communities.some((c) => c.members.size === 3), 'sees everyone')
  const room = await people.ann.here.createRoom({ kind: 'room', name: 'General' })
  const news = await oldChannel(people.ann.here)
  for (const p of all) await until(async () => (await p.state()).communities[0].rooms.length === 2, 'sees the rooms')
  // Whom the tags in a message link to for somebody.
  const seen = async (p, id) => {
    await until(async () => (await p.here.message(id)) !== null, 'the message arrives')
    return (await p.here.message(id)).mentions.map((m) => m.name)
  }
  const tag = (from, to, more = {}) => from.here.send({ room, text: `hey @${to.account.name}`, mentions: [{ key: to.key, name: to.account.name }], ...more })
  return { ...people, all, room, news, seen, tag, client }
}

test('somebody who is tagged hears of it until they have seen it', async (t) => {
  const { ann, bob, cat, room, news, seen, tag } = await group(t)
  const first = await tag(ann, bob)
  await until(async () => (await bob.mentions()).length === 1, 'bob hears of it')
  const [m] = await bob.mentions()
  t.alike([m.id, m.room, m.from, m.name, m.text], [first, room, ann.key, 'Ann', 'hey @Bob'])
  for (const p of [ann, bob, cat]) t.alike(await seen(p, first), ['Bob'])
  t.alike([...(await ann.mentions()), ...(await cat.mentions())], [], 'nobody else')

  // Reading further down does not count for it.
  await bob.here.markRead({ room })
  t.is((await bob.mentions()).length, 1)
  await bob.here.markMentions({ ids: [first] })
  t.alike(await bob.mentions(), [])

  // A mention that comes in by editing, and one that goes. One in a comment, from an earlier version, is
  // not shown.
  const post = await ann.here.send({ room: news, text: 'news' })
  const later = await cat.here.send({ room, text: 'look' })
  await until(async () => (await cat.here.message(post)) !== null, 'the post arrives')
  const mentions = [{ key: bob.key, name: 'Bob' }]
  await comment(cat.here, { room: news, parent: post, text: 'look @Bob', mentions })
  await until(async () => (await bob.here.message(later)) !== null, 'the message arrives')
  t.alike(await bob.mentions(), [])
  await cat.here.edit({ id: later, text: 'look @Bob', mentions })
  await until(async () => (await bob.mentions()).length > 0, 'bob hears of it')
  t.alike((await bob.mentions()).map((m) => m.id), [later])
  await cat.here.edit({ id: later, text: 'look @Bob', mentions: [] })
  await until(async () => (await bob.mentions()).length === 0, 'taken back')

  // A new name shows in old tags.
  await bob.setProfile({ name: 'Robert' })
  await until(async () => (await ann.here.message(first)).text === 'hey @Robert', 'the name is up to date')
  t.alike(await seen(ann, first), ['Robert'])
  const gone = await tag(cat, bob)
  await until(async () => (await bob.mentions()).length === 1, 'bob hears of it')
  await cat.here.remove({ id: gone })
  await until(async () => (await bob.mentions()).length === 0, 'a removed message')
})

test('tags do not work between two people of whom one blocked the other', async (t) => {
  const { ann, bob, cat, room, seen, tag } = await group(t)
  // Ann runs the community, so it is about the two others.
  const old = await tag(ann, cat)
  const both = await ann.here.send({ room, text: '@Bob and @Cat', mentions: [{ key: bob.key, name: 'Bob' }, { key: cat.key, name: 'Cat' }] })
  t.alike(await seen(bob, old), ['Cat'])
  await until(async () => (await bob.mentions()).length === 1, 'bob hears of his')
  await bob.chatBlock({ key: cat.key, on: true })
  for (const [p, other, own] of [[bob, cat, 'Bob'], [cat, bob, 'Cat']]) {
    const members = async () => (await p.state({ selected: p.home })).communities[0].members.map((m) => m.key)
    await until(async () => !(await members()).includes(other.key), 'not in the list of the other')
    t.alike(await seen(p, both), [own], 'by anybody')
    t.is((await p.here.message(both)).text, '@Bob and @Cat', 'the names stay')
  }
  t.alike(await seen(ann, both), ['Bob', 'Cat'], 'for others they work')
  const his = await tag(bob, cat)
  t.alike(await seen(ann, his), [], 'a name that he still had in his draft')
  t.absent((await cat.mentions()).some((m) => m.id === his))

  await bob.chatBlock({ key: cat.key, on: false })
  await until(async () => (await seen(cat, both)).length === 2, 'it works again')
  await until(async () => (await seen(bob, old)).length === 1, 'for both')
  const late = await tag(bob, cat)
  await until(async () => (await cat.mentions()).some((m) => m.id === late), 'and she is told')
})

test('whoever takes no private messages can still be tagged, and tag others', async (t) => {
  const { ann, bob, tag } = await group(t)
  await bob.setTakes({ on: false })
  await tag(ann, bob)
  await tag(bob, ann)
  for (const p of [ann, bob]) await until(async () => (await p.mentions()).length === 1, 'is told')
  t.pass()
})

test('mentions that were seen are seen on all devices, and after a restart', async (t) => {
  const { ann, bob, client, tag } = await group(t)
  const phone = await client('phone', FAST)
  const id = await phone.link({ code: await bob.here.createLinkCode() })
  await until(async () => (await phone.state()).communities[0]?.status === 'ready', 'the phone joins')
  const [first, second] = [await tag(ann, bob), await tag(ann, bob)]
  const onPhone = async () => (await phone.state()).communities[0].mentions.map((m) => m.id)
  await until(async () => (await onPhone()).length === 2, 'both on the phone')
  await until(async () => (await bob.mentions()).length === 2, 'both here')
  await phone.get(id).markMentions({ ids: [first] })
  await until(async () => (await bob.mentions()).length === 1, 'one is seen')
  t.alike((await bob.mentions()).map((m) => m.id), [second])
  await bob.stop()
  const again = await client('bob', FAST)
  await until(async () => (await again.state()).communities[0].status === 'ready', 'bob is back')
  t.alike((await again.state()).communities[0].mentions.map((m) => m.id), [second])
})
