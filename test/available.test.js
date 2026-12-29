const test = require('brittle')
const fs = require('fs')
const path = require('path')
const box = require('../lib/crypto')
const Copies = require('../lib/copies')
const { setup, until, synced } = require('./helpers')

const opts = { timeout: 120000 }
const KB = 1024
const FILE = 256 * KB // four chunks

const FAST = { spare: 0, rate: 1e9 }

async function start(t, copies) {
  const s = await setup(t)
  const [owner, ana] = await s.community('ana')
  const ben = await s.member(owner, 'ben', { copies: { ...FAST, ...copies } })
  await ben.setCopies({ on: true })
  const room = await owner.createRoom({ kind: 'room', name: 'General' })
  await synced(owner, ana, ben)
  const send = async (from, text, bytes = FILE) => {
    const file = path.join(s.root, text)
    fs.writeFileSync(file, box.randomBytes(bytes))
    const id = await from.send({ room, text, files: [{ path: file, name: text, type: 'application/pdf' }] })
    await synced(owner, ben)
    return id
  }
  const has = async (p, id) => {
    const at = await p._get('file/' + id)
    const { start, count } = at.files[0]
    return (await p._filesOf(at.device)).has(start, start + count)
  }
  // The interface offers nothing below 1 GB. Smaller limits keep this test small.
  const limit = async (p, files) => {
    await p._save({ copyMax: files * FILE })
    await p.copies.update()
  }
  return { ...s, owner, ana, ben, room, send, has, limit }
}

test('any member can keep copies of files for the others', opts, async (t) => {
  const { root, owner, ana, ben, send, has, peer } = await start(t)
  await ana.stop()
  t.is((await owner.state()).copies.on, false, 'off until someone turns it on')
  t.is((await owner.state()).copies.max, Copies.DEFAULT_MAX)
  await ben.setCopies({ on: false })
  const early = await send(owner, 'early')
  await new Promise((resolve) => setTimeout(resolve, 2000))
  t.absent(await has(ben, early), 'nothing is copied while it is off')

  await ben.setCopies({ on: true })
  await until(() => has(ben, early), 'older files are copied too')
  const late = await send(owner, 'late')
  await until(() => has(ben, late), 'and new ones')
  await until(async () => (await ben.state()).copies.used === 2 * FILE, 'it counts them')
  const { copies } = await ben.state()
  t.alike([copies.used, copies.full, copies.alert], [2 * FILE, false, false])
  await owner.stop()

  const ana2 = await peer('ana')
  const out = path.join(root, 'out')
  await until(() => ana2.saveFile({ id: late, index: 0, to: out }).then(() => true), 'ana gets it without its sender')
  t.ok(fs.readFileSync(out).equals(fs.readFileSync(path.join(root, 'late'))))
  await t.exception(ben.setCopies({ on: true, max: 5 }), /at least 1 GB/)
})

test('copies leave out what the person reported', opts, async (t) => {
  let { root, room, ben, ana, owner, send, has, peer } = await start(t)
  const ids = [await send(ana, 'fine'), await send(ana, 'bad')]
  const [fine, bad] = ids
  for (const id of ids) await until(() => has(ben, id), 'both are copied')
  await until(async () => (await ben.message(bad)).canReport, 'reporting is possible')
  await ben.report({ id: bad })
  await until(async () => !(await has(ben, bad)), 'the copy is erased')
  await synced(owner, ana, ben)

  await ben.stop()
  ben = await peer('ben', { copies: FAST })
  const file = { path: path.join(root, 'fine'), name: 'later', type: 'application/pdf' }
  const later = await ana.send({ room, text: 'later', files: [file] })
  await until(() => has(ben, later), 'copying goes on')
  await synced(owner, ana, ben)
  await ben.copies.update()
  t.is(await has(ben, bad), false, 'and does not bring it back')
  t.is(await has(ben, fine), true)
  t.is(await has(ana, bad), true, 'others keep theirs')
})

test('the newest files that fit are kept, and the oldest dropped first', opts, async (t) => {
  let { ben, owner, send, has, limit, peer } = await start(t)
  const ids = []
  for (const name of ['1', '2', '3', '4']) ids.push(await send(owner, name))
  const kept = async () => (await Promise.all(ids.map((id) => has(ben, id)))).map(Number).join('')
  await limit(ben, 2)
  await until(async () => (await kept()) === '0011', 'the two newest')
  t.is((await ben.state()).copies.alert, true, 'the person hears that it is full')
  await ben.seenCopiesFull()
  t.is((await ben.state()).copies.alert, false, 'once')

  ids.push(await send(owner, '5'))
  await until(async () => (await kept()) === '00011', 'a new file replaces the oldest copy')
  t.is((await ben.state()).copies.used, 2 * FILE)
  t.is((await ben.state()).copies.alert, false)
  await limit(ben, 4)
  await until(async () => (await kept()) === '01111', 'more space brings older ones back')
  t.is((await ben.state()).copies.alert, true, 'still not everything fits')

  await ben.stop()
  ben = await peer('ben', { copies: FAST })
  await until(async () => (await ben.state()).copies.used === 4 * FILE, 'the same after a restart')
  await limit(ben, 1)
  await until(async () => (await kept()) === '00001', 'less space drops the oldest')
  await ben.setCopies({ on: true, max: null })
  await until(async () => (await kept()) === '11111', 'no limit')
  t.is((await ben.state()).copies.full, false)
})

test('turning it off erases the copies, but not what the person opened or sent', opts, async (t) => {
  const { root, ben, owner, send, has, limit } = await start(t)
  const used = (files, what) => until(async () => (await ben.state()).copies.used === files * FILE, what)
  const opened = await send(owner, 'opened')
  const copy = await send(owner, 'copy')
  const gone = await send(owner, 'gone')
  const own = await send(ben, 'own')
  await used(4, 'all files count')
  await ben.saveFile({ id: opened, index: 0, to: path.join(root, 'a') })
  await owner.remove({ id: gone })
  await used(3, 'a deleted one no longer does')
  t.is((await ben.state()).copies.mine, FILE)
  await ben.setCopies({ on: false })
  await until(async () => !(await has(ben, copy)), 'the copy is gone')
  t.ok(await has(ben, opened))
  t.ok(await has(ben, own))
  t.is((await ben.state()).copies.used, 2 * FILE)

  // Once it is no longer in use, an opened file makes room too, but never one of the person's own.
  await limit(ben, 1)
  t.ok(await has(ben, opened))
  ben.copies.opened.set(opened, 1)
  await ben.copies.update()
  t.absent(await has(ben, opened))
  await limit(ben, 0)
  t.ok(await has(ben, own))
})

test('copies are made slowly, but an opened file comes at once', opts, async (t) => {
  const { root, ben, owner, send, has } = await start(t, { rate: 64 * KB })
  const id = await send(owner, 'slow')
  await until(() => ben.copies.active.size === 1, 'it starts')
  const began = Date.now()
  await ben.saveFile({ id, index: 0, to: path.join(root, 'a') })
  t.ok(Date.now() - began < 1500)
  const next = await send(owner, 'next')
  await until(() => ben.copies.active.has(next), 'the next one starts')
  const since = Date.now()
  await until(() => has(ben, next), 'and ends')
  t.ok(Date.now() - since > 1500, 'four chunks take about four seconds')
})

test('nothing of a deleted file arrives after it was erased', opts, async (t) => {
  const { ana, ben, owner, send, has } = await start(t, { rate: 64 * KB })
  await ana.setCopies({ on: true })
  ana._clearFiles = async () => {} // so that somebody still has it
  const id = await send(owner, 'slow')
  await until(() => ben.copies.active.has(id), 'it starts')
  const file = (await ben._allFiles()).find((f) => f.id === id)
  const parts = async () => {
    let n = 0
    for (const { start, end } of file.ranges) for (let i = start; i < end; i++) n += await file.core.has(i)
    return n
  }
  await until(() => has(ana, id), 'Ana has it')
  await until(async () => (await parts()) >= 2, 'half of it is here')
  ben.copies.update = async () => {} // it has not looked at the files again yet
  await owner.remove({ id })
  await until(async () => (await parts()) === 0, 'it is erased')
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is(await parts(), 0)
})

test('a file that nobody has does not hold up the others, and a full disk stops copying', opts, async (t) => {
  const { ana, ben, owner, send, has } = await start(t, { stall: 300, retry: 1000 })
  await ben.setCopies({ on: false })
  const there = await send(owner, 'there')
  const lost = []
  for (let i = 0; i < 5; i++) lost.push(await send(ana, 'lost' + i))
  await synced(ana, owner)
  await ana.stop()
  await ben.setCopies({ on: true })
  await until(() => has(ben, there), 'the one that can be had')
  t.absent(await has(ben, lost[0]))

  ben.copies.options.spare = Infinity
  const late = await send(owner, 'late')
  await until(async () => (await ben.state()).copies.diskFull, 'the disk is full')
  t.absent(await has(ben, late))
  ben.copies.options.spare = 0
  await until(() => has(ben, late), 'it goes on once there is space')
  t.is((await ben.state()).copies.diskFull, false)
})

test('the still picture of a video comes without the video, and goes with it', opts, async (t) => {
  const { root, owner, ana, ben, room } = await start(t)
  const file = path.join(root, 'clip.mp4')
  fs.writeFileSync(file, box.randomBytes(FILE))
  const data = box.randomBytes(5000).toString('base64')
  const still = { type: 'image/jpeg', data, width: 640, height: 360, length: 12 }
  const video = { path: file, name: 'clip.mp4', type: 'video/mp4', still }
  await t.exception(owner.send({ room, files: [{ ...video, still: { ...still, data: box.randomBytes(65 * KB).toString('base64') } }] }), /too large/)
  // Files before and after it are not mixed up with it.
  const id = await owner.send({ room, files: [video, { path: file, name: 'b.mp4', type: 'video/mp4' }, video] })
  await synced(owner, ana, ben)
  const { files } = await ana.message(id)
  t.alike(files.map((f) => f.still && f.still.length), [12, null, 12])

  const at = await ana._get('file/' + id)
  const core = await ana._filesOf(at.device)
  const [{ start: from, count }] = at.files
  t.is(count, 5)
  for (const index of [0, 2]) t.alike(await ana.readStill({ id, index }), { type: 'image/jpeg', data })
  await t.exception(ana.readStill({ id, index: 1 }))
  await ana.copies.update()
  t.ok(await core.has(from + 4), 'it stays although the video is not here')
  t.absent(await core.has(from, from + 4))
  for (const index of [0, 1, 2]) t.is((await ana.readImage({ id, index })).data, fs.readFileSync(file).toString('base64'))

  const copy = await ben._filesOf(at.device)
  await until(async () => (await copy.has(from, from + 5)) && (await copy.has(at.files[2].start + 4)), 'copies include it')
  await until(async () => (await ben.state()).copies.used === 3 * FILE, 'but do not count it')
  await owner.remove({ id })
  await synced(owner, ana, ben)
  for (const c of [core, copy, owner.files]) await until(async () => !(await c.has(from + 4)), 'erased with the message')
})

test('what is known about a sound comes without it, also when it has no cover', opts, async (t) => {
  const { root, owner, ana, ben, room } = await start(t)
  const file = path.join(root, 'song.mp3')
  fs.writeFileSync(file, box.randomBytes(FILE))
  const data = box.randomBytes(5000).toString('base64')
  const still = { type: 'image/jpeg', data, width: 256, height: 256 }
  const sound = { title: 'Harbor Lights', artist: 'The Ferrymen', length: 215 }
  const song = { path: file, name: 'song.mp3', type: 'audio/mpeg' }
  const id = await owner.send({ room, files: [{ ...song, sound, still }, { ...song, sound: { title: 'x'.repeat(500), artist: 7, length: -1 } }, song] })
  await synced(owner, ana, ben)
  const { files } = await ana.message(id)
  t.alike(files.map((f) => f.sound), [sound, { title: 'x'.repeat(200), artist: '', length: null }, null])
  t.alike(await ana.readStill({ id, index: 0 }), { type: 'image/jpeg', data })
  const at = await ana._get('file/' + id)
  t.absent(await (await ana._filesOf(at.device)).has(at.files[0].start), 'the sound itself was not downloaded')
  for (const index of [0, 1, 2]) t.is((await ana.readImage({ id, index })).data, fs.readFileSync(file).toString('base64'))
})
