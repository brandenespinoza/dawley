const test = require('brittle')
const { setup, until } = require('./helpers')
const { tagsIn, renewTags } = require('../lib/mentions')

const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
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
  const news = await people.ann.here.createRoom({ kind: 'channel', name: 'News', comments: true })
  for (const p of all) await until(async () => (await p.state()).communities[0].rooms.length === 2, 'sees the rooms')
  // How a message looks to somebody: whom its tags link to.
  const seen = async (p, id) => {
    await until(async () => (await p.here.message(id)) !== null, 'the message arrives')
    return (await p.here.message(id)).mentions.filter((m) => !m.off).map((m) => m.name)
  }
  const tag = (from, to, more = {}) => from.here.send({ room, text: `hey @${to.account.name}`, mentions: [{ key: to.key, name: to.account.name }], ...more })
  return { ...people, all, room, news, seen, tag, client }
}

test('somebody who is tagged hears of it until they have seen it', async (t) => {
  const { ann, bob, cat, room, news, seen, tag } = await group(t)
  const first = await tag(ann, bob)
  await until(async () => (await bob.mentions()).length === 1, 'bob hears of it')
  const [m] = await bob.mentions()
  t.alike([m.id, m.room, m.parent, m.from, m.name, m.text], [first, room, null, ann.key, 'Ann', 'hey @Bob'])
  for (const p of [ann, bob, cat]) t.alike(await seen(p, first), ['Bob'])
  t.alike([...(await ann.mentions()), ...(await cat.mentions())], [], 'nobody else')

  // Reading further down does not count for it.
  await bob.here.markRead({ room })
  t.is((await bob.mentions()).length, 1)
  await bob.here.markMentions({ ids: [first] })
  t.alike(await bob.mentions(), [])

  // Comments, with a mention that comes in by editing, and one that goes.
  const post = await ann.here.send({ room: news, text: 'news' })
  await until(async () => (await cat.here.message(post)) !== null, 'the post arrives')
  const comment = await cat.here.send({ room: news, parent: post, text: 'look' })
  await until(async () => (await bob.here.message(comment)) !== null, 'the comment arrives')
  t.alike(await bob.mentions(), [])
  await cat.here.edit({ id: comment, text: 'look @Bob', mentions: [{ key: bob.key, name: 'Bob' }] })
  await until(async () => (await bob.mentions())[0]?.parent === post, 'in a comment')
  await cat.here.edit({ id: comment, text: 'look @Bob', mentions: [] })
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

for (const way of ['ignore', 'nobody']) {
  test('tags do not work with somebody who wants none: ' + way, async (t) => {
    const { ann, bob, cat, seen, tag } = await group(t)
    const old = await tag(cat, bob)
    t.alike(await seen(ann, old), ['Bob'])
    t.alike(await seen(bob, await tag(cat, ann)), ['Ann'])
    // Bob wants none from Ann, or none at all.
    const set = (on) => (way === 'ignore' ? bob.chatIgnore({ key: ann.key, on }) : bob.setTakes({ on: !on }))
    await set(true)
    const offered = async (p) => (await p.state({ selected: p.home })).communities[0].members.filter((m) => m.canTag && m.key !== p.key).map((m) => m.name).sort()
    await until(async () => !(await offered(ann)).includes('Bob'), 'she is not offered him')
    t.alike(await offered(ann), ['Cat'])
    t.alike(await offered(bob), way === 'ignore' ? ['Cat'] : [], 'nor he her')
    if (way === 'ignore') t.alike(await offered(cat), ['Ann', 'Bob'])
    await until(async () => (await seen(ann, old)).length === 0, 'on her screen no tag of him works, whoever wrote it')
    t.is((await ann.here.message(old)).text, 'hey @Bob', 'the name stays as text')
    if (way === 'ignore') t.alike(await seen(cat, old), ['Bob'], 'others see it as usual')

    const hers = await tag(ann, bob)
    const his = await tag(bob, ann)
    for (const p of [ann, bob, cat]) for (const id of [hers, his]) t.alike(await seen(p, id), [], 'for nobody')
    t.absent((await bob.mentions()).some((m) => m.from === ann.key), 'he is not told')
    t.absent((await ann.mentions()).some((m) => m.from === bob.key), 'nor is she')
    const other = await tag(cat, ann)
    t.alike(await seen(bob, other), way === 'ignore' ? [] : ['Ann'], 'and the other way round')
    if (way === 'ignore') {
      const id = await tag(cat, bob)
      await until(async () => (await bob.mentions()).some((m) => m.id === id), 'others still reach him')
    }

    await set(false)
    await until(async () => (await seen(ann, old)).length === 1, 'it works again')
    const late = await tag(ann, bob)
    await until(async () => (await bob.mentions()).some((m) => m.id === late), 'and he is told')
    t.alike(await seen(cat, hers), [], 'what she wrote meanwhile stays as it is')
  })
}

test('a tag by an app that has not heard of it yet reaches nobody, also not later', async (t) => {
  const { ann, bob, seen, tag } = await group(t)
  await bob.chatIgnore({ key: ann.key, on: true })
  ann.here.tags = { canTag: () => true, showsTag: () => true }
  const id = await tag(ann, bob)
  t.alike(await seen(bob, id), [])
  await wait(300)
  t.alike(await bob.mentions(), [])
  await bob.chatIgnore({ key: ann.key, on: false })
  t.alike(await bob.mentions(), [])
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
