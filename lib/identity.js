// A person's identity and the recovery phrase behind it.
//
// The phrase is 12 words, which hold a secret of 16 bytes. The person's key pair is derived from it,
// and the public key is their member id, the same in all their communities.
//
// The words do not say where the person's communities are. That is what the pointer is for: a small
// record on the DHT, under the person's public key, which leads to one of them. The DHT forgets it
// after two days, so the members of that community keep putting it back, see community.js. It is
// signed when it is made, so they can do that without being able to change it, and only the phrase
// opens it.
//
// The same record lists the person's lost devices, for everybody to read, see blocked.js.

const b4a = require('b4a')
const sodium = require('sodium-universal')
const crypto = require('hypercore-crypto')
const { signMutable, verifyMutable } = require('hyperdht/lib/persistent')
const { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } = require('bip39-mnemonic')
const box = require('./crypto')

const SIZE = 16
const MAX_POINTER = 512
const MAX_BLOCKED = 25
const MARK = 6 // bytes that stand for one installation in the list

function derive(name, data, length = 32) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, data, b4a.from('p2p-community/' + name + '/1'))
  return out.subarray(0, length)
}

const newSecret = () => box.randomBytes(SIZE)
const seedOf = (secret) => derive('identity', secret)
const keyPairOf = (secret) => crypto.keyPair(seedOf(secret))
const locatorOf = (discoveryKey) => derive('locator', discoveryKey, SIZE)

const toPhrase = (secret) => entropyToMnemonic(secret)

function fromPhrase(phrase) {
  const words = String(phrase || '').trim().toLowerCase().split(/[\s,]+/)
  let entropy = null
  try {
    if (words.length === 12 && validateMnemonic(words.join(' '))) {
      entropy = b4a.from(mnemonicToEntropy(words.join(' ')))
    }
  } catch {}
  if (entropy === null) throw new Error('That is not a valid recovery phrase. Check the 12 words and their order')
  return entropy
}

// Of two pointers by the same person, the one with the higher `seq` counts.
// `blocked` has a mark for each lost installation, the newest last.
function makePointer(locator, secret, seq, blocked = []) {
  const sealed = box.seal({ locator }, derive('pointer', secret))
  const value = blocked.length ? sealed + '.' + blocked.slice(-MAX_BLOCKED).join('') : sealed
  const sig = signMutable(seq, b4a.from(value), keyPairOf(secret))
  return { seq, value, sig: b4a.toString(sig, 'hex') }
}

// Whether the person made this pointer. It can come from anybody.
function pointerOk({ seq, value, sig }, member) {
  if (!Number.isSafeInteger(seq) || seq < 1 || !/^[0-9a-f]{128}$/.test(sig)) return false
  if (typeof value !== 'string' || value.length > MAX_POINTER) return false
  return verifyMutable(b4a.from(sig, 'hex'), seq, b4a.from(value), b4a.from(member, 'hex'))
}

const markOf = (install) => b4a.toString(derive('blocked', b4a.from(install, 'hex'), MARK), 'hex')

// The marks in a pointer, and which of some installations they stand for.
const blockedOf = ({ value }) => (value.split('.')[1] || '').match(/[0-9a-f]{12}/g) || []
function blockedIn(pointer, installs) {
  const marks = new Set(blockedOf(pointer))
  return marks.size ? installs.filter((install) => marks.has(markOf(install))) : []
}

// The locator that a pointer leads to, or null.
function openPointer(value, secret) {
  const body = box.open(value.split('.')[0], derive('pointer', secret))
  return body && /^[0-9a-f]{32}$/.test(body.locator) ? body.locator : null
}

// Encrypts something that only the recovery phrase can open. Any device can do it, because it
// needs just the person's public key.
function sealForPhrase(value, member) {
  const publicKey = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(publicKey, b4a.from(member, 'hex'))
  return box.sealFor(value, publicKey)
}

function openWithPhrase(text, secret) {
  const signer = keyPairOf(secret)
  const publicKey = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  const secretKey = b4a.alloc(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(publicKey, signer.publicKey)
  sodium.crypto_sign_ed25519_sk_to_curve25519(secretKey, signer.secretKey)
  return box.openFor(text, { publicKey, secretKey })
}

module.exports = {
  newSecret,
  seedOf,
  keyPairOf,
  locatorOf,
  toPhrase,
  fromPhrase,
  makePointer,
  pointerOk,
  openPointer,
  markOf,
  blockedOf,
  blockedIn,
  sealForPhrase,
  openWithPhrase,
  // Where members listen for people who recover with a phrase, and how the two sides recognise
  // each other once they are connected.
  recoveryTopic: (locator) => derive('recovery-topic', locator),
  recoveryChannel: (locator) => derive('recovery-channel', locator)
}
