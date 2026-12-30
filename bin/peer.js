#!/usr/bin/env node
// An always-on member of one or more communities. Leave it running on any computer so that
// messages and files reach people who are never online at the same time, and so that new members
// can join at any hour.
const { parseArgs } = require('util')
const Client = require('../lib/client')

const { values } = parseArgs({
  options: {
    storage: { type: 'string', default: './peer-data' },
    invite: { type: 'string', multiple: true, default: [] },
    name: { type: 'string', default: 'Always-on peer' },
    bootstrap: { type: 'string' }
  }
})

const log = (...args) => console.log(new Date().toISOString(), ...args)

async function main() {
  const client = new Client(values.storage, {
    mirror: true,
    bootstrap: values.bootstrap ? values.bootstrap.split(',') : undefined,
    deviceName: values.name
  })
  client.on('error', (err) => console.error(new Date().toISOString(), err.message))
  await client.open()

  // The same command can be run again and again, so an invite that was used already is no problem.
  for (const invite of values.invite) {
    if (!client.has({ invite })) await client.join({ invite, name: values.name })
  }
  if ((await client.state()).communities.length === 0) {
    console.error('First run: pass an invite code with --invite <code>')
    await client.close()
    process.exit(1)
  }

  const last = new Map()
  let checking = false
  const report = async () => {
    if (checking || client.closed) return
    checking = true
    try {
      const { communities, unsavedPhrase } = await client.state()
      for (const { id, status, community, peers, message } of communities) {
        const where = community ? ` in ${community}` : ''
        const line = `${status}${where}, connected to ${peers}${message ? ': ' + message : ''}`
        if (line !== last.get(id)) log(line)
        last.set(id, line)
      }
      // Nobody will write this peer's recovery phrase down. If it is lost, invite a new one.
      if (unsavedPhrase) await client.confirmPhrase()
      // One whose community was deleted stays on, to tell the members who were offline.
      if (communities.every((c) => !['ready', 'syncing', 'joining', 'update-needed', 'ended'].includes(c.status))) {
        console.error('This peer is not in any community. Use an empty folder and a new invite.')
        await stop(1)
      }
    } finally {
      checking = false
    }
  }
  const timer = setInterval(() => report().catch(console.error), 2000)

  async function stop(code) {
    clearInterval(timer)
    await client.close()
    process.exit(code)
  }
  process.on('SIGINT', () => stop(0))
  process.on('SIGTERM', () => stop(0))
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
