const sodium = require('sodium-universal')
const b4a = require('b4a')

const KEY = sodium.crypto_secretbox_KEYBYTES
const NONCE = sodium.crypto_secretbox_NONCEBYTES
const MAC = sodium.crypto_secretbox_MACBYTES
const PAD = 2048

function randomBytes(n) {
  const buf = b4a.allocUnsafeSlow(n)
  sodium.randombytes_buf(buf)
  return buf
}

const randomId = () => b4a.toString(randomBytes(16), 'hex')

// Encrypts a JSON value with a community key. Output is base64: nonce + ciphertext.
function seal(value, key) {
  const plain = b4a.from(JSON.stringify(value))
  const out = b4a.alloc(NONCE + MAC + plain.byteLength)
  const nonce = out.subarray(0, NONCE)
  sodium.randombytes_buf(nonce)
  sodium.crypto_secretbox_easy(out.subarray(NONCE), plain, nonce, key)
  return b4a.toString(out, 'base64')
}

// Returns null rather than throwing: the input comes from other peers.
function open(text, key) {
  try {
    const buf = b4a.from(text, 'base64')
    if (buf.byteLength < NONCE + MAC) return null
    const plain = b4a.alloc(buf.byteLength - NONCE - MAC)
    if (!sodium.crypto_secretbox_open_easy(plain, buf.subarray(NONCE), buf.subarray(0, NONCE), key)) {
      return null
    }
    return JSON.parse(b4a.toString(plain))
  } catch {
    return null
  }
}

// Each member's box key pair is derived from their Corestore, so nothing extra is stored.
function boxKeyPair(secret) {
  const seed = b4a.alloc(sodium.crypto_box_SEEDBYTES)
  sodium.crypto_generichash(seed, secret, b4a.from('p2p-community/member-box/1'))
  const publicKey = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  const secretKey = b4a.alloc(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_box_seed_keypair(publicKey, secretKey, seed)
  return { publicKey, secretKey }
}

function wrapKey(key, publicKeyHex) {
  const out = b4a.alloc(key.byteLength + sodium.crypto_box_SEALBYTES)
  sodium.crypto_box_seal(out, key, b4a.from(publicKeyHex, 'hex'))
  return b4a.toString(out, 'hex')
}

function unwrapKey(hex, keyPair) {
  try {
    const box = b4a.from(hex, 'hex')
    const out = b4a.alloc(box.byteLength - sodium.crypto_box_SEALBYTES)
    if (out.byteLength !== KEY) return null
    return sodium.crypto_box_seal_open(out, box, keyPair.publicKey, keyPair.secretKey) ? out : null
  } catch {
    return null
  }
}

// Encrypts a JSON value for the holder of a box key pair. Its length is rounded up, so that it says
// little about what is inside.
function sealFor(value, publicKey) {
  const text = JSON.stringify(value)
  const plain = b4a.from(text + ' '.repeat(PAD - (b4a.byteLength(text) % PAD)))
  const out = b4a.alloc(plain.byteLength + sodium.crypto_box_SEALBYTES)
  sodium.crypto_box_seal(out, plain, publicKey)
  return b4a.toString(out, 'base64')
}

// Returns null rather than throwing, like open.
function openFor(text, keyPair) {
  try {
    const buf = b4a.from(text, 'base64')
    const out = b4a.alloc(buf.byteLength - sodium.crypto_box_SEALBYTES)
    if (!sodium.crypto_box_seal_open(out, buf, keyPair.publicKey, keyPair.secretKey)) return null
    return JSON.parse(b4a.toString(out))
  } catch {
    return null
  }
}

// File chunks use one random key per file, so the chunk number is a safe nonce.
function chunkNonce(index) {
  const nonce = b4a.alloc(NONCE)
  nonce.writeUInt32LE(index, 0)
  return nonce
}

function sealChunk(plain, key, index) {
  const out = b4a.alloc(plain.byteLength + MAC)
  sodium.crypto_secretbox_easy(out, plain, chunkNonce(index), key)
  return out
}

function openChunk(box, key, index) {
  if (box.byteLength < MAC) throw new Error('This file is damaged')
  const out = b4a.alloc(box.byteLength - MAC)
  if (!sodium.crypto_secretbox_open_easy(out, box, chunkNonce(index), key)) {
    throw new Error('This file is damaged')
  }
  return out
}

module.exports = {
  randomBytes,
  randomId,
  seal,
  open,
  boxKeyPair,
  wrapKey,
  unwrapKey,
  sealFor,
  openFor,
  sealChunk,
  openChunk,
  KEY,
  MAC
}
