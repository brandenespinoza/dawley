// A person's identity and the recovery phrase behind it.
//
// The phrase is 24 words, which hold two halves of 16 bytes:
//   - a locator, derived from one of the person's communities, which is how a new device finds the
//     members who can help it
//   - a secret, from which the person's key pair is derived
// The public key is the person's member id, the same in all their communities.

const b4a = require('b4a')
const sodium = require('sodium-universal')
const crypto = require('hypercore-crypto')
const { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } = require('bip39-mnemonic')
const box = require('./crypto')

const HALF = 16

function derive(name, data, length = 32) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, data, b4a.from('p2p-community/' + name + '/1'))
  return out.subarray(0, length)
}

const newSecret = () => box.randomBytes(HALF)
const seedOf = (secret) => derive('identity', secret)
const keyPairOf = (secret) => crypto.keyPair(seedOf(secret))
const locatorOf = (discoveryKey) => derive('locator', discoveryKey, HALF)

const toPhrase = (locator, secret) => entropyToMnemonic(b4a.concat([locator, secret]))

function fromPhrase(phrase) {
  const words = String(phrase || '').trim().toLowerCase().split(/[\s,]+/)
  let entropy = null
  try {
    if (words.length === 24 && validateMnemonic(words.join(' '))) {
      entropy = b4a.from(mnemonicToEntropy(words.join(' ')))
    }
  } catch {}
  if (entropy === null) throw new Error('That is not a valid recovery phrase. Check the 24 words and their order')
  return { locator: entropy.subarray(0, HALF), secret: entropy.subarray(HALF) }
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
  sealForPhrase,
  openWithPhrase,
  // Where members listen for people who recover with a phrase, and how the two sides recognise
  // each other once they are connected.
  recoveryTopic: (locator) => derive('recovery-topic', locator),
  recoveryChannel: (locator) => derive('recovery-channel', locator)
}
