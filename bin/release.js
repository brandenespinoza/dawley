#!/usr/bin/env node
// Signs new versions of the app, so that installed copies accept them. See docs/updates.md.
//
//   node bin/release.js key
//     Makes the release key, once, locked with a password. Whoever has both can put any code on
//     the computers of everyone who uses the app. Without them, no installed copy updates again.
//   node bin/release.js sign <Dawley-1.2.3.dmg> [Dawley-1.2.3.exe]
//     Asks for the password once and writes update.json beside the files.
//   node bin/release.js publish <1.2.3>
//     On a Mac where the GitHub command line tool is signed in: downloads the draft release,
//     checks the Mac app in it, signs the installers, and offers them to everyone after a separate yes.
//
// The key is in ~/.p2p-community-release, or in the folder given with --dir.
const { execFile } = require('child_process')
const crypto = require('crypto')
const { on } = require('events')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { parseArgs, promisify } = require('util')
const { fileName, infoFor, payload, unpack, verify } = require('../electron/updates')

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string', default: path.join(os.homedir(), '.p2p-community-release') },
    // The public key that the app has. Only tests need another one than in package.json.
    key: { type: 'string' }
  }
})
const { updates: source } = require('../package.json')
const appKey = values.key || source.key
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

const sign = () => signFiles(positionals.slice(1))

// The Mac's installer comes first, because installed Macs need it in update.json. The others may follow.
async function signFiles([file, ...others]) {
  const [, version] = path.basename(file || '').match(/^Dawley-(\d+\.\d+\.\d+)\.dmg$/) || []
  if (!version) throw new Error('Pass a file named like Dawley-1.2.3.dmg')
  if (others.length > 1 || (others[0] && path.basename(others[0]) !== fileName(version, 'windows'))) {
    throw new Error(`After it, pass only ${fileName(version, 'windows')}`)
  }
  const saved = JSON.parse(fs.readFileSync(keyFile))
  if (saved.publicKey !== appKey) {
    throw new Error('Installed copies follow another key than this one, see "updates" in package.json')
  }
  const describe = async (file) => {
    const hash = crypto.createHash('sha256')
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    const sha256 = hash.digest('hex')
    console.log(`${path.basename(file)}, SHA-256 ${sha256}`)
    return { size: fs.statSync(file).size, sha256 }
  }
  const info = { version, ...(await describe(file)) }
  if (others[0]) info.files = { windows: await describe(others[0]) }

  const bytes = (name) => Buffer.from(saved[name], 'base64')
  let der = null
  for (let tries = 1; der === null; tries++) {
    const password = await ask('Password of the release key, to sign this version:')
    const decipher = crypto.createDecipheriv('aes-256-gcm', unlock(password, bytes('salt')), bytes('iv'))
    decipher.setAuthTag(bytes('tag'))
    try {
      der = Buffer.concat([decipher.update(bytes('secret')), decipher.final()])
    } catch {
      if (tries === 3 || !process.stdin.isTTY) throw new Error('That is not the password. Nothing was signed')
      console.log('That is not the password. Try again')
    }
  }
  const key = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  for (const platform of ['mac', ...Object.keys(info.files || {})]) {
    const signature = crypto.sign(null, payload(infoFor(info, platform), platform), key).toString('base64')
    Object.assign(platform === 'mac' ? info : info.files[platform], { signature })
    if (!verify(infoFor(info, platform), saved.publicKey, platform)) throw new Error('The signature does not match the key')
  }
  const out = path.join(path.dirname(file), 'update.json')
  fs.writeFileSync(out, JSON.stringify(info, null, 2) + '\n')
  console.log(`Signed: ${out}`)
  return out
}

// Every step can be done again, so if this stops halfway, the same command goes on.
async function publish() {
  const version = positionals[1]
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('Pass a version, like 1.2.3')
  if (!fs.existsSync(keyFile)) throw new Error(`The release key is not on this computer: ${keyFile}`)
  const [, repo] = source.url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\//)
  const tag = 'v' + version
  const name = fileName(version, 'mac')
  const windows = fileName(version, 'windows')

  console.log(`Looking for the draft of Dawley ${version} on GitHub`)
  const draft = JSON.parse(await gh('release', 'view', tag, '--repo', repo, '--json', 'isDraft,assets'))
  if (!draft.isDraft) throw new Error(`Dawley ${version} is published already`)
  const extra = draft.assets.map((a) => a.name).filter((n) => ![name, windows, 'update.json'].includes(n))
  if (extra.length) throw new Error(`The draft has files that do not belong there: ${extra.join(', ')}`)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'))
  try {
    const files = []
    for (const file of [name, windows]) {
      const { size } = draft.assets.find((a) => a.name === file) || {}
      if (file === windows && !size) {
        console.log('There is no Windows installer in this draft, so Windows gets no update')
        continue
      }
      console.log(`Downloading ${file}. This can take a few minutes`)
      const done = showProgress(path.join(dir, file), size)
      await gh('release', 'download', tag, '--repo', repo, '--pattern', file, '--dir', dir).finally(done)
      files.push(path.join(dir, file))
    }
    console.log('Checking the Mac app')
    const app = path.join(dir, 'Dawley.app')
    await unpack(path.join(dir, name), app)
    const inside = JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/app/package.json')))
    if (inside.version !== version) throw new Error(`The app says that it is version ${inside.version}`)
    // With another key or address, whoever installs this version could never update again.
    if (inside.updates.key !== appKey || inside.updates.url !== source.url) {
      throw new Error('This app would not find or accept the next update')
    }
    console.log('The app is complete, and can update itself later\n')

    // The Windows installer can't be opened here. GitHub installed and checked it before making the draft.
    const signed = await signFiles(files)
    console.log('Uploading the signature')
    await gh('release', 'upload', tag, signed, '--clobber', '--repo', repo)
    const yes = await ask(`\nReady. Type yes and press Return to offer Dawley ${version} to everyone:`, { show: true })
    if (yes.trim().toLowerCase() !== 'yes') {
      console.log('Not published. The draft is still there, and the same command goes on from here')
      return
    }
    await gh('release', 'edit', tag, '--draft=false', '--prerelease=false', '--latest', '--repo', repo)
    console.log(`\nDone. Dawley ${version} is out: https://github.com/${repo}/releases/tag/${tag}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// So that a long download does not look stuck.
function showProgress(file, size) {
  if (!process.stdout.isTTY || !size) return () => {}
  const show = () => {
    const { size: got } = fs.statSync(file, { throwIfNoEntry: false }) || { size: 0 }
    process.stdout.write(`\r${Math.floor((got / size) * 100)}%`)
  }
  show()
  const timer = setInterval(show, 1000)
  return () => {
    clearInterval(timer)
    process.stdout.write('\r\x1b[K')
  }
}

async function gh(...args) {
  try {
    return (await promisify(execFile)('gh', args)).stdout
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('The GitHub command line tool, gh, is not on this computer')
    throw new Error(`GitHub answered: ${(err.stderr || err.message).trim()}`)
  }
}

async function ask(question, { show = false } = {}) {
  // Without a terminal, as in tests, the password is all there is to read.
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8').trim()
  console.log(question)
  if (!show) console.log('(Nothing shows while you type. Press Return when you are done.)')
  const { stdin } = process
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  let answer = ''
  try {
    for await (const chunk of on(stdin, 'data')) {
      for (const c of chunk[0]) {
        if (c === '\r' || c === '\n') {
          if (show) console.log()
          return answer
        }
        if (c === '\x03') throw new Error('Stopped') // Control-C
        if (c === '\x7f' || c === '\b') {
          if (show && answer) process.stdout.write('\b \b')
          answer = [...answer].slice(0, -1).join('')
        } else if (c >= ' ') {
          if (show) process.stdout.write(c)
          answer += c
        }
      }
    }
  } finally {
    stdin.setRawMode(false)
    stdin.pause()
  }
}

const command = { key: makeKey, sign, publish }[positionals[0]]
if (!command) {
  console.error('Use: release.js key, release.js sign <Dawley-1.2.3.dmg> [Dawley-1.2.3.exe], or release.js publish <1.2.3>')
  process.exit(1)
}
command().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
