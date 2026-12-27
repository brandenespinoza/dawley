// A person's identity and the recovery phrase behind it.
//
// The phrase is 24 words, which hold two halves of 16 bytes:
//   - a locator, derived from the community's key, which is how a new device finds the community
//   - a secret, from which the person's key pair is derived
// The public key is the person's member id.

const b4a = require('b4a')
const sodium = require('sodium-universal')
const crypto = require('hypercore-crypto')
const { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } = require('bip39-mnemonic')
const { randomBytes } = require('./crypto')

const HALF = 16

function derive(name, data, length = 32) {
  const out = b4a.alloc(32)
  sodium.crypto_generichash(out, data, b4a.from('aavant/' + name + '/1'))
  return out.subarray(0, length)
}

const newSecret = () => randomBytes(HALF)
const seedOf = (secret) => derive('identity', secret)
const keyPairOf = (secret) => crypto.keyPair(seedOf(secret))
const locatorOf = (communityKey) => derive('locator', communityKey, HALF)

function toPhrase(communityKey, secret) {
  return entropyToMnemonic(b4a.concat([locatorOf(communityKey), secret]))
}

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

module.exports = {
  newSecret,
  seedOf,
  keyPairOf,
  locatorOf,
  toPhrase,
  fromPhrase,
  // Where members listen for people who recover with a phrase, and how the two sides recognise
  // each other once they are connected.
  recoveryTopic: (locator) => derive('recovery-topic', locator),
  recoveryChannel: (locator) => derive('recovery-channel', locator)
}
