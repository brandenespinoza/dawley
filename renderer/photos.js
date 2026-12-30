// Makes photos small before they are sent, and turns those of iPhones (HEIC) into JPEG, which every
// member's app can show.

import { h } from './dom.js'

const HEIC = ['image/heic', 'image/heif']
const PHOTOS = ['image/jpeg', 'image/png', 'image/webp', ...HEIC]
const MAX = 100 * 1024 * 1024 // what the app reads. What is sent has a lower limit of its own

// Smaller files stay as they are. A PNG may be larger, because it is often a picture of a screen, and
// its text would get blurred.
const LEAVE = 1024 * 1024
const LEAVE_PNG = 3 * 1024 * 1024

const LONG = 2560 // pixels of the longer side
const SHORT = 1440 // of the shorter side, for what is much longer than wide, such as a panorama
const QUALITY = 0.85

export const isPhoto = (file) => (PHOTOS.includes(file.type) || /\.(heic|heif|hif)$/i.test(file.name)) && file.size <= MAX

// The file to send instead of a photo that the person chose, which can be the same one. A photo that
// can't be read is sent as it is.
export async function shrinkPhoto(file) {
  if (!isPhoto(file)) return file
  try {
    const { result: bytes, error } = await window.bridge.readFile(file.path)
    if (error !== undefined) throw new Error(error)
    const blob = await smaller(bytes, file)
    if (!blob) return file
    const name = file.name.replace(/\.[^.]*$/, '') + '.jpg'
    const made = await window.bridge.tempFile(name, blob.type, await blob.arrayBuffer())
    if (made.error !== undefined) throw new Error(made.error)
    window.bridge.forgetFile(file.path)
    return made.result
  } catch (err) {
    console.log('A photo is sent as it is:', err.message)
    return file
  }
}

// The photo as a smaller JPEG, or null if it should stay as it is.
async function smaller(bytes, { type }) {
  const text = new TextDecoder('latin1').decode(bytes)
  const heic = isHeic(text)
  // Drawing a photo again leaves out where it was taken, so a small one that says so is drawn again too.
  const must = heic || hasPlace(bytes, text)
  if (!must && bytes.length <= (type === 'image/png' ? LEAVE_PNG : LEAVE)) return null
  if (moves(bytes, text)) return null
  const source = await openPicture(new Blob([bytes], { type }))
  try {
    const [long, short] = [Math.max(source.width, source.height), Math.min(source.width, source.height)]
    const scale = Math.min(1, Math.max(LONG / long, SHORT / short))
    const canvas = h('canvas', { width: Math.round(source.width * scale), height: Math.round(source.height * scale) })
    const pen = canvas.getContext('2d', { willReadFrequently: true })
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(source, 0, 0, canvas.width, canvas.height)
    if (isClear(pen, canvas)) {
      if (!heic) return null // a JPEG can't be transparent
      pen.globalCompositeOperation = 'destination-over'
      pen.fillStyle = '#fff'
      pen.fillRect(0, 0, canvas.width, canvas.height)
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    if (!blob) throw new Error('It can’t be drawn')
    return must || blob.size < bytes.length * 0.8 ? blob : null
  } finally {
    source.close()
  }
}

// Decodes a picture, the right way up. Fails if it is none.
export async function openPicture(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (!isHeic(new TextDecoder('latin1').decode(bytes.subarray(0, 64)))) return createImageBitmap(blob)
  const worker = new Worker('heic.js')
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => (data.picture ? resolve(data.picture) : reject(new Error(data.error)))
      worker.onerror = (e) => (e.preventDefault(), reject(new Error(e.message || 'It can’t be read')))
      worker.postMessage(bytes, [bytes.buffer])
    })
  } finally {
    worker.terminate() // this also frees the memory, a few hundred megabytes for a large photo
  }
}

// By what is in the file, because a HEIC photo can be called .jpg, and the other way round.
function isHeic(text) {
  if (text.slice(4, 8) !== 'ftyp') return false
  const brands = text.slice(8, 64)
  return /hei[cxms]|mif1/.test(brands) && !brands.includes('avif')
}

// An animation, of which only the first picture would be left.
const moves = (bytes, text) =>
  text.startsWith('GIF8') ||
  (text.startsWith('\x89PNG') && text.slice(0, text.indexOf('IDAT')).includes('acTL')) ||
  (text.slice(8, 16) === 'WEBPVP8X' && (bytes[20] & 2) !== 0)

function isClear(pen, { width, height }) {
  const { data } = pen.getImageData(0, 0, width, height)
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true
  return false
}

// Whether a photo says where it was taken. Its details are a list of numbered entries, and 0x8825 is the
// one that leads to the place. Some apps write the place as text instead.
function hasPlace(bytes, text) {
  if (text.includes('GPSLatitude')) return true
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const [mark, little] of [['II*\0', true], ['MM\0*', false]]) {
    for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 4)) {
      if (at + 8 > bytes.length) break
      const list = at + view.getUint32(at + 4, little)
      if (list + 2 > bytes.length) continue
      const count = view.getUint16(list, little)
      for (let entry = list + 2; entry < list + 2 + count * 12 && entry + 12 <= bytes.length; entry += 12) {
        if (view.getUint16(entry, little) === 0x8825 && view.getUint16(entry + 2, little) === 4) return true
      }
    }
  }
  return false
}
