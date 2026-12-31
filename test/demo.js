// Opens the app with an invented community, to try things out: npm run demo
// Everything runs on a small network on this computer and in the folder .demo, which starts empty each
// time. An installed Dawley and its communities are not touched, and can stay open.
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const Client = require('../lib/client')
const { until, synced } = require('./helpers')

const root = path.join(__dirname, '..')
const dir = path.join(root, '.demo')
const CHATTER = ['Has anybody seen the ladder?', 'The new lights in the hall look great.', 'I can bring the drill on Saturday.', 'Who has the key to the roof?', 'The parcel for 4B is with me.', 'Thanks everyone!']

async function main() {
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('Preparing the demo, this takes a moment…')
  const testnet = await createTestnet(4)
  const people = []
  const person = async (id) => {
    const client = new Client(path.join(dir, id, 'data'), { bootstrap: testnet.bootstrap, maintainDelay: 300, linger: 300, syncDelay: 50 })
    client.on('error', () => {})
    await client.open()
    people.push(client)
    return client
  }
  const close = async () => {
    for (const p of people) await p.close().catch(() => {})
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const you = await person('you')
  const street = await you.create({ community: 'Harbor Street Tenants', name: 'Rosa Delgado' })
  const home = you.get(street)
  const invite = await home.createInvite({ label: 'Flyer' })
  await home.createInvite({ label: 'Website' })
  const join = async (name) => {
    const client = await person(name.split(' ')[0].toLowerCase())
    const c = client.get(await client.join({ invite, name }))
    await until(async () => (await c.state()).status === 'ready' && !(await c.state()).locked, name + ' joins')
    return c
  }
  const imani = await join('Imani Cole')
  const walt = await join('Walt Brennan')
  const june = await join('June Abbott')
  const bob = await join('Bob Spam')
  const troll = await join('Old Troll')
  const all = [home, imani, walt, june, bob]
  await home.setRole({ key: imani.me, role: 'admin' })
  await home.setRole({ key: walt.me, role: 'mod' })
  const building = await home.addSection({ name: 'The building' })
  const news = await home.createRoom({ kind: 'channel', name: 'Announcements', about: 'News from the owner', section: building })
  const general = await home.createRoom({ kind: 'room', name: 'General', about: 'Talk about anything' })
  await home.createRoom({ kind: 'room', name: 'Repairs' })
  await synced(...all)
  const meeting = await home.send({ room: news, text: 'The next meeting is on Thursday at 7.' })
  await imani.send({ room: news, text: 'The elevator is fixed. Thanks for climbing the stairs all week.' })
  await home.send({ room: general, text: 'Hello neighbors' })
  const boiler = await june.send({ room: general, text: 'Hi! The boiler is loud again.' })
  const spam = await bob.send({ room: general, text: 'Buy pills now' })
  await synced(...all)
  await june.react({ id: meeting, emoji: '👍', on: true })
  await june.report({ id: spam })
  await home.pin({ id: boiler, on: true })
  await home.removeMember({ key: troll.me, posts: false })
  await you.setBio({ bio: 'Tenant since 2009. Ask me about the boiler.' })
  await synced(...all)
  await you.close()
  people.splice(people.indexOf(you), 1)

  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const args = [root, '--storage', path.join(dir, 'you'), '--bootstrap', bootstrap]
  if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
  const app = spawn(require('electron'), args, { stdio: 'inherit' })
  // Somebody writes now and then, which must not disturb what you are doing.
  let turn = 0
  const timer = setInterval(() => june.send({ room: general, text: CHATTER[turn++ % CHATTER.length] }).catch(() => {}), 20000)
  console.log('The demo is open. You are Rosa Delgado, and June writes something every 20 seconds.\nQuit the demo to erase its data.')
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.kill())
  await new Promise((resolve) => app.once('exit', resolve))
  clearInterval(timer)
  await close()
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
