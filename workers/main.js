// The chat backend. It runs on Bare in its own process and talks to the window over a pipe.
// Messages are JSON: { id, method, args } in, { id, result | error } and { event } out.
const FramedStream = require('framed-stream')
const goodbye = require('graceful-goodbye')
const fs = require('fs')
const Community = require('../lib/community')

const [dir, bootstrap] = Bare.argv.slice(2)
const pipe = new FramedStream(Bare.IPC)
const KINDS = { darwin: 'Mac', win32: 'Windows PC', linux: 'Linux computer' }
const deviceName = KINDS[Bare.platform] || 'Computer'
const options = bootstrap ? { bootstrap: bootstrap.split(',') } : {}

const METHODS = new Set([
  'state', 'messages', 'message', 'search', 'markRead', 'create', 'join', 'link', 'recover',
  'cancelJoin', 'send', 'edit',
  'remove', 'react', 'createPoll', 'vote', 'closePoll', 'addOption', 'deleteOption', 'polls',
  'pollVoters', 'pin', 'createRoom', 'editRoom', 'countOlder', 'deleteRoom', 'setCommunity', 'setProfile',
  'setRole', 'transferOwnership', 'removeMember', 'unban', 'leave', 'invite', 'createInvite',
  'revokeInvites', 'createLinkCode', 'cancelLinkCode', 'signOut', 'recoveryPhrase',
  'confirmPhrase', 'saveFile', 'readImage'
])

let community = null
let timer = null
let crashes = 0
let opening = start()
opening.catch((err) => write({ event: 'fatal', message: err.message }))

async function start() {
  const next = new Community(dir, { ...options, deviceName })
  next.on('update', () => {
    // Many changes can arrive at once while catching up; the window needs only one nudge.
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null
        write({ event: 'update' })
      }, 80)
    }
  })
  next.on('error', (err) => write({ event: 'problem', message: err.message }))
  next.once('crash', (err) => {
    if (crashes++ >= 3) return write({ event: 'fatal', message: err.message })
    opening = next.close().then(start)
    opening.then(
      () => write({ event: 'update' }),
      (err) => write({ event: 'fatal', message: err.message })
    )
  })
  await next.open()
  community = next
}

// Forgets this community on this device, so that the person can start or join another. Before
// that, a member either leaves for good or signs out just this device. Someone who leaves can also
// purge what they posted. If that reaches nobody in time, this device is kept, so that it can still
// pass it on, and the window shows that it is waiting.
async function reset({ leave = false, purge = false }) {
  const { status, devices } = await community.state()
  if (status === 'ready') {
    if (leave) await community.leave({ purge })
    else await community.signOut({ key: devices.find((d) => d.current).key })
    for (let i = 0; leave && purge && (await community.state()).purging; i++) {
      if (i === 20) return
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    await new Promise((resolve) => setTimeout(resolve, 1500)) // let the news reach a peer
  }
  opening = (async () => {
    await community.close()
    await fs.promises.rm(dir, { recursive: true, force: true })
    await start()
  })()
  await opening
  write({ event: 'update' })
}

pipe.on('data', async (data) => {
  const { id, method, args } = JSON.parse(data.toString())
  try {
    await opening
    let result = null
    if (method === 'reset') {
      await reset(args || {})
    } else if (METHODS.has(method)) {
      result = await community[method](args || {})
    } else {
      throw new Error('Unknown request')
    }
    write({ id, result: result === undefined ? null : result })
  } catch (err) {
    write({ id, error: err.message })
  }
})

goodbye(async () => {
  clearTimeout(timer)
  await opening.catch(() => {})
  if (community) await community.close()
})

// The window's process ends the pipe when the app quits.
pipe.on('end', () => goodbye.exit())
pipe.on('error', () => goodbye.exit())

function write(message) {
  if (!pipe.destroyed) pipe.write(JSON.stringify(message))
}
