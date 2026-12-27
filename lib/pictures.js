// Community icons and profile pictures.
//
// A picture is stored like a file, in the store of the device that uploaded it. What points to it,
// and opens it, is sealed together with the community's name or the person's name. The rules see
// neither, so whoever may change the name may change the picture, and nobody else.
//
// Every device fetches the pictures that are in use at once, so that they are there when whoever
// set them is offline, and erases those that are not in use any more.

const b4a = require('b4a')

const CHUNK = 64 * 1024
const MAX_PICTURE = 256 * 1024
const TYPES = ['image/webp', 'image/png', 'image/jpeg']

const isObject = (v) => typeof v === 'object' && v !== null
const isKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const isCount = (v) => Number.isSafeInteger(v) && v >= 0

// A picture that this person chose: { type, data }, with the data in base64. Null means none.
function checkPicture(picture) {
  if (picture === null) return null
  if (!isObject(picture) || !TYPES.includes(picture.type) || typeof picture.data !== 'string') {
    throw new Error('Choose a PNG, JPEG or WebP picture')
  }
  const size = b4a.from(picture.data, 'base64').byteLength
  if (size === 0) throw new Error('That picture is empty')
  if (size > MAX_PICTURE) throw new Error('That picture is too large')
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

const refId = (ref) => ref.device + '/' + ref.start + '/' + ref.count

module.exports = { checkPicture, readRef, refId, CHUNK }
