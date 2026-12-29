// Community icons and profile pictures.
//
// A picture is stored like a file, in the store of the device that uploaded it. What points to it,
// and opens it, is sealed together with the community's name or the person's name. The rules see
// neither, so whoever may change the name may change the picture, and nobody else.
//
// Every device fetches the pictures that are in use at once, so that they are there when whoever
// set them is offline, and erases those that are not in use any more.

const fs = require('fs')
const b4a = require('b4a')

const CHUNK = 64 * 1024
const MAX_FILE = 20 * 1024 * 1024 // for new files. Older versions allowed 100 MB
const MAX_PICTURE = 256 * 1024
const MAX_SIDE = 4096 // pixels of a still picture
const TYPES = ['image/webp', 'image/png', 'image/jpeg']

const isObject = (v) => typeof v === 'object' && v !== null
const isKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const isCount = (v) => Number.isSafeInteger(v) && v >= 0

// A picture that this person chose: { type, data }, with the data in base64. Null means none.
function checkPicture(picture, max = MAX_PICTURE) {
  if (picture === null) return null
  if (!isObject(picture) || !TYPES.includes(picture.type) || typeof picture.data !== 'string') {
    throw new Error('Choose a PNG, JPEG or WebP picture')
  }
  const size = b4a.from(picture.data, 'base64').byteLength
  if (size === 0) throw new Error('That picture is empty')
  if (size > max) throw new Error('That picture is too large')
  return { type: picture.type, data: picture.data }
}

// What points to a picture, or null if there is none or it is not valid. Another member's app
// wrote it.
function readRef(ref) {
  if (!isObject(ref) || !isKey(ref.device) || !isKey(ref.key) || !TYPES.includes(ref.type)) return null
  const { device, start, count, size, key, type } = ref
  if (!isCount(start) || !isCount(size) || size === 0 || size > MAX_PICTURE) return null
  if (count !== Math.ceil(size / CHUNK) || !isCount(start + count)) return null
  return { device, start, count, size, key, type }
}

// What a message says about the still picture of a video or the cover of a sound, or null. Another member's app wrote it.
function readStill(still) {
  if (!isObject(still) || !TYPES.includes(still.type)) return null
  const { type, size, width, height, length } = still
  if (!isCount(size) || size === 0 || size > CHUNK) return null
  if (!isCount(width) || !isCount(height) || !width || !height || width > MAX_SIDE || height > MAX_SIDE) return null
  return { type, size, width, height, length: isCount(length) ? length : null }
}

// What a message says about a sound file, or null. Another member's app wrote it.
function readSound(sound) {
  if (!isObject(sound)) return null
  const text = (v) => (typeof v === 'string' ? v.slice(0, 200) : '')
  return { title: text(sound.title), artist: text(sound.artist), length: isCount(sound.length) ? sound.length : null }
}

const refId = (ref) => ref.device + '/' + ref.start + '/' + ref.count

// Writes what comes in parts to a file. They go beside it first, so that a failure never leaves a
// broken file there.
async function writeFile(to, parts) {
  const partial = to + '.partial'
  const handle = await fs.promises.open(partial, 'w')
  try {
    let at = 0
    for await (const part of parts) {
      await handle.write(part, 0, part.byteLength, at)
      at += part.byteLength
    }
    await handle.close()
    await fs.promises.rename(partial, to)
  } catch (err) {
    await handle.close().catch(() => {})
    await fs.promises.unlink(partial).catch(() => {})
    throw err
  }
}

module.exports = { checkPicture, readRef, readSound, readStill, refId, writeFile, CHUNK, MAX_FILE }
