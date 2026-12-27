#!/usr/bin/env node
// Signs new versions of the app, so that installed copies accept them. See docs/updates.md.
//
//   node bin/release.js key
//     Makes the release key, once, locked with a password. Whoever has both can put any code on
//     the computers of everyone who uses the app. Without them, no installed copy updates again.
//   node bin/release.js sign <Dawley-1.2.3.dmg>
//     Asks for the password and writes update.json beside the file.
//
// The key is in ~/.p2p-community-release, or in the folder given with --dir.
const { parseArgs } = require('util')
const crypto = require('crypto')
const { on } = require('events')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { payload, verify } = require('../electron/updates')

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string', default: path.join(os.homedir(), '.p2p-community-release') },
    // The public key that the app has. Only tests need another one than in package.json.
    key: { type: 'string' }
  }
})
const keyFile = path.join(values.dir, 'release-key.json')

// Slow on purpose, about a second, against guessing the password.
const SCRYPT = { N: 2 ** 18, r: 8, p: 1, maxmem: 2 ** 29 }
const unlock = (password, salt) => crypto.scryptSync(password.normalize(), salt, 32, SCRYPT)

async function makeKey() {
  if (fs.existsSync(keyFile)) throw new Error(`There is a key already: ${keyFile}`)
  const password = await ask('Choose a password for the release key, of 12 characters or more:')
  if (password.length < 12) throw new Error('That is too short. No key was made')
  if (process.stdin.isTTY && (await ask('Type the password again:')) !== password) {
    throw new Error('Those are not the same. No key was made')
  }
  console.log('Making the key')
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const [salt, iv] = [crypto.randomBytes(16), crypto.randomBytes(12)]
  const cipher = crypto.createCipheriv('aes-256-gcm', unlock(password, salt), iv)
  const secret = Buffer.concat([cipher.update(privateKey.export({ format: 'der', type: 'pkcs8' })), cipher.final()])
  const base64 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.toString('base64')]))
  const saved = base64({ publicKey: publicKey.export({ format: 'der', type: 'spki' }), salt, iv, tag: cipher.getAuthTag(), secret })
  fs.mkdirSync(values.dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(keyFile, JSON.stringify(saved, null, 2) + '\n', { mode: 0o400, flag: 'wx' })
  console.log(`The key is in ${keyFile}`)
  console.log('Keep a copy of that file, and the password, somewhere other than this computer.')
  console.log(`Public key, for package.json: ${saved.publicKey}`)
}

async function sign() {
  const file = positionals[1]
  const [, version] = path.basename(file || '').match(/^Dawley-(\d+\.\d+\.\d+)\.dmg$/) || []
  if (!version) throw new Error('Pass a file named like Dawley-1.2.3.dmg')
  const saved = JSON.parse(fs.readFileSync(keyFile))
  if (saved.publicKey !== (values.key || require('../package.json').updates.key)) {
    throw new Error('Installed copies follow another key than this one, see "updates" in package.json')
  }
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  const info = { version, size: fs.statSync(file).size, sha256: hash.digest('hex') }
  console.log(`Version ${version}, SHA-256 ${info.sha256}`)

  const password = await ask('Password of the release key, to offer this version to everyone:')
  const bytes = (name) => Buffer.from(saved[name], 'base64')
  const decipher = crypto.createDecipheriv('aes-256-gcm', unlock(password, bytes('salt')), bytes('iv'))
  decipher.setAuthTag(bytes('tag'))
  let der
  try {
    der = Buffer.concat([decipher.update(bytes('secret')), decipher.final()])
  } catch {
    throw new Error('That is not the password. Nothing was signed')
  }
  const key = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  info.signature = crypto.sign(null, payload(info), key).toString('base64')
  if (!verify(info, saved.publicKey)) throw new Error('The signature does not match the key')
  const out = path.join(path.dirname(file), 'update.json')
  fs.writeFileSync(out, JSON.stringify(info, null, 2) + '\n')
  console.log(`Signed: ${out}`)
}

async function ask(question) {
  // Without a terminal, as in tests, the password is all there is to read.
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8').trim()
  console.log(question)
  console.log('(Nothing shows while you type. Press Return when you are done.)')
  const { stdin } = process
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  let answer = ''
  try {
    for await (const chunk of on(stdin, 'data')) {
      for (const c of chunk[0]) {
        if (c === '\r' || c === '\n') return answer
        if (c === '\x03') throw new Error('Stopped') // Control-C
        if (c === '\x7f' || c === '\b') answer = [...answer].slice(0, -1).join('')
        else if (c >= ' ') answer += c
      }
    }
  } finally {
    stdin.setRawMode(false)
    stdin.pause()
  }
}

const command = { key: makeKey, sign }[positionals[0]]
if (!command) {
  console.error('Use: release.js key, or release.js sign <Dawley-1.2.3.dmg>')
  process.exit(1)
}
command().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
