// Title, artist and cover that are stored in a sound file: ID3 in MP3, and what MP4 (M4A), FLAC and
// Ogg use. Somebody else may have made the file, so nothing in it is trusted: whatever is damaged
// or not known is left out.

const MAX_TEXT = 200

const latin = (bytes) => String.fromCharCode(...bytes)
const tidy = (text) => text.replace(/[\0-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
const decode = (bytes, encoding = 'utf-8') => tidy(new TextDecoder(encoding).decode(bytes.subarray(0, 4 * MAX_TEXT)))

// Gives { title, artist, cover }: texts that may be empty, and the bytes of a picture or null.
export function readTags(bytes) {
  const tags = { title: '', artist: '', cover: null }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (latin(bytes.subarray(0, 3)) === 'ID3') readId3(bytes, view, tags)
    else if (latin(bytes.subarray(4, 8)) === 'ftyp') readMp4(bytes, view, 0, bytes.length, ['moov', 'udta', 'meta', 'ilst'], tags)
    else if (latin(bytes.subarray(0, 4)) === 'fLaC') readFlac(bytes, view, tags)
    else if (latin(bytes.subarray(0, 4)) === 'OggS') readOgg(bytes, view, tags)
  } catch (err) {
    if (!(err instanceof RangeError)) throw err // it ends too early. What was found until there counts
  }
  return tags
}

// ---- MP3 ----

const ID3 = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', APIC: 'cover', PIC: 'cover' }
const ID3_ENCODINGS = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8']

// Numbers whose bytes only use 7 bits.
const short = (view, at) => (view.getUint8(at) << 21) | (view.getUint8(at + 1) << 14) | (view.getUint8(at + 2) << 7) | view.getUint8(at + 3)

// Takes out the zeros that keep old players from mistaking a tag for sound.
const unsync = (bytes) => bytes.filter((b, i) => !(b === 0 && i > 0 && bytes[i - 1] === 0xff))

function readId3(bytes, view, tags) {
  const version = bytes[3]
  const flags = bytes[5]
  let body = bytes.subarray(10, 10 + short(view, 6))
  if (flags & 0x80 && version < 4) body = unsync(body)
  view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const old = version === 2
  let at = 0
  if (flags & 0x40 && !old) at = version === 4 ? short(view, 0) : view.getUint32(0) + 4
  while (at + (old ? 6 : 10) <= body.length && body[at] !== 0) {
    const name = latin(body.subarray(at, at + (old ? 3 : 4)))
    const size = old ? (view.getUint16(at + 3) << 8) | view.getUint8(at + 5) : version === 4 ? short(view, at + 4) : view.getUint32(at + 4)
    const format = old ? 0 : body[at + 9]
    at += old ? 6 : 10
    let data = body.subarray(at, at + size)
    at += size
    const kind = Object.hasOwn(ID3, name) && ID3[name]
    if (!kind || tags[kind]) continue
    if (version === 3 && format & 0xc0) continue // compressed or encrypted
    if (version === 4) {
      if (format & 0x0c) continue
      if (format & 0x01) data = data.subarray(4)
      if (format & 0x02) data = unsync(data)
    }
    if (kind === 'cover') tags.cover = id3Picture(data, old)
    else tags[kind] = decode(data.subarray(1), ID3_ENCODINGS[data[0]] || 'utf-8')
  }
}

// The encoding, the type of the picture, what it shows, a description, and then the picture.
function id3Picture(data, old) {
  let at = old ? 4 : data.indexOf(0, 1) + 1
  if (at === 0) return null
  at++
  const wide = data[0] === 1 || data[0] === 2
  while (at < data.length && (data[at] !== 0 || (wide && data[at + 1] !== 0))) at += wide ? 2 : 1
  return picture(data.subarray(at + (wide ? 2 : 1)))
}

// ---- M4A ----

const MP4 = { '\xa9nam': 'title', '\xa9ART': 'artist', covr: 'cover' }

// Goes down one box after another along `path`, and reads what is in the last one.
function readMp4(bytes, view, at, end, path, tags) {
  while (at + 8 <= end) {
    let size = view.getUint32(at)
    const name = latin(bytes.subarray(at + 4, at + 8))
    let start = at + 8
    if (size === 1) {
      size = view.getUint32(at + 8) * 2 ** 32 + view.getUint32(at + 12)
      start += 8
    } else if (size === 0) size = end - at
    if (size < start - at) return
    const stop = Math.min(at + size, end)
    if (path.length) {
      if (name === path[0]) readMp4(bytes, view, name === 'meta' ? start + 4 : start, stop, path.slice(1), tags)
    } else if (Object.hasOwn(MP4, name) && !tags[MP4[name]] && latin(bytes.subarray(start + 4, start + 8)) === 'data') {
      const data = bytes.subarray(start + 16, Math.min(start + view.getUint32(start), stop))
      tags[MP4[name]] = name === 'covr' ? picture(data) : decode(data)
    }
    at += size
  }
}

// ---- FLAC and Ogg ----

function readFlac(bytes, view, tags) {
  let at = 4
  let last = false
  while (!last) {
    const head = view.getUint32(at)
    last = head >>> 31 === 1
    const kind = (head >>> 24) & 0x7f
    const size = head & 0xffffff
    at += 4
    if (kind === 4) readComments(bytes, view, at, tags)
    if (kind === 6 && !tags.cover) {
      let p = at + 4
      p += 4 + view.getUint32(p) // its type
      p += 4 + view.getUint32(p) + 16 // its description and measures
      tags.cover = picture(bytes.subarray(p + 4, p + 4 + view.getUint32(p)))
    }
    at += size
  }
}

// The texts are near the start. A cover there spreads over many pages, and is left out.
function readOgg(bytes, view, tags) {
  const start = latin(bytes.subarray(0, 8192))
  for (const mark of ['OpusTags', '\x03vorbis']) {
    const at = start.indexOf(mark)
    if (at !== -1) return readComments(bytes, view, at + mark.length, tags)
  }
}

function readComments(bytes, view, at, tags) {
  at += 4 + view.getUint32(at, true)
  const count = Math.min(view.getUint32(at, true), 1000)
  at += 4
  for (let i = 0; i < count; i++) {
    const size = view.getUint32(at, true)
    at += 4
    const [, name, text] = /^(title|artist)=(.*)$/is.exec(new TextDecoder().decode(bytes.subarray(at, at + Math.min(size, 5 * MAX_TEXT)))) || []
    if (name && !tags[name.toLowerCase()]) tags[name.toLowerCase()] = tidy(text)
    at += size
  }
}

const picture = (bytes) => (bytes.length ? bytes : null)
