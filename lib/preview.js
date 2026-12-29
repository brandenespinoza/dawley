// Previews of links: the title, a few words and a picture of the page that a message links to.
//
// Only the app of whoever writes the message opens the page, and sends the preview along. If every
// reader's app did, the website would learn the address of everybody in the room.
//
// Whoever runs the page decides what comes back and where it redirects to, so this reads a limited
// amount, only over HTTPS, and never from the person's own network. The same goes for what another
// member's app says about a page: it can be made up, so the link itself always shows with it.

const https = require('https')
const dns = require('dns')
const b4a = require('b4a')
const { readStill } = require('./pictures')

const MAX_TITLE = 200
const MAX_ABOUT = 300
const MAX_URL = 2048
const MAX_IMAGE = 32 * 1024 // of the picture that is sent
const LIMITS = {
  time: 8000, // for the page, and once more for its picture
  redirects: 5,
  page: 1024 * 1024,
  picture: 5 * 1024 * 1024,
  pixels: 40 * 1000 * 1000 // a small file can hold a picture that takes gigabytes to show
}
// It names no app, because that would tell the website what the person uses.
const AGENT = 'Mozilla/5.0 (compatible; LinkPreview/1.0)'

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

// The same links that the window makes clickable, see rich in renderer/dom.js.
const linksIn = (text) =>
  (text.match(/https?:\/\/[^\s<>"]+/g) || []).map((url) => url.replace(/[.,;:!?)\]]+$/, ''))

// One line, without what could turn the text around it backwards or hide something.
const oneLine = (value, max) =>
  (typeof value === 'string' ? value.slice(0, max * 20) : '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

// What a message says about the page it links to, or null. Another member's app wrote it.
function readPreview(preview, text) {
  if (!isObject(preview) || typeof preview.url !== 'string' || preview.url.length > MAX_URL) return null
  if (!linksIn(text).includes(preview.url)) return null // the writer took the link out again
  const image = readImage(preview.image)
  const out = { url: preview.url, title: oneLine(preview.title, MAX_TITLE), about: oneLine(preview.about, MAX_ABOUT), image }
  return out.title || image ? out : null
}

function readImage(image) {
  const still = readStill(image)
  return still && still.size <= MAX_IMAGE ? { type: still.type, size: still.size, width: still.width, height: still.height } : null
}

// A preview that this person sends: { url, title, about, image: { type, data, width, height } }, with
// the picture in base64. Returns null if there is nothing to send.
function checkPreview(preview, text) {
  if (!isObject(preview)) return null
  const { image } = preview
  const data = isObject(image) && typeof image.data === 'string' ? b4a.from(image.data, 'base64') : null
  const out = readPreview({ ...preview, image: data && { ...image, size: data.byteLength } }, text)
  if (out && out.image) out.image.data = b4a.toString(data, 'base64')
  return out
}

// ---- Fetching ----

// Whether an address is on the public internet, so not in this computer or the network it is in.
function isPublic(address) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) {
    const [a, b, c] = address.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false
    if (a === 100 && b >= 64 && b < 128) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b < 32) return false
    if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false
    return !(a === 203 && b === 0 && c === 113)
  }
  const groups = groupsOf(address)
  if (groups === null) return false
  // How a network without IPv4 reaches a website that has nothing else.
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return isPublic([groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.'))
  }
  if (groups[0] < 0x2000 || groups[0] > 0x3fff) return false
  if (groups[0] === 0x2001 && (groups[1] < 0x200 || groups[1] === 0xdb8)) return false
  return groups[0] !== 0x2002 && groups[0] !== 0x3fff
}

// The eight numbers of an IPv6 address, or null.
function groupsOf(address) {
  const v4 = address.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b, c, d] = v4.slice(2).map(Number)
    address = v4[1] + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16)
  }
  const halves = address.split('::')
  if (halves.length > 2) return null
  const [head, tail] = [halves[0], halves[1] || ''].map((half) => (half ? half.split(':') : []))
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const all = [...head, ...new Array(missing).fill('0'), ...tail]
  return all.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? all.map((g) => parseInt(g, 16)) : null
}

// Where to get a link from, or null if it can't have a preview.
function targetOf(link, base) {
  let url
  try {
    url = new URL(link, base)
  } catch {
    return null
  }
  // Without encryption, everyone on the way would see which page it is.
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const isAddress = host.includes(':') || /^[\d.]+$/.test(host)
  return isAddress && !isPublic(host) ? null : url
}

// Looks up a website, but only finds what is on the internet. The connection goes to what this
// returns, so a website can't pass the check and then lead somewhere else.
function lookup(host, opts, cb) {
  dns.lookup(host, { family: opts.family || 0, all: true }, (err, found) => {
    if (err) return cb(err)
    const addresses = found.filter(({ address }) => isPublic(address))
    if (!addresses.length) return cb(new Error('That website is not on the internet'))
    if (opts.all) cb(null, addresses)
    else cb(null, addresses[0].address, addresses[0].family)
  })
}

// Reads what is at `url`, and follows redirects. Resolves with { type, data, url }, or null.
// `isDone` says when enough of it is here.
async function read(url, { accept, max, isDone = () => false, limits, options }) {
  let timer = null
  let request = null
  let late = false
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      late = true
      if (request) request.destroy()
      resolve(null)
    }, limits.time)
  })
  const run = async () => {
    for (let i = 0; url && !late && i <= limits.redirects; i++) {
      const answer = await new Promise((resolve, reject) => {
        const headers = { 'User-Agent': AGENT, Accept: accept, 'Accept-Language': 'en,*;q=0.5', 'Accept-Encoding': 'identity' }
        request = https.get(url, { agent: false, lookup, headers, ...options }, (res) => {
          // It also reports what goes wrong later, and then nobody waits any more.
          res.on('error', reject)
          const { statusCode, headers } = res
          if ([301, 302, 303, 307, 308].includes(statusCode)) {
            res.destroy()
            return resolve({ next: headers.location })
          }
          const type = String(headers['content-type'] || '').toLowerCase()
          const isPlain = !headers['content-encoding'] || headers['content-encoding'] === 'identity'
          if (statusCode !== 200 || !isPlain) {
            res.destroy()
            return resolve(null)
          }
          const parts = []
          let size = 0
          const finish = (whole) => {
            res.destroy()
            resolve({ type, data: b4a.concat(parts), whole })
          }
          res.on('data', (part) => {
            parts.push(part)
            size += part.byteLength
            if (size > max || isDone(part, type)) finish(false)
          })
          res.on('end', () => finish(true))
          res.on('close', () => reject(new Error('The website hung up')))
        })
        request.on('error', reject)
      })
      if (!answer) return null
      if (!('next' in answer)) return { ...answer, url }
      url = answer.next ? targetOf(answer.next, url) : null
    }
    return null
  }
  try {
    return await Promise.race([run().catch(() => null), timeout])
  } finally {
    clearTimeout(timer)
  }
}

// Opens a page and resolves with { url, title, about, image: { type, data } }, or null if it has
// nothing to show. The picture is as the website has it, so it still has to be made small.
// `options` are for the connection.
async function fetchPreview(link, { limits, target = targetOf, ...options } = {}) {
  limits = { ...LIMITS, ...limits }
  const url = typeof link === 'string' && link.length <= MAX_URL ? target(link) : null
  if (!url) return null
  const page = await read(url, {
    accept: 'text/html,application/xhtml+xml,image/*;q=0.8',
    // Everything about a page is in its head. The mark can be split between two parts, but then this
    // only reads a little more.
    max: limits.picture,
    isDone: headReader(limits.page),
    limits,
    options
  })
  if (!page) return null
  if (page.type.startsWith('image/')) {
    const image = page.whole ? pictureOf(page.data, limits) : null
    return image && { url: link, title: '', about: '', image }
  }
  if (!/^(text\/html|application\/xhtml\+xml)/.test(page.type)) return null
  const html = textOf(page.data, page.type)
  if (html === null) return null
  const found = aboutPage(html)
  const title = oneLine(found.title, MAX_TITLE)
  const from = found.image ? target(found.image, page.url) : null
  const picture = from && (await read(from, { accept: 'image/*', max: limits.picture, limits, options }))
  const image = picture && picture.whole ? pictureOf(picture.data, limits) : null
  if (!title && !image) return null
  return { url: link, title, about: oneLine(found.about, MAX_ABOUT), image }
}

function headReader(max) {
  let size = 0
  return (part, type) => {
    if (type.startsWith('image/')) return false
    size += part.byteLength
    return size > max || b4a.toString(part, 'latin1').toLowerCase().includes('</head>')
  }
}

// ---- Reading a page ----

function textOf(data, type) {
  const start = b4a.toString(data.subarray(0, 2048), 'latin1')
  const charset = (/charset=["']?([\w-]+)/i.exec(type) || /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(start) || [])[1]
  const name = (charset || 'utf-8').toLowerCase()
  if (['utf-8', 'utf8', 'us-ascii'].includes(name)) return b4a.toString(data, 'utf8')
  if (['iso-8859-1', 'latin1', 'windows-1252'].includes(name)) return b4a.toString(data, 'latin1')
  return null // it would be unreadable
}

// Goes through the page once, from tag to tag, so that no page can keep this busy for long.
function aboutPage(html) {
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase()) // of the same length, unlike all of it at once
  const found = new Map()
  let title = ''
  let at = 0
  while ((at = lower.indexOf('<', at)) !== -1) {
    if (lower.startsWith('<!--', at)) {
      const end = lower.indexOf('-->', at + 4)
      if (end === -1) break
      at = end + 3
      continue
    }
    const name = /^<([a-z]+)/.exec(lower.slice(at, at + 12))
    if (!name) {
      if (lower.startsWith('</head', at)) break
      at++
      continue
    }
    const { attributes, end } = readTag(html, at + name[0].length)
    if (end === -1) break
    at = end
    if (name[1] === 'meta') {
      const key = (attributes.property || attributes.name || '').toLowerCase()
      if (key && attributes.content && !found.has(key)) found.set(key, unescape(attributes.content))
    } else if (['title', 'script', 'style', 'noscript', 'template'].includes(name[1])) {
      const close = lower.indexOf('</' + name[1], at)
      if (close === -1) break
      if (name[1] === 'title' && !title) title = unescape(html.slice(at, Math.min(close, at + 2000)))
      at = close
    }
  }
  const first = (...keys) => keys.map((key) => found.get(key)).find((v) => v && v.trim()) || ''
  return {
    title: first('og:title', 'twitter:title') || title,
    about: first('og:description', 'twitter:description', 'description'),
    image: first('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src')
  }
}

// The attributes of a tag from behind its name, and where it ends, or -1 if it never does.
function readTag(html, at) {
  const attributes = {}
  const part = /[\s/]*(?:(>)|([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?|=)/y
  part.lastIndex = at
  for (let m; (m = part.exec(html)); ) {
    if (m[1]) return { attributes, end: part.lastIndex }
    const name = m[2] ? m[2].toLowerCase() : ''
    if (name && !Object.hasOwn(attributes, name)) attributes[name] = m[3] ?? m[4] ?? m[5] ?? ''
  }
  return { attributes, end: -1 }
}

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•',
  copy: '©', reg: '®', trade: '™', deg: '°', euro: '€', pound: '£', eacute: 'é', egrave: 'è',
  agrave: 'à', ccedil: 'ç', auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß', ntilde: 'ñ'
}
const unescape = (text) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (all, hex, number, name) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all
    const code = hex ? parseInt(hex, 16) : Number(number)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

// ---- Reading a picture ----

function pictureOf(data, limits) {
  const found = measure(data)
  if (!found || !found.width || !found.height || found.width * found.height > limits.pixels) return null
  return { type: found.type, data: b4a.toString(data, 'base64') }
}

// The real type and size of a picture, whatever the website calls it, or null.
function measure(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const text = (from, to) => b4a.toString(data.subarray(from, to), 'latin1')
  try {
    if (text(1, 4) === 'PNG') return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
    if (text(0, 4) === 'GIF8') return { type: 'image/gif', width: view.getUint16(6, true), height: view.getUint16(8, true) }
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
      const type = 'image/webp'
      const kind = text(12, 16)
      const three = (at) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16)
      if (kind === 'VP8X') return { type, width: three(24) + 1, height: three(27) + 1 }
      if (kind === 'VP8 ') return { type, width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
      const bits = view.getUint32(21, true)
      return kind === 'VP8L' ? { type, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } : null
    }
    if (view.getUint16(0) !== 0xffd8) return null
    for (let at = 2; ; ) {
      if (view.getUint8(at) !== 0xff) return null
      const mark = view.getUint8(at + 1)
      if (mark === 0xff) {
        at++
        continue
      }
      if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
        return { type: 'image/jpeg', width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
      }
      at += 2 + view.getUint16(at + 2)
    }
  } catch {
    return null // it ends too early
  }
}

module.exports = { fetchPreview, checkPreview, readPreview, linksIn, isPublic, targetOf, aboutPage, measure, MAX_TITLE, MAX_ABOUT, MAX_URL, MAX_IMAGE }
