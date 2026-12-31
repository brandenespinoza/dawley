const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { setup, until, forge, synced, pollsIn } = require('./helpers')
const box = require('../lib/crypto')

const opts = { timeout: 120000 }
const options = (...texts) => texts.map((text) => ({ text }))
const pollOf = async (peer, id) => (await peer.message(id)).poll
const pick = async (peer, id, ...texts) => {
  const poll = await pollOf(peer, id)
  return peer.vote({ id, choices: poll.options.filter((o) => texts.includes(o.text)).map((o) => o.id) })
}
const count = async (peer, id) =>
  Object.fromEntries((await pollOf(peer, id)).options.map((o) => [o.text, o.votes]))

test('polls: one vote each, which can be changed or taken back', opts, async (t) => {
  const { community, device } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const phone = await device(ana, 'ana-phone')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben, phone)
  const id = await ana.createPoll({ room, question: 'Lunch?', options: options('Pizza', 'Soup'), revote: true })
  await synced(owner, ana, ben, phone)

  t.alike(await count(ben, id), { Pizza: null, Soup: null }, 'results are hidden until you vote')
  t.alike(await count(ana, id), { Pizza: 0, Soup: 0 }, 'the creator sees them at once')
  await pick(ben, id, 'Pizza')
  await synced(owner, ana, ben, phone)
  t.alike(await count(ben, id), { Pizza: 1, Soup: 0 })
  t.is((await pollOf(owner, id)).voters, 1)
  await t.exception(ben.vote({ id, choices: ['0', '1'] }), /not be counted/)
  await t.exception(owner.pollVoters({ id }), /not shown yet/, 'not before voting')
  t.is((await ben.pollVoters({ id }))[0].voters[0].name, 'ben', 'anyone who voted sees who voted')

  // The same person on two devices still has one vote.
  await pick(ana, id, 'Pizza')
  await synced(owner, ana, ben, phone)
  await pick(phone, id, 'Soup')
  await synced(owner, ana, ben, phone)
  t.alike(await count(ana, id), { Pizza: 1, Soup: 1 })
  t.is((await pollOf(ana, id)).voters, 2)

  await ben.vote({ id, choices: [] })
  await synced(owner, ana, ben, phone)
  t.alike(await count(ana, id), { Pizza: 0, Soup: 1 })
  t.is((await pollOf(ben, id)).voted, false)

  await t.exception(ben.closePoll({ id }), /cannot end/)
  await ana.closePoll({ id })
  await synced(owner, ana, ben, phone)
  t.alike(await count(ben, id), { Pizza: 0, Soup: 1 }, 'everyone sees the results of a closed poll')
  await t.exception(pick(ben, id, 'Pizza'), /has ended/)
  await forge(ben, { t: 'vote', id, choices: ['0'], ts: 1 })
  await synced(owner, ana, ben, phone)
  t.is((await pollOf(owner, id)).voters, 1, 'a closed poll takes no forged votes')
  await t.exception(ana.edit({ id, text: 'x' }), /cannot be edited/)
  t.is((await owner.search({ text: 'soup' })).length, 1)
  t.is((await pollsIn(owner, room)).length, 1)
  t.is((await owner.state()).rooms[0].last.poll.question, 'Lunch?')

  await ana.remove({ id })
  await synced(owner, ana, ben, phone)
  t.is((await pollsIn(owner, room)).length, 0)
  t.is((await owner._list('vote/')).length, 0, 'votes go with the poll')
  t.alike([owner, ana, ben, phone].flatMap((p) => p.errors), [])
})

test('quizzes: fixed votes, answers and explanation only afterwards', opts, async (t) => {
  const { community, root } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'channel', name: 'News' })
  await synced(owner, ana)
  const file = path.join(root, 'a.png')
  fs.writeFileSync(file, box.randomBytes(100))
  const image = (name) => ({ path: file, name, type: 'image/png' })
  const quiz = {
    room, question: 'Primes?', description: 'Pick all', quiz: true, multiple: true, shuffle: true,
    file: image('q.png'), explanation: 'Four is two squared', explanationFile: image('e.png'),
    options: [{ text: '2', correct: true, file: image('two.png') }, { text: '3', correct: true }, { text: '4' }]
  }
  await t.exception(ana.createPoll(quiz), /cannot post/)
  await t.exception(owner.createPoll({ ...quiz, multiple: false }), /only one/)
  await t.exception(owner.createPoll({ ...quiz, options: options('a', 'b') }), /correct answer/)
  await t.exception(owner.createPoll({ ...quiz, options: options('a', 'A') }), /same/)
  const id = await owner.createPoll({ ...quiz, open: true })
  await synced(owner, ana)

  const before = await ana.message(id)
  t.is(before.text, 'Pick all')
  t.is(before.poll.canAdd, false, 'nobody adds options to a quiz')
  t.is(before.files[before.poll.file].name, 'q.png')
  t.is(before.files[before.poll.options.find((o) => o.text === '2').file].name, 'two.png')
  t.is(before.poll.explanation, '')
  t.is(before.poll.explanationFile, null)
  t.ok(before.poll.options.every((o) => o.correct === null), 'answers are not given away')
  t.alike((await ana.message(id)).poll, before.poll, 'the order stays the same')

  await pick(ana, id, '2', '4')
  const after = await pollOf(ana, id)
  t.is(after.explanation, 'Four is two squared')
  t.is((await ana.message(id)).files[after.explanationFile].name, 'e.png')
  t.alike(after.options.filter((o) => o.correct).map((o) => o.text).sort(), ['2', '3'])
  t.is(after.canVote, false)
  await synced(owner, ana)
  t.is((await owner.pollVoters({ id })).find((o) => o.text === '4').voters[0].name, 'ana', 'also in channels')
  await t.exception(pick(ana, id, '2', '3'), /not be counted/)
})

test('voters, added options and hidden results', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana, ben] = await community('ana', 'ben')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  const id = await owner.createPoll({
    room, question: 'Colour?', options: options('Red'), open: true, multiple: true, revote: true, hide: true
  })
  await synced(owner, ana, ben)

  // Two people add an option at the same time, and vote for it before they hear from each other.
  const add = async (peer, text) => {
    await peer.addOption({ id, text })
    await pick(peer, id, 'Red', text)
  }
  await Promise.all([add(ana, 'Blue'), add(ben, 'Green')])
  await synced(owner, ana, ben)
  t.alike(await count(owner, id), { Red: 2, Blue: 1, Green: 1 })
  t.alike(await count(ana, id), { Red: null, Blue: null, Green: null }, 'hidden even after voting')
  await t.exception(ana.pollVoters({ id }), /not shown/)
  await t.exception(ana.addOption({ id, text: 'red' }), /already there/)
  const blue = (await owner.pollVoters({ id })).find((o) => o.text === 'Blue')
  t.alike(blue.voters.map((v) => v.name), ['ana'])
  t.alike((await owner.state()).votes.map((v) => v.name).sort(), ['ana', 'ben'])
  t.is((await ana.state()).votes.length, 0)

  // An option somebody else voted for can no longer be taken back by the person who added it.
  const optionId = async (text) => (await pollOf(owner, id)).options.find((o) => o.text === text).id
  await pick(ben, id, 'Blue')
  await synced(owner, ana, ben)
  t.is((await pollOf(ana, id)).options.find((o) => o.text === 'Blue').canDelete, false)
  await t.exception(ana.deleteOption({ id, option: await optionId('Blue') }))
  await owner.deleteOption({ id, option: await optionId('Blue') })
  await synced(owner, ana, ben)
  t.alike(await count(owner, id), { Red: 1, Green: 0 })
  t.is((await pollOf(owner, id)).voters, 1, 'a vote only for that option is gone')
  await ben.deleteOption({ id, option: await optionId('Green') })
  await synced(owner, ana, ben)
  await owner.closePoll({ id })
  await synced(owner, ana, ben)
  t.alike(await count(ana, id), { Red: 1 })
  t.is((await ana.pollVoters({ id }))[0].voters[0].name, 'ana')
  t.alike([owner, ana, ben].flatMap((p) => p.errors), [])
})

test('time limits, and input from a modified app', opts, async (t) => {
  const { community } = await setup(t)
  const [owner, ana] = await community('ana')
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana)
  const base = { room, question: 'Now?', options: options('Yes', 'No') }
  await t.exception(owner.createPoll({ ...base, closes: Date.now() - 1 }), /future/)
  await t.exception(owner.createPoll({ ...base, closes: Date.now() + 1e11 }), /31 days/)
  const closes = Date.now() + 6500
  const id = await owner.createPoll({ ...base, closes, revote: true })
  await synced(owner, ana)
  await pick(ana, id, 'Yes')
  t.is((await pollOf(ana, id)).closed, false)

  const { epoch } = await owner._meta()
  const sealed = { epoch, box: box.seal({ text: 5, files: [], poll: { options: [null, { text: {} }], file: 9 } }, await owner._key(epoch)) }
  const odd = box.randomId()
  for (const op of [
    { t: 'message', id: box.randomId(), room, ts: 1, ...sealed, poll: 7 },
    { t: 'message', id: box.randomId(), room, ts: 1, ...sealed, poll: { options: 13 } },
    { t: 'message', id: box.randomId(), room, ts: 1, ...sealed, poll: { options: 1e9 } },
    { t: 'message', id: odd, room, ts: 1, ...sealed, text: '', poll: { options: 3 } },
    { t: 'vote', id, choices: ['0', '1'], ts: 1 },
    { t: 'vote', id, choices: ['0', '0'], ts: 1 },
    { t: 'vote', id, choices: [{}], ts: 1 },
    { t: 'vote', id, choices: 'no', ts: 1 },
    { t: 'vote', id, choices: ['7'], ts: 1 },
    { t: 'vote', id, choices: ['1'] },
    { t: 'vote', id: null, choices: ['1'], ts: 1 },
    { t: 'poll-close', id },
    { t: 'edit', id, ...sealed },
    { t: 'option-add', id, option: box.randomId(), ts: 1, ...sealed },
    { t: 'option-add' },
    { t: 'option-delete', id, option: '0' },
    { t: 'option-delete', id: 3 }
  ]) {
    await forge(ana, op)
  }
  await synced(owner, ana)
  t.alike(await count(owner, id), { Yes: 1, No: 0 })
  t.is((await pollsIn(owner, room)).length, 2, 'only the odd but countable poll got in')
  t.is((await pollOf(owner, odd)).options[2].text, 'Unreadable option')
  await owner.search({ text: 'x' })

  let updated = 0
  await until(() => Date.now() > closes - 300)
  ana.on('update', () => updated++)
  await until(() => updated && Date.now() > closes, 'the app is told that time is up')
  t.is((await pollOf(ana, id)).closed, true)
  await t.exception(pick(ana, id, 'No'), /has ended/)
  await forge(ana, { t: 'vote', id, choices: ['1'], ts: Date.now() })
  await synced(owner, ana)
  t.alike(await count(owner, id), { Yes: 1, No: 0 })
  t.alike([...owner.errors, ...ana.errors], [])
})
