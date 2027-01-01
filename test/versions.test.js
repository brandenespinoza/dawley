// The last published version and this one in the same community, because people don't all update at once.
// See also same-rules.js, which compares how the two read whatever the other tests write.
const fs = require('fs')
const path = require('path')
const test = require('brittle')
const { setup, until, texts, synced, met } = require('./helpers')
const Client = require('../lib/client')
const rules = require('../lib/rules')
const { LEVEL } = rules
const released = require('./released')
const checkRules = require('./same-rules')

const old = released()
const name = old ? old.version : 'the last published version'
const opts = { timeout: 180000, skip: !old }
const Old = old && require(path.join(old.dir, 'lib', 'client.js'))
const newRules = old && LEVEL > require(path.join(old.dir, 'lib', 'rules.js')).LEVEL

const oldForwards = old && !require(path.join(old.dir, 'lib', 'client.js')).prototype.forward

const FAST = { postTimes: { deposit: 300, retry: [200, 400, 800], refused: 1000 } }
const image = (text, size = 100) => ({ type: 'image/webp', data: Buffer.alloc(size, text).toString('base64') })

// The only community that a device is in.
const at = (p) => p.get(p.entries[0].id)
const status = async (p) => (await p.state()).communities[0]?.status
const ready = (p) =>
  until(async () => {
    const [c] = (await p.state()).communities
    return c && c.status === 'ready' && !c.locked
  }, 'being in the community')
const agree = (...people) => synced(...people.map(at))

async function world(t) {
  const { client, root } = await setup(t)
  const start = (name, App) => client(name, { App, ...FAST })
  const join = async (host, name, App) => {
    const p = await start(name, App)
    await p.join({ invite: await at(host).createInvite({ label: name }), name })
    await ready(p)
    return p
  }
  const update = async (p, name) => {
    await p.stop()
    return start(name, Client)
  }
  const file = path.join(root, 'photo.png')
  fs.writeFileSync(file, Buffer.alloc(100000, 'photo'))
  const photo = { path: file, name: 'photo.png', type: 'image/png' }
  return { start, join, update, photo }
}

// Uses everything that people share, with the owner and Ben on one version, and Ana and Cleo on the other.
async function use(t, { owner, ana, ben, cleo, photo }) {
  const all = [owner, ana, ben, cleo]
  const everyone = async (check, what) => {
    for (const p of all) await until(() => check(at(p), p), what)
  }
  const own = (p) => p.account.member
  const member = async (p, key) => (await p.state()).members.find((m) => m.key === key)
  const data = async (p, id) => id && (await p.picture({ id })).data
  const bytes = fs.readFileSync(photo.path).toString('base64')

  // Roles, and what the community looks like.
  await at(owner).setRole({ key: own(ana), role: 'admin' })
  await at(owner).setRole({ key: own(ben), role: 'mod' })
  await agree(...all)
  // Versions before 0.4.2 list rooms in sections. For them, that stays when a newer one changes the room.
  const [older, newer] = at(ana).addSection ? [ana, owner] : [owner, ana]
  const section = at(older).addSection ? await at(older).addSection({ name: 'Town' }) : null
  await agree(...all)
  const room = await at(older).createRoom({ kind: 'room', name: 'Lobby', section })
  const news = await at(ana).createRoom({ kind: 'channel', name: 'News', about: 'What is new' })
  await at(owner).setIcon({ picture: image('icon', 50000) })
  await agree(...all)
  await at(newer).editRoom({ id: room, name: 'General' })
  await at(newer).moveRoom({ id: news, before: room })
  await at(ana).setCommunity({ name: 'Village' })
  await at(ana).setBanner({ picture: image('banner') })
  await ana.setPicture({ picture: image('ana') })
  await ben.setPicture({ picture: image('ben') })
  await cleo.setBio({ bio: 'I like tea' })
  await everyone(async (p) => {
    const s = await p.state()
    const [ofAna, ofBen, ofCleo] = await Promise.all([ana, ben, cleo].map((x) => member(p, own(x))))
    return (
      s.community === 'Village' && s.rooms.length === 2 && s.rooms.find((r) => r.id === room).name === 'General' &&
      (s.sections
        ? s.sections[0].name === 'Town' && s.rooms.find((r) => r.id === room).section === section
        : s.rooms.find((r) => r.id === news).place === 0) &&
      s.rooms.find((r) => r.id === news).about === 'What is new' &&
      (await data(p, s.icon)) === image('icon', 50000).data && (await data(p, s.banner)) === image('banner').data &&
      ofAna.role === 'admin' && (await data(p, ofAna.picture)) === image('ana').data &&
      ofBen.role === 'mod' && (await data(p, ofBen.picture)) === image('ben').data &&
      ofCleo.bio === 'I like tea'
    )
  }, 'everyone sees the same community')

  // Posts, files, reactions and polls.
  const hello = await at(owner).send({ room, text: 'hello', files: [photo] })
  await agree(...all)
  const answer = await at(ana).send({ room, text: 'hi', reply: hello, files: [photo] })
  const post = await at(ana).send({ room: news, text: 'post' })
  await agree(...all)
  await at(ben).react({ id: post, emoji: '🎉', on: true })
  await at(cleo).react({ id: hello, emoji: '👍', on: true })
  await at(owner).edit({ id: hello, text: 'hello all' })
  await at(ben).pin({ id: hello, on: true })
  const polls = []
  for (const p of [ben, cleo]) {
    const question = { room, question: 'Lunch?', options: [{ text: 'Soup' }, { text: 'Rice' }], open: true }
    polls.push(await at(p).createPoll(question))
  }
  await agree(...all)
  for (const id of polls) {
    const cake = await at(ana).addOption({ id, text: 'Cake' })
    await agree(...all)
    await at(owner).vote({ id, choices: [cake] })
    await at(ana).vote({ id, choices: ['0'] })
    await agree(...all)
  }
  await at(ben).closePoll({ id: polls[0] })
  await at(cleo).closePoll({ id: polls[1] })
  await agree(...all)
  await everyone(async (p) => {
    const { messages } = await p.messages({ room })
    const [first, second] = [hello, answer].map((id) => messages.find((m) => m.id === id))
    const results = await Promise.all(polls.map(async (id) => (await p.message(id)).poll))
    return (
      first.text === 'hello all' && first.reactions[0].emoji === '👍' && second.reply.text === 'hello all' &&
      (await p.state()).rooms.find((r) => r.id === room).pin.id === hello &&
      (await p.message(post)).reactions[0]?.emoji === '🎉' &&
      results.every((poll) => poll.question === 'Lunch?' && poll.options.map((o) => o.text + o.votes).join() === 'Soup1,Rice0,Cake1')
    )
  }, 'everyone reads the same posts and polls')
  if (!oldForwards && rules.LEVEL >= 5) {
    // Something added to a forward is a reply to it for whoever has 0.4.1.
    await until(async () => rules.levelOf(await at(newer)._meta()) >= 5, 'the rules for that apply')
    const passed = await at(newer).forward({ id: hello, room: news, text: 'see this' })
    await everyone(async (p) => {
      const shown = (await p.messages({ room: news })).messages
      const last = shown.at(-1)
      return last.id === passed && (last.carried ? last.carried.text === 'hello all' : last.reply?.text === 'hello all' && shown.at(-2).forward.name === 'owner')
    }, 'everyone sees both parts')
  }
  for (const p of all) {
    for (const id of [hello, answer]) t.is((await at(p).readImage({ id, index: 0 })).data, bytes, 'everyone can open the files')
  }

  // Moderation, across versions in both directions.
  const rude = await at(cleo).send({ room, text: 'rude' })
  const spam = await at(ben).send({ room, text: 'spam' })
  await agree(...all)
  await at(cleo).report({ id: spam })
  for (const p of [owner, ana]) {
    await until(async () => (await at(p).state()).reports?.some((r) => r.post.text === 'spam'), 'the report arrives')
  }
  await at(ana).remove({ id: spam })
  await at(ben).remove({ id: rude })
  await at(ben).removePicture({ key: own(cleo) })
  await agree(...all)
  await everyone(async (p) => {
    const shown = await texts(p, room)
    return !shown.includes('rude') && !shown.includes('spam') && (await member(p, own(cleo))).bio === ''
  }, 'what was removed is gone for everyone')

  // Private messages.
  for (const [from, to, text] of [[owner, ana, 'private one'], [cleo, ben, 'private two']]) {
    await from.chatSend({ key: own(to), text })
    await until(async () => (await to.state()).chats.some((c) => c.key === own(from) && c.status === 'request'), 'the request')
    await to.chatAccept({ key: own(from) })
    await until(async () => (await from.state()).chats.find((c) => c.key === own(to)).status === 'open', 'the answer')
    const id = await to.chatSend({ key: own(from), text: 'answer', files: [photo] })
    await until(() => from.chat({ key: own(to) }).messages.length === 2, 'the message with a file')
    const read = () => from.chatReadImage({ key: own(to), id, index: 0 }).then((file) => file.data === bytes)
    await until(read, 'the private file')
    await from.chatReact({ key: own(to), id, emoji: '🔥', on: true })
    await until(() => to.chat({ key: own(from) }).messages[1].reactions[0]?.emoji === '🔥', 'the reaction')
  }
  return { room, hello, bytes }
}

// Someone leaves and someone is banned. The rest get a new community key, and it has to reach everybody.
async function part(t, { by, banned, left, rest, room }) {
  await at(by).removeMember({ key: banned.account.member, posts: true })
  await until(async () => (await status(banned)) === 'removed', 'the ban arrives')
  await agree(...rest, left)
  await left.leave({ id: left.entries[0].id, purge: true })
  for (const p of rest) {
    await until(async () => (await at(p).state()).members.length === rest.length, 'they are gone')
    await until(async () => !(await at(p)._meta()).rotate, 'the key is replaced')
  }
  await agree(...rest)
  for (const p of rest) await at(p).send({ room, text: 'still here' })
  await agree(...rest)
  for (const p of rest) {
    const shown = (await at(p).messages({ room })).messages
    t.is(shown.filter((m) => m.text === 'still here' && !m.locked).length, rest.length, 'the rest can read each other')
  }
}

const noErrors = (t, ...people) => t.alike(people.flatMap((p) => p.errors.map((e) => e.stack)), [])

test(`a community from ${name} goes on while people update one by one`, opts, async (t) => {
  const { start, join, update, photo } = await world(t)
  let owner = await start('owner', Old)
  await owner.create({ community: 'Test', name: 'owner' })
  await ready(owner)
  const ana = await join(owner, 'ana', Client)
  let ben = await join(owner, 'ben', Old)
  const cleo = await join(owner, 'cleo', Client)
  const { room, hello, bytes } = await use(t, { owner, ana, ben, cleo, photo })
  // Not the same for both, because the owner sees that something was removed.
  const before = { owner: await texts(at(owner), room), ben: await texts(at(ben), room) }
  const posted = (text) => Object.values(before).forEach((list) => list.push(text))
  const chat = ben.chat({ key: cleo.account.member }).messages.map((m) => m.text)

  noErrors(t, owner)
  owner = await update(owner, 'owner')
  await ready(owner)
  if (newRules) {
    await until(async () => (await status(ben)) === 'update-needed', 'the old version stops')
    await agree(owner, ana, cleo)
  } else {
    await agree(owner, ana, ben, cleo)
    await at(ben).send({ room, text: 'not updated yet' })
    await agree(owner, ana, ben, cleo)
    posted('not updated yet')
  }
  await until(async () => (await at(owner).state()).canTheme, 'the new rules apply')
  await at(owner).setTheme({ theme: 'plum' })
  await at(owner).send({ room, text: 'updated' })
  posted('updated')

  noErrors(t, ben)
  ben = await update(ben, 'ben')
  await ready(ben)
  await agree(owner, ana, ben, cleo)
  for (const [name, p] of Object.entries({ owner, ben })) {
    t.alike(await texts(at(p), room), before[name], 'nothing is lost in the update')
    t.is((await at(p).readImage({ id: hello, index: 0 })).data, bytes, 'the files are there')
  }
  t.alike(ben.chat({ key: cleo.account.member }).messages.map((m) => m.text), chat, 'the private messages are there')
  for (const p of [owner, ana, ben, cleo]) t.is((await at(p).state()).theme, 'plum')
  await part(t, { by: ben, banned: cleo, left: ana, rest: [owner, ben], room })
  noErrors(t, owner, ana, ben)
})

test(`${name} joins a community of this version`, opts, async (t) => {
  const { start, join, photo } = await world(t)
  const owner = await start('owner', Client)
  await owner.create({ community: 'Test', name: 'owner' })
  await ready(owner)
  if (newRules) {
    await until(async () => (await at(owner)._meta()).level === LEVEL, 'the new rules apply')
    const late = await start('late', Old)
    late.join({ invite: await at(owner).createInvite({ label: 'Late' }), name: 'late' }).catch(() => {})
    await until(async () => (await status(late)) === 'update-needed', 'it hears that it needs an update')
    return noErrors(t, owner, late)
  }
  const ana = await join(owner, 'ana', Old)
  const ben = await join(owner, 'ben', Client)
  const cleo = await join(owner, 'cleo', Old)
  const { room } = await use(t, { owner, ana, ben, cleo, photo })
  await part(t, { by: ana, banned: ben, left: cleo, rest: [owner, ana], room })
  noErrors(t, owner, ana, cleo)
})

test(`${name} gets a forward in a private message once it is updated`, { ...opts, skip: opts.skip || !oldForwards }, async (t) => {
  const { start, update } = await world(t)
  const ana = await start('ana', Client)
  await ana.create({ community: 'Test', name: 'ana' })
  await ready(ana)
  let ben = await start('ben', Old)
  await ben.create({ community: 'Other', name: 'ben' })
  await ready(ben)
  const other = await ana.join({ invite: await at(ben).createInvite({ label: 'ana' }) })
  await until(async () => (await ana.state()).communities.find((c) => c.id === other).status === 'ready')
  const [a, b] = [ana.account.member, ben.account.member]
  await met(ben, ana)
  await until(() => ana.chatSend({ key: b, text: 'hi' }).then(() => true), 'ana can write')
  await until(() => ben.chat({ key: a }).status === 'request')
  await ben.chatAccept({ key: a })
  await until(() => ana.chat({ key: b }).status === 'open')
  const room = await at(ana).createRoom({ kind: 'room', name: 'General' })
  const id = await at(ana).send({ room, text: 'passed on' })
  await ana.forward({ community: ana.entries[0].id, id, chat: b })
  await ana.chatSend({ key: b, text: 'and more' })
  await until(() => ben.chat({ key: a }).messages.some((m) => m.text === 'and more'), 'the rest arrives')
  t.absent(ben.chat({ key: a }).messages.some((m) => m.text === 'passed on'), 'it is not shown as words of ana')
  noErrors(t, ben)
  ben = await update(ben, 'ben')
  await until(() => ben.chat({ key: a }).messages.some((m) => m.forward && m.text === 'passed on'), 'it arrives after the update')
  noErrors(t, ana, ben)
})

test('the comparison notices when two versions read an operation differently', { timeout: 120000 }, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana)
  await ana.edit({ id: await ana.send({ room, text: 'one' }), text: 'two' })
  await synced(owner, ana)
  // A version that does not know how to edit.
  const known = (node) => rules.decode(node.value).t !== 'edit'
  const apply = (nodes, ...rest) => checkRules.apply(nodes.filter(known), ...rest)
  await t.exception(checkRules({ version: 'another', rules: { LEVEL, apply } }), /read "edit" differently/)
})
