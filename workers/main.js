// The chat backend. It runs on Bare in its own process and talks to the window over a pipe.
// Messages are JSON: { id, method, args, community } in, { id, result | error } and { event } out.
// Requests with a `community` go to that community, and the others to the whole client.
const FramedStream = require('framed-stream')
const goodbye = require('graceful-goodbye')
const Client = require('../lib/client')

const [dir, bootstrap] = Bare.argv.slice(2)
const pipe = new FramedStream(Bare.IPC)
const KINDS = { darwin: 'Mac', win32: 'Windows PC', linux: 'Linux computer' }
const deviceName = KINDS[Bare.platform] || 'Computer'
const options = bootstrap ? { bootstrap: bootstrap.split(',') } : {}

const CLIENT = new Set([
  'state', 'create', 'join', 'link', 'recover', 'leave', 'deleteCommunity', 'forget', 'signOut', 'block', 'setProfile',
  'setPicture', 'setBio', 'person', 'recoveryPhrase', 'confirmPhrase', 'chat', 'forward', 'chatSend', 'chatEdit', 'chatRemove',
  'chatReact', 'chatAccept', 'chatDecline', 'chatBlock', 'chatIgnore', 'chatClear', 'chatRead', 'chatFile',
  'chatSaveFile', 'chatReadImage', 'chatReadPreview', 'linkPreview', 'setPreviews', 'setRequests', 'setTakes', 'setMute', 'markAllRead'
])
const COMMUNITY = new Set([
  'messages', 'message', 'search', 'markRead', 'markMentions', 'send', 'forward', 'edit', 'remove', 'react', 'createPoll',
  'vote', 'closePoll', 'addOption', 'deleteOption', 'polls', 'pollVoters', 'pin', 'createRoom',
  'editRoom', 'countOlder', 'deleteRoom', 'setCommunity', 'setIcon', 'picture', 'setRole',
  'transferOwnership', 'removeMember', 'removePicture', 'unban', 'deleteAll', 'countPosts',
  'createInvite', 'editInvite', 'deleteInvite', 'setInvites', 'countInvites', 'createLinkCode',
  'report', 'countReviewers', 'dismissReports', 'cancelLinkCode', 'saveFile', 'readImage', 'readStill', 'readPreview',
  'setCopies', 'seenCopiesFull', 'shared', 'setBanner', 'addSection', 'renameSection', 'moveSection',
  'deleteSection'
])

const client = new Client(dir, { ...options, deviceName })
let timer = null
client.on('update', () => {
  // Many changes can arrive at once while catching up; the window needs only one nudge.
  if (timer === null) {
    timer = setTimeout(() => {
      timer = null
      write({ event: 'update' })
    }, 80)
  }
})
client.on('error', (err) => write({ event: 'problem', message: err.message }))
const opening = client.open()
opening.catch((err) => write({ event: 'fatal', message: err.message }))

pipe.on('data', async (data) => {
  const { id, method, args, community } = JSON.parse(data.toString())
  try {
    await opening
    const target = community ? client.get(community) : client
    if (!(community ? COMMUNITY : CLIENT).has(method)) throw new Error('Unknown request')
    const result = await target[method](args || {})
    write({ id, result: result === undefined ? null : result })
  } catch (err) {
    write({ id, error: err.message })
  }
})

goodbye(async () => {
  clearTimeout(timer)
  await opening.catch(() => {})
  await client.close()
})

// The window's process ends the pipe when the app quits.
pipe.on('end', () => goodbye.exit())
pipe.on('error', () => goodbye.exit())

function write(message) {
  if (!pipe.destroyed) pipe.write(JSON.stringify(message))
}
