#!/usr/bin/env node
// An always-on member. Leave it running on any computer so that messages and files reach people
// who are never online at the same time, and so that new members can join at any hour.
const { parseArgs } = require('util')
const Community = require('../lib/community')

const { values } = parseArgs({
  options: {
    storage: { type: 'string', default: './aavant-peer' },
    invite: { type: 'string' },
    name: { type: 'string', default: 'Always-on peer' },
    bootstrap: { type: 'string' }
  }
})

async function main() {
  const bootstrap = values.bootstrap ? values.bootstrap.split(',') : undefined
  const community = new Community(values.storage, {
    mirror: true,
    bootstrap,
    deviceName: values.name
  })
  community.on('error', (err) => console.error(new Date().toISOString(), err.message))
  // Exit with an error, so that whatever keeps this running starts it again.
  community.on('crash', () => process.exit(1))
  await community.open()

  let state = await community.state()
  if (state.status === 'outdated') {
    console.error('This folder holds a community from an earlier version. Use an empty folder and a new invite.')
    await community.close()
    process.exit(1)
  }
  if (state.status === 'new') {
    if (!values.invite) {
      console.error('First run: pass an invite code with --invite <code>')
      await community.close()
      process.exit(1)
    }
    await community.join({ invite: values.invite, name: values.name })
  }

  let last = ''
  let checking = false
  const report = async () => {
    if (checking || community.closed) return
    checking = true
    try {
      state = await community.state()
      const where = state.community ? ` in ${state.community}` : ''
      const line = `${state.status}${where}, connected to ${state.peers}`
      if (line !== last) console.log(new Date().toISOString(), line)
      last = line
      // Nobody will write this peer's recovery phrase down. If it is lost, invite a new one.
      if (state.status === 'ready' && state.unsavedPhrase) await community.confirmPhrase()
      if (state.status === 'removed') {
        console.error('This peer was removed from the community.')
        await stop()
      }
    } finally {
      checking = false
    }
  }
  const timer = setInterval(() => report().catch(console.error), 2000)

  async function stop() {
    clearInterval(timer)
    await community.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
