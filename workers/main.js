// The chat backend. It runs on Bare in its own process and talks to the window over a pipe.
// Messages are JSON: { id, method, args } in, { id, result | error } and { event } out.
const FramedStream = require('framed-stream')
const goodbye = require('graceful-goodbye')
const fs = require('fs')
const Community = require('../lib/community')

const [dir, bootstrap] = Bare.argv.slice(2)
const pipe = new FramedStream(Bare.IPC)
const options = bootstrap ? { bootstrap: bootstrap.split(',') } : {}

const METHODS = new Set([
  'state', 'messages', 'message', 'search', 'markRead', 'create', 'join', 'cancelJoin', 'send', 'edit',
  'remove', 'react', 'pin', 'createRoom', 'editRoom', 'deleteRoom', 'setCommunity', 'setProfile',
  'setRole', 'transferOwnership', 'removeMember', 'leave', 'invite', 'createInvite',
  'revokeInvites', 'saveFile', 'readImage'
])

let community = null
let timer = null
let opening = start()
opening.catch((err) => write({ event: 'fatal', message: err.message }))

async function start() {
  const next = new Community(dir, options)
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
  await next.open()
  community = next
}

// Forgets this community on this device, so that the person can start or join another.
async function reset() {
  const { status } = await community.state()
  if (status === 'ready') {
    await community.leave()
    await new Promise((resolve) => setTimeout(resolve, 1500)) // let the news reach a peer
  }
  await community.close()
  await fs.promises.rm(dir, { recursive: true, force: true })
  await start()
}

pipe.on('data', async (data) => {
  const { id, method, args } = JSON.parse(data.toString())
  try {
    await opening
    let result = null
    if (method === 'reset') {
      opening = reset()
      await opening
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
