const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { silence } = require('./helpers')

// The window loads it as a module, which this package is not.
const load = () => import('data:text/javascript;base64,' + fs.readFileSync(path.join(__dirname, '../renderer/tags.js')).toString('base64'))

const u32 = (n, little) => {
  const b = Buffer.alloc(4)
  little ? b.writeUInt32LE(n) : b.writeUInt32BE(n)
  return b
}
const bytes = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p))))
const utf8 = (text) => Buffer.from(text)
const cover = Buffer.from([0x89, 0x50, 0xff, 0x00, 0xe0, 1, 2, 3])
const wanted = { title: 'Blüten ★', artist: 'Édith', cover: new Uint8Array(cover) }

const box = (name, ...parts) => {
  const data = Buffer.from(bytes(...parts))
  return Buffer.from(bytes(u32(data.length + 8), name, data))
}
const comments = (...list) => Buffer.from(bytes(u32(3, true), 'lib', u32(list.length, true), ...list.flatMap((c) => [u32(utf8(c).length, true), utf8(c)])))
const block = (kind, last, data) => Buffer.from(bytes(u32(((last ? 0x80 : 0) | kind) * 2 ** 24 + data.length), data))

const samples = {
  mp3: () => new Uint8Array(silence({ seconds: 1, ...wanted, cover })),
  m4a: () => {
    const item = (name, data) => box(name, box('data', u32(1), u32(0), data))
    const list = box('ilst', item('\xa9nam', utf8(wanted.title)), item('\xa9ART', utf8(wanted.artist)), item('covr', cover))
    return bytes(box('ftyp', 'M4A '), box('mdat', 'xxxx'), box('moov', box('mvhd', 'xx'), box('udta', box('meta', u32(0), list))))
  },
  flac: () => {
    const picture = Buffer.from(bytes(u32(3), u32(9), 'image/png', u32(0), Buffer.alloc(16), u32(cover.length), cover))
    return bytes('fLaC', block(0, false, Buffer.alloc(34)), block(4, false, comments('TITLE=' + wanted.title, 'artist=' + wanted.artist)), block(6, true, picture))
  },
  ogg: () => bytes('OggS', Buffer.alloc(60), 'OpusTags', comments('title=' + wanted.title, 'ARTIST=' + wanted.artist))
}

test('title, artist and cover of sound files', async (t) => {
  const { readTags } = await load()
  for (const [kind, make] of Object.entries(samples)) t.alike(readTags(make()), kind === 'ogg' ? { ...wanted, cover: null } : wanted, kind)
  t.alike(readTags(bytes('RIFFxxxxWAVE')), { title: '', artist: '', cover: null }, 'none')
  t.alike(readTags(new Uint8Array(0)), { title: '', artist: '', cover: null }, 'empty')
})

test('damaged sound files are read without failing', async (t) => {
  const { readTags } = await load()
  for (const make of Object.values(samples)) {
    const whole = make().slice(0, 600)
    for (let end = 0; end < whole.length; end++) readTags(whole.slice(0, end))
    for (let at = 0; at < whole.length; at++) {
      for (const value of [0, 0x7f, 0xff]) readTags(whole.with(at, value))
    }
  }
  t.pass()
})
