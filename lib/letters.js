// What travels between two people outside communities: events, the letters that carry them, and the
// permits that let a stranger leave a letter.
//
// Every installation of the app has one key pair, see account.js. Its public key is its address, what
// letters to it are sealed with, and what its signatures are checked with. A chain of signatures shows
// whose installation it is. See "Private messages" in docs/technical-notes.md.

const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-universal')
const box = require('./crypto')
const { MAX_FILE } = require('./pictures')
const { MAX_TITLE, MAX_ABOUT, MAX_URL, MAX_IMAGE } = require('./preview')
const rules = require('./rules')

const hex = (buf) => b4a.toString(buf, 'hex')
const unhex = (str) => b4a.from(str, 'hex')
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const isId = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
const isSig = (v) => typeof v === 'string' && /^[0-9a-f]{128}$/.test(v)
// A person, a community, or a room in a community.
const isPlace = (v) => typeof v === 'string' && /^([0-9a-f]{64}|[0-9a-f]{32}(\/[0-9a-f]{32})?)$/.test(v)
const isTime = (v) => Number.isSafeInteger(v) && v >= 0

const MAX_LETTER = 256 * 1024 // characters of a sealed letter
const MAX_EVENTS = 24 * 1024 // about how many bytes of events go into one letter
const MAX_TEXT = 8000
const MAX_SEEN = 200 // rooms of a community whose last read message one event can hold

const verify = (payload, sig, install) =>
  isSig(sig) && isKey(install) && crypto.verify(payload, unhex(sig), unhex(install))

// ---- Events ----

// One change to a conversation. Every device signs its own, so that others can pass them on. The id
// is a hash of the content, so nobody can put something else in the place of an event.
const eventPayload = ({ by, to, install, ts, t, body, n }) =>
  b4a.from(['p2p-community/private-event/1', by, to, install, ts, t, n, JSON.stringify(body)].join('\n'))
const eventId = (payload) => hex(crypto.hash(payload)).slice(0, 32)

function makeEvent(account, { to, ts, t, body }) {
  const event = { by: account.member, to, install: account.install, ts, t, body, n: box.randomId() }
  const payload = eventPayload(event)
  return { id: eventId(payload), ...event, sig: account.sign(payload) }
}

const isBool = (v) => typeof v === 'boolean'
const isText = (max) => (v) => typeof v === 'string' && v.length <= max
const isList = (max, ok) => (v) => Array.isArray(v) && v.length <= max && v.every(ok)
const optional = (ok) => (v) => v === undefined || ok(v)

// A file that comes with a message, see parcels.js.
const FILE = {
  id: isId,
  name: (v) => isText(255)(v) && v !== '',
  type: isText(100),
  size: (v) => isTime(v) && v <= MAX_FILE,
  key: isKey
}
const fits = (shape) => (v) =>
  isObject(v) && Object.keys(v).every((key) => Object.hasOwn(shape, key)) && Object.entries(shape).every(([key, ok]) => ok(v[key]))
// The picture of a preview, see preview.js.
const IMAGE = { type: isText(20), data: (v) => isText(Math.ceil(MAX_IMAGE / 3) * 4)(v) && v !== '', width: isTime, height: isTime }
// A message from a community that the writer passed on: who wrote it, what only members of the community
// can open, see Community.originFor, and what tells whoever knows the person that it is them, see chats.js.
const FORWARD = { name: isText(48), by: isKey, salt: isId, link: isText(500) }
const isFiles = (v) => isList(rules.MAX_FILES, fits(FILE))(v) && v.length > 0 && new Set(v.map((f) => f.id)).size === v.length

// What each kind of event has to say. An unknown kind comes from a newer version, and is ignored.
const KINDS = {
  // Needs one of text and files. Versions before 0.4.1 refuse one with `forward`, and get it once they are
  // updated. They would show it as the writer's own words.
  msg: { text: isText(MAX_TEXT), reply: optional(isId), files: optional(isFiles), forward: optional(fits(FORWARD)) },
  edit: { of: isId, text: (v) => isText(MAX_TEXT)(v) && v.trim() !== '' },
  // What the page behind a link in a message says. On its own, because version 0.2.1 and earlier refuse a
  // message with more in it than they know.
  preview: { of: isId, url: isText(MAX_URL), title: isText(MAX_TITLE), about: isText(MAX_ABOUT), image: optional(fits(IMAGE)) },
  react: { of: isId, emoji: (v) => isText(32)(v) && v !== '', on: isBool },
  del: { of: isId },
  wipe: { before: isTime }, // the writer takes back everything they wrote until then
  accept: {},
  // The writer blocked the other person, or let them through again. Either way the conversation is
  // over, and starts anew with a request. Versions before 0.4.1 don't know it.
  apart: { on: isBool },
  info: { name: isText(48), keepers: isList(8, isKey), permit: isSig },
  gone: { installs: isList(100, isKey) }, // installations of the writer that were signed out
  // Whether the writer takes private messages from the other person, and since when. It must not say why.
  // Versions before 0.4.1 don't know it, and get it once they are updated.
  takes: { on: isBool, at: isTime }
}
// What someone tells only their own devices. `about` is the other person.
const OWN = {
  read: { about: isKey, before: isTime },
  decline: { about: isKey },
  block: { about: isKey, on: isBool, since: optional(isTime) },
  // No private messages with somebody, who hears only `takes`. Versions before 0.4.1 don't know it.
  ignore: { about: isKey, on: isBool },
  clear: { about: isKey, before: isTime, open: isBool },
  requests: { on: isBool },
  // No notifications from a place, until a time or until this is taken back. Versions before 0.4.0 don't
  // know it, and get it once they are updated.
  mute: { place: isPlace, on: isBool, until: optional(isTime) },
  // How far this device has read in the rooms of a community: the last message, and how many there were
  // up to it. A newer one takes the place of the last one from the same device.
  seen: { community: isId, rooms: isList(MAX_SEEN, fits({ room: isId, id: isId, n: isTime })) },
  gone: KINDS.gone,
  takes: { on: isBool } // whether they take private messages at all
}

// Whether an event has the right shape and signature. Whose installation signed it is up to the caller.
function eventOk(event) {
  if (!isObject(event) || !isKey(event.by) || !isKey(event.to) || !isTime(event.ts)) return false
  if (!isObject(event.body) || !isId(event.n)) return false
  const kinds = event.by === event.to ? OWN : KINDS
  if (typeof event.t !== 'string' || !Object.hasOwn(kinds, event.t)) return false
  if (!fits(kinds[event.t])(event.body)) return false
  if (event.t === 'msg' && !event.body.files && event.body.text.trim() === '') return false
  const payload = eventPayload(event)
  return event.id === eventId(payload) && verify(payload, event.sig, event.install)
}

// Only what belongs in an event, so that nothing else is stored or passed on.
const cleanEvent = ({ id, by, to, install, ts, t, body, n, sig }) => ({ id, by, to, install, ts, t, body, n, sig })

// ---- Letters ----

const letterPayload = (to, text) => b4a.from(['p2p-community/letter/1', to, text].join('\n'))

// Seals a letter for one installation. Nobody else can open it, or tell from it who wrote it.
function sealLetter(account, to, content) {
  const text = JSON.stringify({ v: 1, member: account.member, install: account.install, chain: account.chain, ...content })
  const sealed = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(sealed, unhex(to))
  return box.sealFor({ text, sig: account.sign(letterPayload(to, text)) }, sealed)
}

// The content of a letter to this installation, or null if it is broken or not from whom it says.
function openLetter(account, sealed) {
  if (typeof sealed !== 'string' || sealed.length > MAX_LETTER) return null
  const { publicKey, secretKey } = account.keyPair
  const pair = {
    publicKey: b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES),
    secretKey: b4a.alloc(sodium.crypto_box_SECRETKEYBYTES)
  }
  sodium.crypto_sign_ed25519_pk_to_curve25519(pair.publicKey, publicKey)
  sodium.crypto_sign_ed25519_sk_to_curve25519(pair.secretKey, secretKey)
  const outer = box.openFor(sealed, pair)
  if (!isObject(outer) || typeof outer.text !== 'string') return null
  let letter
  try {
    letter = JSON.parse(outer.text)
  } catch {
    return null
  }
  if (!isObject(letter) || letter.v !== 1 || !isKey(letter.member)) return null
  if (!verify(letterPayload(account.install, outer.text), outer.sig, letter.install)) return null
  if (!rules.chainOk(letter.chain, letter.member, letter.install)) return null
  return {
    ...letter,
    chains: isObject(letter.chains) ? letter.chains : {},
    events: Array.isArray(letter.events) ? letter.events : [],
    got: Array.isArray(letter.got) ? letter.got.filter(isId) : []
  }
}

// ---- Permits ----

// Lets someone leave letters for a person with the owners and admins of that person's communities,
// without being a member there.
const permitPayload = (recipient, sender) =>
  b4a.from(['p2p-community/permit/1', recipient, sender].join('\n'))
const makePermit = (account, sender) => account.sign(permitPayload(account.member, sender))
const permitOk = (sig, recipient, sender, install) => verify(permitPayload(recipient, sender), sig, install)

module.exports = {
  makeEvent,
  eventOk,
  cleanEvent,
  sealLetter,
  openLetter,
  makePermit,
  permitOk,
  isKey,
  isId,
  isPlace,
  isTime,
  isObject,
  MAX_LETTER,
  MAX_EVENTS,
  MAX_SEEN,
  MAX_TEXT
}
