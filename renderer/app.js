import { h, icon, iconButton, badge, rich, plain, dialog, field, menu, closeMenu, toast, when, time, bytes } from './dom.js'
import { avatar, base64, choosePicture, fillPicture, urlOf } from './pictures.js'
import { createMailbox, deletePrivate, blockPerson, ignorePerson, chooseWriters, showBlocked } from './chats.js'
import { createHome } from './home.js'
import { isQuiet, newInRooms, newInChats, muteButton, muteItems, muteMark } from './mute.js'
import { logo } from './logo.js'
import { tagger, offerPeople } from './mentions.js'
import { linkCard, linkDraft } from './links.js'
import { PICTURES, isPicture, isVideo, openViewer, checkViewer, videoCard, drawStill } from './viewer.js'
import { isSound, readSound, soundCard, soundBar, toggleSound, pauseSound, checkSound, follow, drawPlay } from './sound.js'
import { sendFiles } from './attach.js'
import { newPoll, pollCard, endPoll } from './polls.js'

const root = document.getElementById('app')
const REACTIONS = ['👍', '❤️', '😂', '🎉', '🔥', '👏', '🤔', '😢']
const ROLES = { owner: 'Owner', admin: 'Admin', mod: 'Mod', user: 'Member', removed: 'Removed', left: 'Left' }
const PAGE = 60
const COMMENTS = 20 // of a post, when they open
const BANNER = { width: 960, height: 456 } // pixels
const MAILBOX = 'messages' // on screen instead of a community
const HOME = 'home' // the same

const unwrap = ({ result, error }) => {
  if (error !== undefined) throw new Error(error)
  return result
}
// Requests about the person and all their communities, and requests to the community on screen.
const app = new Proxy({}, { get: (_, method) => async (args) => unwrap(await window.bridge.call(method, args)) })
const api = new Proxy({}, { get: (_, method) => async (args) => unwrap(await window.bridge.call(method, args, community)) })
const attempt = (promise) => promise.catch((err) => toast(err.message))

const APP = window.bridge.appName
document.title = APP

let client = null // the person's name, devices and communities
let community = localStorage.getItem('community') // the id of the one on screen, HOME, MAILBOX, or null to add one
let state = null // that community
let shell = null // the list of communities and the space beside it
let layout = null // a community's fixed parts, once built
let screen = null
let selected = null // room id
const lastRooms = new Map() // community id -> room id
// null, { kind: 'members' }, { kind: 'polls' }, { kind: 'devices' }, { kind: 'invites' }, { kind: 'settings' }, { kind: 'copies' }, { kind: 'reports' }, { kind: 'about', tab } or { kind: 'person', key, name, back }
let side = null
const drafts = new Map()
const pictures = new Map() // message id/index -> where the content of its picture, video or sound is
const stills = new Map() // the same for the opening pictures of videos, as { url, width, height, length }
const sounds = new Map() // the same for what is known about sounds, as { title, artist, length, url }
let newVersion = null // of the app itself, once it is downloaded
let faces = new Map() // person -> their picture, { community, id }, on the screen that is shown
let mailbox = null
let home = null

// ---- Refreshing ----

// Only one refresh runs at a time. A request made meanwhile repeats it, and resolves with it.
let refreshing = null
let again = false
function refresh() {
  if (refreshing) again = true
  else refreshing = runRefresh().finally(() => (refreshing = null))
  return refreshing
}

// A button that is redrawn between pressing and letting go of it never gets the click. So drawing waits
// for that, but not for long, because letting go of a scrollbar is never reported.
let press = null
const release = () => {
  if (press) setTimeout(press.done) // after the click
  press = null
}
window.addEventListener('pointerdown', () => {
  release()
  press = {}
  press.over = new Promise((resolve) => (press.done = resolve))
  setTimeout(press.done, 1000)
}, true)
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, release, true)
const released = () => press && press.over

async function runRefresh() {
  try {
    do {
      again = false
      const previous = client
      const wanted = community
      const latest = await app.state({ selected: community })
      await released()
      client = latest
      if (community !== wanted) {
        again = true
        continue
      }
      const { communities } = client
      if (previous === null && community === null && communities.length) open(communities[0])
      if (community !== null && !isOnScreen(community)) open(communities[0])
      state = communities.find((c) => c.id === community) || { status: hasOwnScreen(community) ? community : 'new' }
      faces = new Map(
        hasOwnScreen(community)
          ? [...waitingFaces(), ...[client.self, ...client.chats].map((p) => [p.key, p.picture])]
          : (state.members || []).map((m) => [m.key, m.picture && { community, id: m.picture }])
      )
      // Only the community that was asked for comes with all it takes to show it.
      if (state.status === 'ready' && !state.members) again = true
      else await render()
      await checkViewer()
      await checkSound()
      notify(previous)
    } while (again)
  } catch (err) {
    toast(err.message)
  }
}

// Home shows people from communities who mentioned this person.
const waitingFaces = () => client.communities.flatMap((c) => (c.mentions || []).map((m) => [m.from, m.picture && { community: c.id, id: m.picture }]))

const hasMailbox = () => client.self !== null && (client.chats.length > 0 || !client.takes || client.communities.some((c) => c.status === 'ready'))
const hasOwnScreen = (id) => id === MAILBOX || id === HOME
const isOnScreen = (id) => (hasOwnScreen(id) ? hasMailbox() : client.communities.some((c) => c.id === id))

// Puts another community on screen, or with none, the ways to add one. Needs a refresh to show.
function open(next) {
  const id = next ? next.id : null
  if (id === community) return
  lastRooms.set(community, selected)
  community = id
  selected = lastRooms.get(id) || null
  side = null
  if (layout) layout.search.value = ''
  if (id === null) localStorage.removeItem('community')
  else localStorage.setItem('community', id)
}

const show = (id) => {
  open(id && { id })
  return refresh()
}

window.bridge.onEvent((message) => {
  if (message.event === 'update') refresh()
  else if (message.event === 'app-update') showUpdate(message.version)
  else if (message.event === 'fatal') {
    layout = null
    screen = 'fatal'
    root.replaceChildren(card(APP + ' ran into a problem', h('p', {}, message.message)))
  } else console.warn(message.message)
})
window.addEventListener('focus', refresh)
window.bridge.theme().then(({ result }) => (theme = result))
window.bridge.appUpdate().then(({ result }) => showUpdate(result))

// The new version is installed when the app quits. This only offers to do that now.
function showUpdate(version) {
  newVersion = version || null
  if (layout) layout.update.hidden = newVersion === null
  if (state && state.status === 'update-needed') screen = null
  if (state && ['update-needed', HOME].includes(state.status)) refresh()
}
const updateButton = (attrs) =>
  h('button', { type: 'button', ...attrs, onclick: () => attempt(window.bridge.restart().then(unwrap)) }, h('strong', {}, `Restart to update ${APP}`))

function notify(previous) {
  const ready = client.communities.filter((c) => c.status === 'ready')
  window.bridge.setBadge(ready.reduce((n, c) => n + countsOf(c).loud, countsOf(null).loud))
  if (!previous || document.hasFocus()) return
  // What was hidden while private messages were off, or their writer was ignored, is not new.
  for (const c of previous.takes ? client.chats : []) {
    const old = previous.chats.find((p) => p.key === c.key)
    if (!c.unread || c.mute || previous.ignored.some((p) => p.key === c.key) || (old && c.unread <= old.unread)) continue
    const note = new Notification(c.name, { body: c.status === 'request' ? 'Wants to message you' : preview(c.last) })
    note.onclick = () => {
      window.focus()
      attempt(openChat(c.key))
    }
  }
  for (const c of ready) {
    const old = previous.communities.find((p) => p.id === c.id)
    if (old && old.status === 'ready') notifyFrom(c, old)
  }
}

const reportsIn = (c) => (c.reports || []).length
const reportCount = (n) => `${n} reported ${n === 1 ? 'message' : 'messages'}`

// How much is new in a community, or in private: { loud, quiet }. Muting does not silence reports.
function countsOf(c) {
  if (!c) return newInChats(client.chats)
  const { loud, quiet } = newInRooms(c)
  // Comments are not counted as new, except for those that mention this person.
  const comments = (c.mentions || []).filter((m) => m.parent && !isQuiet(c, c.rooms.find((r) => r.id === m.room) || {})).length
  return { loud: loud + reportsIn(c) + comments, quiet }
}

const setMute = (place, to) => attempt(app.setMute({ ...place, ...to }))

function notifyFrom(c, previous) {
  const tell = (title, body, run) => {
    const note = new Notification(client.communities.length > 1 ? `${title} (${c.community})` : title, { body })
    note.onclick = () => {
      window.focus()
      attempt(show(c.id).then(run))
    }
  }
  // The message itself stays out of it: nobody should have to see it unprepared.
  const reported = new Set((previous.reports || []).flatMap((r) => r.by.map((p) => r.post.id + '/' + p.key)))
  for (const { post, by } of c.reports || []) {
    const fresh = by.filter((p) => p.key !== c.me.key && !reported.has(post.id + '/' + p.key))
    const room = c.rooms.find((r) => r.id === post.room)
    if (fresh.length) tell(`Report in ${room ? room.name : c.community}`, `${fresh.map((p) => p.name).join(', ')} reported a message by ${post.name}`, openReports)
  }
  const known = new Set(previous.votes.map((v) => v.key))
  for (const vote of c.votes) {
    if (known.has(vote.key) || isQuiet(c, c.rooms.find((r) => r.id === vote.room) || {})) continue
    tell(vote.question, `${vote.name} voted for ${vote.choices.join(', ')}`, () => openMessage({ id: vote.poll, room: vote.room, parent: vote.parent }))
  }
  const mentioned = new Set(previous.mentions.map((m) => m.id))
  const told = new Set()
  for (const m of c.mentions) {
    const room = c.rooms.find((r) => r.id === m.room)
    if (mentioned.has(m.id) || !room || isQuiet(c, room)) continue
    told.add(m.id)
    tell(`${m.name} mentioned you in ${room.name}`, preview(m), () => openMessage(m))
  }
  for (const room of c.rooms) {
    const old = previous.rooms.find((r) => r.id === room.id)
    if (!room.last || room.last.own || told.has(room.last.id) || isQuiet(c, room) || (old && room.unread <= old.unread)) continue
    tell(room.name, `${room.last.name}: ${preview(room.last)}`, () => select(room.id))
  }
}

async function render() {
  if (screen === 'fatal') return
  renderRail()
  if (state.status === 'ready') {
    if (!layout) buildLayout()
    if (!state.rooms.some((r) => r.id === selected)) selected = state.rooms.length ? state.rooms[0].id : null
    renderSidebar()
    renderHeader()
    await layout.main.update()
    await renderSide()
    return
  }
  layout = null
  if (community === MAILBOX) {
    if (screen !== MAILBOX) {
      shell.stage.replaceChildren(getMailbox().el)
      getMailbox().arrive()
    }
    screen = MAILBOX
    return getMailbox().render(client)
  }
  if (community === HOME) {
    if (screen !== HOME) shell.stage.replaceChildren(getHome().el)
    screen = HOME
    return getHome().render(client, { version: newVersion })
  }
  // Redrawing a form would lose what the person has typed.
  const next = state.purging ? 'purging' : state.status
  const key = [community, next, state.community].join('/')
  if (screen === key) return
  screen = key
  shell.stage.replaceChildren(SCREENS[next]())
}

const getMailbox = () => (mailbox = mailbox || createMailbox({ app, attempt, messageView, person: face, drawPerson, preview, refresh }))

const getHome = () =>
  (home =
    home ||
    createHome({
      app,
      attempt,
      go: {
        chat: (key) => openChat(key),
        community: (id) => show(id),
        room: (id, room) => show(id).then(() => select(room)),
        message: (id, { id: message, room, parent }) => show(id).then(() => openMessage({ id: message, room, parent })),
        reports: (id) => show(id).then(openReports)
      },
      counts: countsOf,
      person: face,
      emblem,
      drawPerson,
      preview,
      storageBar,
      updateButton,
      refresh
    }))

function openHome() {
  getHome().reset()
  return show(HOME)
}

const openChat = (key) => {
  open({ id: MAILBOX })
  return getMailbox().open(key)
}

// ---- Light and dark ----

const darkMode = window.matchMedia('(prefers-color-scheme: dark)')
let theme = 'system' // or 'light' or 'dark', once the person chose

const setTheme = (wanted) => attempt(window.bridge.setTheme(wanted).then(unwrap).then(() => (theme = wanted)))

const themeButton = h('button', { type: 'button', class: 'icon-button theme', onclick: () => setTheme(darkMode.matches ? 'light' : 'dark') })
function drawThemeButton() {
  const label = darkMode.matches ? 'Switch to light mode' : 'Switch to dark mode'
  themeButton.title = label
  themeButton.setAttribute('aria-label', label)
  themeButton.replaceChildren(icon(darkMode.matches ? 'sun' : 'moon'))
}
darkMode.addEventListener('change', drawThemeButton)
drawThemeButton()

// ---- The list of communities ----

function renderRail() {
  if (!shell) {
    shell = { rail: h('nav', { class: 'rail', 'aria-label': 'Communities' }), stage: h('div', { class: 'stage' }) }
    root.replaceChildren(h('div', { class: 'shell' }, shell.rail, h('div', { class: 'shell-main' }, soundBar(), shell.stage)))
  }
  const { communities } = client
  shell.rail.hidden = communities.length === 0 && !hasMailbox()
  const waiting = countsOf(null)
  const unreadPrivate = waiting.loud + waiting.quiet
  const drawn = JSON.stringify([community, waiting, hasMailbox(), communities.map((c) => [c.id, c.key, c.community, c.icon, c.status, c.mute, newInRooms(c), reportsIn(c)])])
  if (shell.drawn === drawn) return
  shell.drawn = drawn
  const focused = document.activeElement && document.activeElement.dataset.community
  const rat = hasMailbox() && h(
    'button',
    { type: 'button', class: community === HOME ? 'tile current' : 'tile', title: 'Home', 'aria-label': 'Home', 'aria-current': community === HOME ? 'true' : null, onclick: openHome },
    h('span', { class: 'logo-face' }, logo())
  )
  if (rat) rat.dataset.community = HOME
  const messages = h(
    'button',
    {
      type: 'button',
      class: community === MAILBOX ? 'tile current' : 'tile',
      title: 'Messages',
      'aria-label': unreadPrivate ? `Messages, ${unreadPrivate} unread` : 'Messages',
      'aria-current': community === MAILBOX ? 'true' : null,
      onclick: () => show(MAILBOX)
    },
    h('span', { class: 'avatar mailbox' }, icon('chat')),
    badge(waiting.loud || waiting.quiet, !waiting.loud)
  )
  messages.dataset.community = MAILBOX
  shell.rail.replaceChildren(
    h('div', { class: rat ? 'logo button-logo' : 'logo' }, rat || logo()),
    ...(hasMailbox() ? [messages] : []),
    ...communities.map((c) => {
      const { loud, quiet } = countsOf(c)
      const reports = reportsIn(c)
      const unread = loud + quiet - reports
      const name = c.community || (c.status === 'joining' ? 'Waiting to join' : 'Community')
      const tile = h(
        'button',
        {
          type: 'button',
          class: c.id === community ? 'tile current' : 'tile',
          title: c.mute ? name + ' (muted)' : name,
          'aria-label': [name, c.mute && 'muted', unread > 0 && `${unread} unread`, reports > 0 && reportCount(reports)].filter(Boolean).join(', '),
          'aria-current': c.id === community ? 'true' : null,
          onclick: () => show(c.id),
          oncontextmenu: (e) => c.status === 'ready' && menu(e, muteItems(c.mute, (to) => setMute({ community: c.id }, to), ' community'))
        },
        c.status === 'ready' || c.community ? emblem(c, name) : h('span', { class: 'avatar waiting' }, '…'),
        badge(loud || quiet, !loud)
      )
      tile.dataset.community = c.id
      if (c.status !== 'ready') tile.classList.add('inactive')
      return tile
    }),
    iconButton('plus', 'Add a community', () => show(null), { class: community === null ? 'icon-button add current' : 'icon-button add' }),
    themeButton
  )
  const again = focused && shell.rail.querySelector(`[data-community="${focused}"]`)
  if (again) again.focus()
}

// ---- Before and after membership ----

const nameField = () => !client.name && field('Your name', { name: 'name', required: true, maxLength: 48 })

const card = (title, ...body) => h('main', { class: 'welcome' }, h('section', { class: 'card' }, h('h1', {}, title), body))

const SCREENS = {
  new() {
    const form = (action, run, ...fields) => {
      const error = h('p', { class: 'form-error', role: 'alert' })
      const button = h('button', { class: 'button' }, action)
      const el = h(
        'form',
        {
          async onsubmit(event) {
            event.preventDefault()
            button.disabled = true
            error.textContent = ''
            try {
              await show(await run(Object.fromEntries(new FormData(el))))
            } catch (err) {
              error.textContent = err.message
              button.disabled = false
            }
          }
        },
        ...fields,
        error,
        button
      )
      return el
    }
    return h(
      'main',
      { class: 'welcome' },
      h(
        'section',
        { class: 'card' },
        h('h1', {}, 'Join a community'),
        h('p', {}, 'Paste the invite code that someone sent you.'),
        form(
          'Join',
          (v) => app.join(v),
          field('Invite code', { name: 'invite', required: true, autocomplete: 'off', spellcheck: false }),
          nameField()
        )
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Start a community'),
        h('p', {}, 'You become its owner. It lives on the members’ devices, not on a server.'),
        form(
          'Create community',
          (v) => app.create(v),
          field('Community name', { name: 'community', required: true, maxLength: 64 }),
          nameField()
        )
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Already a member?'),
        h('p', {}, 'Use this computer as the same person, with your name and all your communities.'),
        h('button', { type: 'button', class: 'button', onclick: linkThisDevice }, 'Link this device'),
        h('button', { type: 'button', class: 'button quiet', onclick: recover }, 'Use your recovery phrase')
      )
    )
  },
  joining: () =>
    card(
      state.by === 'recover' ? 'Looking for your community' : state.community ? `Joining ${state.community}` : 'Waiting to be let in',
      h('p', {}, 'You join as soon as any member is online. You can leave this open, or quit and come back later.'),
      h('p', {}, WAITING[state.by]),
      h('button', { class: 'button quiet', onclick: forget }, 'Cancel')
    ),
  refused: () =>
    card(
      'You can’t join this community',
      h('p', {}, 'Someone may have removed you from it before. In that case an admin or the owner has to take you off the ban list first. Then ask for an invite and try again.'),
      h('button', { class: 'button quiet', onclick: forget }, 'Back')
    ),
  'not-member': () => over('You are not in this community', 'You left it or were removed. Your recovery phrase still brings back your other communities.'),
  failed: () => over('This community can’t be opened', `Something is wrong with its data on this device: ${state.message}. Restart ${APP} to try again, or erase it here and join with a new invite.`),
  syncing: () => card('Catching up', h('p', {}, 'Getting the community’s history from other members.')),
  removed: () => over('You were removed', 'A moderator or admin removed you from this community. You no longer receive messages, and cannot rejoin unless an admin or the owner takes you off the ban list.'),
  'signed-out': () => over('This device is signed out', 'You signed it out from another of your devices, or recovered your account. It no longer receives messages.', forgetSignedOut),
  'update-needed': () =>
    card(
      `This community needs a newer ${APP}`,
      h('p', {}, newVersion ? 'It is ready. Your messages and settings stay as they are.' : `${APP} looks for it every hour, and downloads it by itself. Your messages and settings stay as they are.`),
      newVersion && updateButton({ class: 'button' })
    ),
  ended: () =>
    card(
      `${state.community} was deleted`,
      h('p', {}, state.own ? 'You deleted it on another of your devices, for everyone in it.' : 'Its owner deleted it for everyone in it. Your private messages are still here.'),
      state.home && h('p', {}, PHRASE_WARNING),
      h('button', { class: 'button', onclick: forget }, 'OK')
    ),
  outdated: () => over('Made with an earlier version', `This version of ${APP} cannot open the community on this device. Erase it here, then start a new one or join with a new invite.`),
  purging: () =>
    over('You left', `Nobody has received your request to erase your content yet. Keep ${APP} open until this message changes; you can use your other communities meanwhile. If you erase the community from this device now, your content stays with the others.`),
  left: () => over('You left', 'You are no longer a member of this community.')
}

const PHRASE_WARNING = 'Your recovery phrase looks for your communities there first. If you ever need the phrase, you now also need an invite code from another of your communities.'

const WAITING = {
  join: 'If this takes long, the code may have been used or cancelled. Ask for a new one.',
  link: 'Keep the app open on your other device until your communities appear.',
  recover: 'Your other communities appear on the left as they are found. If this takes long, cancel, and add an invite code from one of your communities to your phrase.'
}

const forget = () => attempt(app.forget({ id: community }).then(refresh))

const forgetSignedOut = () =>
  attempt(
    (async () => {
      for (const { id } of client.communities.filter((c) => c.status === 'signed-out')) await app.forget({ id })
      await refresh()
    })()
  )

const linkThisDevice = async () => {
  const id = await dialog({
    title: 'Link this device',
    body: [
      h('p', {}, 'On a device you already use, open Your devices and choose Link a device. Paste the code here.'),
      field('Device code', { name: 'code', required: true, autocomplete: 'off', spellcheck: false })
    ],
    action: 'Link',
    submit: (data) => app.link({ code: data.get('code') })
  })
  if (id) show(id)
}

const recover = async () => {
  const id = await dialog({
    title: 'Use your recovery phrase',
    body: [
      field('Your 12 words, in order', { name: 'phrase', multiline: true, rows: 4, required: true, autocomplete: 'off', spellcheck: false }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'others', checked: true }), 'Sign out all my other devices'),
      h('p', {}, 'Leave this on if a device was lost or stolen.'),
      field('Invite code (optional)', { name: 'invite', autocomplete: 'off', spellcheck: false }),
      h('p', {}, 'Only if the words alone find nothing: a code from any community you are in.')
    ],
    action: 'Recover',
    submit: (data) => app.recover({ phrase: data.get('phrase'), others: data.has('others'), invite: data.get('invite') })
  })
  if (id) show(id)
}

const over = (title, text, run = forget) =>
  card(title, h('p', {}, text), h('button', { class: 'button', onclick: run }, 'Erase it from this device'))

// ---- Main screen ----

function buildLayout() {
  screen = 'main'
  layout = {
    sidebar: h('div', { class: 'sidebar-body' }),
    banner: h('div', { class: 'banner', hidden: true }),
    title: h('button', { type: 'button', class: 'community-name', onclick: communityMenu }),
    foot: h('button', { type: 'button', class: 'me', onclick: accountMenu }),
    reports: h('button', { type: 'button', class: 'report-notice', hidden: true, onclick: () => openReports() }),
    update: updateButton({ class: 'update-notice', hidden: newVersion === null }),
    phrase: h('button', { type: 'button', class: 'phrase-notice', hidden: true, onclick: savePhrase }, h('strong', {}, 'Save your recovery phrase'), h('span', {}, 'Without it, losing this device means losing your account.')),
    copies: h('button', { type: 'button', class: 'copies-notice', hidden: true, onclick: openCopies }, h('strong', {}, 'The space for files is full'), h('span', {}, 'Older files are left out. Allow more space to keep them.')),
    search: h('input', { type: 'search', placeholder: 'Search messages', 'aria-label': 'Search messages', oninput: () => runSearch() }),
    header: h('header', { class: 'room-header' }),
    pinned: h('div', { class: 'pinned', hidden: true }),
    main: messageView(() => (selected ? { room: selected } : null)),
    side: h('aside', { class: 'side', hidden: true })
  }
  shell.stage.replaceChildren(
    h(
      'div',
      { class: 'layout' },
      h('nav', { class: 'sidebar', 'aria-label': 'Rooms and channels' }, h('div', { class: 'sidebar-top' }, layout.banner, layout.title, h('label', { class: 'search' }, icon('search'), layout.search)), layout.sidebar, layout.reports, layout.update, layout.copies, layout.phrase, layout.foot),
      h('main', { class: 'conversation' }, layout.header, layout.pinned, layout.main.el),
      layout.side
    )
  )
}

const bannerId = () => state.banner && state.id + '/' + state.banner
async function loadBanner() {
  const [id, at] = [state.banner, state.id]
  return unwrap(await window.bridge.call('picture', { id }, at))
}

function renderSidebar() {
  if (layout.banner.dataset.picture !== String(bannerId())) {
    layout.banner.dataset.picture = String(bannerId())
    layout.banner.hidden = !state.banner
    layout.banner.replaceChildren()
    if (state.banner) fillPicture(layout.banner, bannerId(), loadBanner)
  }
  layout.title.replaceChildren(h('span', {}, state.community), muteMark(state.community, state.mute), icon('down'))
  layout.phrase.hidden = !client.unsavedPhrase
  const reports = reportsIn(state)
  layout.reports.hidden = reports === 0
  layout.reports.replaceChildren(icon('flag'), h('strong', {}, reportCount(reports)))
  layout.copies.hidden = !state.copies.alert
  const link = state.peers === 0 ? 'Nobody else online' : `Connected to ${state.peers}`
  layout.foot.replaceChildren(
    face(state.me.name, state.me.key),
    h('span', { class: 'me-text' }, h('strong', {}, state.me.name), h('small', {}, `${ROLES[state.me.role]} · ${link}`))
  )
  if (layout.search.value.trim()) return
  // Without sections of their own there is always a place for channels and one for rooms, so that
  // admins find out how to add them.
  const others = (kind, title, empty) => {
    const rooms = state.rooms.filter((r) => r.kind === kind && !r.section)
    if (!rooms.length && state.sections.length) return ''
    return h(
      'section',
      {},
      h('div', { class: 'section-title' }, h('h2', {}, title), state.canRunRooms && iconButton('plus', `New ${kind}`, () => editRoom(kind))),
      rooms.length ? rooms.map(roomRow) : h('p', { class: 'empty' }, empty)
    )
  }
  const section = ({ id, name }) => {
    const rooms = state.rooms.filter((r) => r.section === id).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'channel' ? -1 : 1))
    if (!rooms.length && !state.canRunRooms) return ''
    return h(
      'section',
      { 'aria-label': name },
      h(
        'div',
        { class: 'section-title' },
        h('h2', {}, name),
        state.canRunRooms && iconButton('more', 'Manage ' + name, (e) => sectionMenu(e, id)),
        state.canRunRooms && iconButton('plus', 'Add to ' + name, (e) => menu(e, [{ label: 'New channel', run: () => editRoom('channel', null, id) }, { label: 'New room', run: () => editRoom('room', null, id) }]))
      ),
      rooms.length ? rooms.map(roomRow) : h('p', { class: 'empty' }, 'Nothing here yet. Add a new room, or edit one to move it here.')
    )
  }
  layout.sidebar.replaceChildren(
    ...state.sections.map(section),
    others('channel', 'Channels', state.canRunRooms ? 'Channels are for announcements. Only admins post in them.' : 'No channels yet'),
    others('room', 'Rooms', state.canRunRooms ? 'Rooms are for conversation. Everyone can post.' : 'No rooms yet')
  )
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 120)
// Text that is nothing but formatting marks is shown as typed.
const preview = (m) => (m.forwarded || m.forward ? `Forwarded from ${m.forwarded || m.forward.name}: ` : '') + contentOf(m)
const contentOf = (m) => (m.poll ? 'Poll: ' + m.poll.question : '') || oneLine(plain(m.text)) || oneLine(m.text) || (m.files ? (m.files === 1 ? 'Attached a file' : `Attached ${m.files} files`) : 'Locked message')

const mentionsIn = (room) => state.mentions.filter((m) => m.room === room)
const mentionCount = (n) => (n === 1 ? 'You were mentioned' : `You were mentioned ${n} times`)

// One line. What was last said is in the tooltip. The sign for a mention leads to it. For the keyboard,
// the button above the composer does the same.
function roomRow(room) {
  const { last } = room
  const mentions = mentionsIn(room.id)
  return h(
    'button',
    {
      type: 'button',
      class: 'row room-row' + (room.id === selected ? ' current' : '') + (room.unread > 0 && !isQuiet(state, room) ? ' new' : ''),
      title: last ? `${last.own ? 'You' : last.name}: ${preview(last)} (${when(last.ts)})` : room.about || 'No messages yet',
      'aria-current': room.id === selected ? 'true' : null,
      onclick: () => select(room.id),
      oncontextmenu: (e) => roomMenu(e, room, roomMuteItems(room))
    },
    icon(room.kind),
    h('strong', {}, room.name),
    muteMark(room.name, room.mute),
    mentions.length > 0 && h('span', { class: 'unread at', role: 'img', title: mentionCount(mentions.length), 'aria-label': mentionCount(mentions.length), onclick: (e) => (e.stopPropagation(), attempt(openMessage(mentions[0]))) }, '@'),
    badge(room.unread, isQuiet(state, room))
  )
}

let searchTimer = null
function runSearch() {
  clearTimeout(searchTimer)
  const text = layout.search.value.trim()
  if (!text) return renderSidebar()
  searchTimer = setTimeout(async () => {
    const found = await attempt(api.search({ text }))
    if (!found || layout.search.value.trim() !== text) return
    layout.sidebar.replaceChildren(
      h('div', { class: 'section-title' }, h('h2', {}, found.length ? 'Messages' : 'No messages found')),
      ...found.map((m) => {
        const room = state.rooms.find((r) => r.id === m.room)
        return h(
          'button',
          { type: 'button', class: 'row', onclick: () => openMessage(m) },
          h('span', { class: 'row-top' }, h('strong', {}, room ? room.name : ''), h('time', {}, when(m.ts))),
          h('span', { class: 'row-preview' }, `${m.name}: ${preview(m)}`)
        )
      })
    )
  }, 200)
}

// Leads to a message. The comments of a post open for one of them.
async function openMessage(m) {
  await layout.main.reveal(m.id, m.parent, () => select(m.room))
}

async function select(id) {
  selected = id
  await refresh()
}

function renderHeader() {
  const room = state.rooms.find((r) => r.id === selected)
  if (!room) {
    layout.header.replaceChildren(h('h1', {}, state.community), membersButton())
    layout.pinned.hidden = true
    return
  }
  layout.header.replaceChildren(
    h('div', { class: 'room-title' }, h('h1', {}, room.name), h('p', {}, room.about || (room.kind === 'channel' ? 'Only admins post here' : 'Everyone can post here'))),
    room.keep ? h('span', { class: 'keep', title: `Messages here are deleted ${duration(room.keep)} after they are posted` }, icon('timer'), duration(room.keep)) : '',
    muteButton(room.name, room.mute || state.mute, () => roomMuteItems(room)),
    iconButton('poll', 'Polls in ' + room.name, () => ((side = side && side.kind === 'polls' ? null : { kind: 'polls' }), refresh())),
    iconButton('info', 'About ' + room.name, () => ((side = side && side.kind === 'about' ? null : { kind: 'about', tab: 'pictures' }), refresh())),
    membersButton(),
    state.canRunRooms ? iconButton('more', 'Manage ' + room.name, (e) => roomMenu(e, room)) : ''
  )
  layout.pinned.hidden = !room.pin
  if (room.pin) {
    layout.pinned.replaceChildren(
      icon('pin'),
      h('button', { type: 'button', class: 'pinned-text', onclick: () => layout.main.reveal(room.pin.id) }, h('strong', {}, 'Pinned'), ' ' + preview({ ...room.pin, files: room.pin.files.length })),
      room.canPin ? iconButton('close', 'Unpin', () => attempt(api.pin({ id: room.pin.id, on: false }))) : ''
    )
  }
}

const membersButton = () =>
  h('button', { type: 'button', class: 'members-button', 'aria-expanded': String(!!side && side.kind === 'members'), onclick: () => ((side = side && side.kind === 'members' ? null : { kind: 'members' }), refresh()) }, icon('people'), `${state.members.length} member${state.members.length === 1 ? '' : 's'}`)

const closeSide = () => ((side = null), refresh())

async function renderSide() {
  // Someone can lose the right to a panel while it is open. This runs as part of a refresh, so it
  // must not wait for another one.
  if (side && side.kind === 'invites' && !state.invites) side = null
  if (side && side.kind === 'settings' && !state.canRunRooms) side = null
  if (side && side.kind === 'reports' && !state.reports) side = null
  layout.side.hidden = !side
  if (!side) return layout.side.replaceChildren()
  if (side.kind === 'members') return renderMembers()
  if (side.kind === 'polls') return renderPolls()
  if (side.kind === 'about') return renderAbout()
  if (side.kind === 'person') return drawPerson(layout.side, side, closeSide)
  if (side.kind === 'devices') return renderDevices()
  if (side.kind === 'invites') return renderInvites()
  if (side.kind === 'settings') return renderSettings()
  if (side.kind === 'reports') return renderReports()
  if (side.kind === 'copies') return renderCopies()
}

const SHARED = { pictures: ['Pictures', 'No pictures here yet.'], files: ['Files', 'No files here yet.'], links: ['Links', 'No links here yet.'] }
const monthOf = (ts) => {
  const [date, now] = [new Date(ts), new Date()]
  if (date.getFullYear() !== now.getFullYear()) return date.toLocaleDateString([], { month: 'long', year: 'numeric' })
  return date.getMonth() === now.getMonth() ? 'This month' : date.toLocaleDateString([], { month: 'long' })
}

// The list for the card about a room or a person, by month. `sourceOf` names the person or the room
// that something came from.
function sharedItems(kind, items, sourceOf) {
  if (items.length === 0) return [h('p', { class: 'empty' }, SHARED[kind][1])]
  const months = new Map()
  for (const item of items) {
    const month = monthOf(item.ts)
    if (!months.has(month)) months.set(month, [])
    months.get(month).push(item)
  }
  return [...months].map(([month, list]) => h('div', {}, h('h4', {}, month), h('ul', { class: kind === 'pictures' ? 'thumbs' : 'shared-list' }, list.map((item) => sharedItem(kind, item, sourceOf(item))))))
}

function sharedItem(kind, item, source) {
  const show = () => {
    if (window.innerWidth <= 860) closeSide() // it lies over the messages there
    attempt(openMessage(item))
  }
  const from = `${source}, ${when(item.ts)}`
  const find = iconButton('chat', 'Show the message', show)
  const view = () => viewFile(item, item.index, item.file, { find: show })
  if (kind === 'links') return h('li', { class: 'shared' }, h('a', { class: 'shared-main', href: item.url, target: '_blank', rel: 'noreferrer', title: item.url }, icon('link'), h('span', {}, h('strong', {}, item.url.replace(/^https?:\/\/(www\.)?/, '')), h('small', {}, from))), find)
  if (kind === 'files' && isSound(item.file)) return sharedSound(item, from, find)
  if (kind === 'files') return h('li', { class: 'shared' }, h('button', { type: 'button', class: 'shared-main', title: `${isVideo(item.file) ? 'Play' : 'Save'} ${item.file.name} (${bytes(item.file.size)})`, onclick: isVideo(item.file) ? view : () => saveFile(item, item.index, item.file) }, icon(isVideo(item.file) ? 'play' : 'file'), h('span', {}, h('strong', {}, item.file.name), h('small', {}, from))), find)
  const label = `${item.file.name}, from ${from}`
  const el = h('button', { type: 'button', class: 'thumb', title: label, 'aria-label': label, onclick: view }, item.here ? '' : h('span', {}, item.file.name))
  if (item.here) {
    loadContent(item, item.index).then(
      (url) => {
        const img = h('img', { alt: '', onerror: () => el.replaceChildren(h('span', {}, item.file.name)) })
        img.src = url
        el.replaceChildren(img)
      },
      () => el.replaceChildren(h('span', {}, item.file.name))
    )
  }
  return h('li', {}, el)
}

function sharedSound(item, from, find) {
  const { file, index } = item
  const { title, artist } = file.sound || {}
  const name = title || file.name
  const button = h('button', { type: 'button', class: 'shared-main', onclick: () => playSound(item, index, { title: name, artist: artist || '' }) }, icon('play'), h('span', {}, h('strong', {}, name), h('small', {}, from)))
  return h('li', { class: 'shared' }, follow(button, () => drawPlay(button, item.id + '/' + index, name)), find)
}

// What a room is for, who is there, and what was shared in it. Nothing is downloaded for the list.
async function renderAbout() {
  const room = state.rooms.find((r) => r.id === selected)
  if (!room) {
    side = null
    layout.side.hidden = true
    return
  }
  const { tab } = side
  const items = await api.shared({ room: room.id, kind: tab })
  if (!side || side.kind !== 'about' || side.tab !== tab || selected !== room.id) return
  const drawn = JSON.stringify([community, room.id, room.kind, room.about, tab, items, state.members.map((m) => [m.name, m.picture])])
  const old = layout.side.querySelector('.about')
  if (old && old.dataset.drawn === drawn) return
  // The keyboard focus and the place in the list stay where they are.
  const focused = old && old.contains(document.activeElement) && document.activeElement.id
  const scrolled = old && old.dataset.tab === tab && old.dataset.room === room.id ? old.scrollTop : 0

  const count = state.members.length
  const panel = h(
    'div',
    { class: 'about' },
    room.about && h('p', {}, room.about),
    h(
      'button',
      { type: 'button', class: 'about-members', id: 'about-members', onclick: () => ((side = { kind: 'members' }), refresh()) },
      h('small', {}, `${count} member${count === 1 ? '' : 's'}`),
      h('span', { class: 'faces' }, state.members.slice(0, 5).map((m) => face(m.name, m.key)), count > 5 && h('span', { class: 'avatar more-faces' }, `+${count - 5}`))
    ),
    h(
      'div',
      { class: 'tabs', role: 'group', 'aria-label': 'What to list' },
      Object.entries(SHARED).map(([kind, [title]]) => h('button', { type: 'button', id: 'shared-' + kind, 'aria-pressed': String(kind === tab), onclick: () => ((side = { kind: 'about', tab: kind }), refresh()) }, title))
    ),
    sharedItems(tab, items, (item) => item.name)
  )
  Object.assign(panel.dataset, { drawn, tab, room: room.id })
  layout.side.replaceChildren(h('header', { class: 'side-header' }, h('h2', {}, `About this ${room.kind}`), iconButton('close', 'Close', closeSide)), panel)
  panel.scrollTop = scrolled
  const again = focused && document.getElementById(focused)
  if (again) again.focus()
}

// Opens the card about somebody, with a way back to the panel that it covers.
function openPerson(key, name) {
  if (community === MAILBOX) return getMailbox().showPerson(key)
  const back = side && (side.kind === 'person' ? side.back : side)
  side = { kind: 'person', key, name, back }
  refresh()
}

const nameButton = (name, key, ...content) => h('button', { type: 'button', class: 'name', title: 'About ' + name, onclick: () => openPerson(key, name) }, content.length ? content : h('strong', {}, name))

// The person's own picture, with a camera on it to choose another one.
function ownPicture(name, key) {
  const label = client.hasPicture ? 'Change your picture' : 'Add your picture'
  const press = (e) => (client.hasPicture ? menu(e, [{ label: 'Choose another picture', run: changePicture }, { label: 'Remove picture', danger: true, run: dropPicture }]) : changePicture())
  return h('button', { type: 'button', class: 'own-picture', id: 'person-picture', title: label, 'aria-label': label, onclick: press }, face(name, key), h('span', { class: 'camera' }, icon('camera')))
}

// Something the person wrote, with a pencil beside it. That turns it into a field in the same
// place. Enter saves, Shift and Enter start a new line in a longer text, and Escape leaves it as
// it was.
function editable(id, shown, { label, value, max, multiline, save }) {
  const box = h('div', { class: 'editable ' + id })
  const show = () => box.replaceChildren(shown, iconButton('pencil', 'Edit ' + label.toLowerCase(), edit, { id: 'person-' + id }))
  const cancel = () => {
    show()
    box.querySelector('.icon-button').focus()
    refresh() // what arrived meanwhile
  }
  function edit() {
    const fit = () => {
      if (!multiline) return
      input.style.height = 'auto'
      input.style.height = input.scrollHeight + 2 + 'px'
      count.textContent = `${input.value.length} of ${max}`
    }
    const input = h(multiline ? 'textarea' : 'input', { name: id, 'aria-label': label, value, maxLength: max, required: !multiline, autocomplete: 'off', oninput: fit })
    const count = h('small', {})
    const form = h(
      'form',
      {
        async onsubmit(e) {
          e.preventDefault()
          if (form.inert) return
          form.inert = true
          try {
            await save(input.value)
          } catch (err) {
            form.inert = false
            input.focus()
            return toast(err.message)
          }
          form.replaceWith(shown) // so that the refresh draws the new text
          await refresh()
          const pencil = document.getElementById('person-' + id)
          if (pencil) pencil.focus()
        },
        onkeydown(e) {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation() // or it closes the card
            cancel()
          } else if (multiline && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            form.requestSubmit()
          }
        }
      },
      input,
      h('div', { class: 'editable-actions' }, count, iconButton('close', 'Cancel', cancel), iconButton('check', 'Save', null, { type: 'submit' }))
    )
    box.replaceChildren(form)
    input.focus()
    if (!multiline) input.select()
    fit()
  }
  show()
  return box
}

// What somebody shared in this community. It is drawn apart from the rest of the card, so that it
// keeps up while the person writes there.
async function drawShared(el, key) {
  const place = community
  const tab = el.dataset.tab
  const items = await api.shared({ from: key, kind: tab })
  if (el.dataset.tab !== tab || community !== place) return
  const roomOf = (item) => (state.rooms.find((r) => r.id === item.room) || { name: '' }).name
  const drawn = JSON.stringify([tab, items, items.map(roomOf)])
  if (el.dataset.drawn === drawn) return
  el.dataset.drawn = drawn
  const focused = el.contains(document.activeElement) && document.activeElement.id
  const choose = (kind) => {
    el.dataset.tab = kind
    attempt(drawShared(el, key))
  }
  el.replaceChildren(
    h(
      'div',
      { class: 'tabs', role: 'group', 'aria-label': 'What to list' },
      Object.entries(SHARED).map(([kind, [title]]) => h('button', { type: 'button', id: 'their-' + kind, 'aria-pressed': String(kind === tab), onclick: () => choose(kind) }, title))
    ),
    ...sharedItems(tab, items, roomOf)
  )
  const again = focused && document.getElementById(focused)
  if (again) again.focus()
}

// Who somebody is: picture, name, role here, what they wrote about themselves, and the communities
// that they share with this person. `isOpen` says that their conversation is on screen.
async function drawPerson(box, { key, name: known, back, isOpen }, close) {
  const about = await app.person({ key, community: community === MAILBOX ? undefined : community })
  if (box === layout?.side && !(side && side.kind === 'person' && side.key === key)) return
  const inCommunity = state.status === 'ready'
  const member = inCommunity && state.members.find((m) => m.key === key)
  const isMe = client.self !== null && client.self.key === key
  const name = member ? member.name : inCommunity ? known : about.name
  const bio = member ? member.bio : inCommunity ? '' : about.bio
  const shared = isMe ? [] : about.shared
  const found = shared.map((c) => client.communities.find((o) => o.id === c.id)).filter(Boolean)
  const actions = member ? memberActions(member) : []
  const drawn = JSON.stringify([community, key, name, bio, member, faces.get(key), about.blocked, about.ignored, about.canBlock, about.apart, found.map((c) => [c.id, c.community, c.icon]), !!back, isMe && [client.bio, client.hasPicture], actions.map((a) => a.label)])
  const old = box.querySelector('.person')
  const place = community + '/' + key
  const isSame = old && old.dataset.place === place
  const theirs = inCommunity && ((isSame && old.querySelector('.theirs')) || h('section', { class: 'theirs' }))
  if (theirs && !theirs.dataset.tab) theirs.dataset.tab = 'pictures'
  // Nothing may replace what the person is writing.
  if (isSame && (old.dataset.drawn === drawn || old.querySelector('form'))) return theirs && drawShared(theirs, key)
  const scrolled = isSame ? old.scrollTop : 0
  const focused = old && old.contains(document.activeElement) && document.activeElement.id

  const panel = h(
    'div',
    { class: 'person' },
    isMe ? ownPicture(name, key) : face(name, key),
    isMe ? editable('name', h('h3', {}, name), { label: 'Your name', value: client.name, max: 48, save: (value) => app.setProfile({ name: value }) }) : h('h3', {}, name),
    inCommunity && (member || !about.apart) && h('span', { class: 'role' }, member ? ROLES[member.role] : 'No longer a member'),
    !isMe && bio && h('p', { class: 'bio' }, rich(bio)),
    isMe &&
      editable('bio', bio ? h('p', { class: 'bio' }, rich(bio)) : h('p', { class: 'bio empty' }, inCommunity && state.bioRemoved ? 'Your text was removed from this community by a mod, an admin or the owner. You can write another one.' : 'Add a few words about yourself'), {
        label: 'About you',
        value: client.bio,
        max: 300,
        multiline: true,
        save: (value) => app.setBio({ bio: value })
      }),
    !isMe && about.blocked && h('p', { class: 'bio empty' }, 'You blocked this person.' + (member ? ' Here you still see each other, because one of you is a mod, an admin or the owner.' : '')),
    !isMe && about.ignored && h('p', { class: 'bio empty' }, 'You ignore this person. You can’t send each other private messages.'),
    !isMe && h(
      'div',
      { class: 'person-actions' },
      !isOpen && !about.ignored && (!inCommunity || member) && iconButton('letter', 'Message', () => attempt(openChat(key)), { id: 'person-message' }),
      !about.blocked && iconButton('ignore', about.ignored ? 'Stop ignoring' : 'Ignore', () => attempt(ignorePerson(app, { key, name }, !about.ignored).then(refresh)), { id: 'person-ignore', class: 'icon-button' + (about.ignored ? ' on' : '') }),
      (about.blocked || about.canBlock) && iconButton('block', about.blocked ? 'Unblock' : 'Block', () => attempt(blockPerson(app, { key, name }, !about.blocked).then(refresh)), { id: 'person-block', class: 'icon-button' + (about.blocked ? ' on' : '') }),
      actions.length > 0 && iconButton('more', 'Manage ' + name, (e) => menu(e, actions), { id: 'person-manage' })
    ),
    found.length > 0 &&
      h(
        'section',
        {},
        h('h4', {}, 'Communities you are both in'),
        found.map((c) => h('button', { type: 'button', class: 'row chat-row', onclick: () => show(c.id) }, emblem(c, c.community), h('strong', {}, c.community)))
      )
  )
  if (theirs) panel.append(theirs)
  Object.assign(panel.dataset, { drawn, place })
  box.replaceChildren(
    h(
      'header',
      { class: 'side-header' },
      back && iconButton('back', 'Back', () => ((side = back), refresh())),
      h('h2', {}, isMe ? 'About you' : 'About this person'),
      iconButton('close', 'Close', close)
    ),
    panel
  )
  panel.scrollTop = scrolled
  const again = focused && document.getElementById(focused)
  if (again) again.focus()
  if (theirs) await drawShared(theirs, key)
}

async function renderPolls() {
  const polls = selected ? await api.polls({ room: selected }) : []
  if (!side || side.kind !== 'polls') return
  const group = (title, list) =>
    list.length > 0 &&
    h(
      'section',
      {},
      h('div', { class: 'section-title' }, h('h2', {}, title)),
      list.map((m) =>
        h(
          'button',
          { type: 'button', class: 'row', onclick: () => attempt(openMessage(m)) },
          h('span', { class: 'row-top' }, h('strong', {}, m.poll.question), h('time', {}, when(m.ts))),
          h('span', { class: 'row-preview' }, `${m.name} · ${m.poll.voters} vote${m.poll.voters === 1 ? '' : 's'}${m.poll.voted ? ' · You voted' : ''}`)
        )
      )
    )
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Polls'), iconButton('close', 'Close polls', closeSide)),
    h(
      'div',
      { class: 'poll-list' },
      polls.length === 0 && h('p', { class: 'empty' }, 'No polls here yet.'),
      group('Open', polls.filter((m) => !m.poll.closed)),
      group('Ended', polls.filter((m) => m.poll.closed))
    )
  )
}

function renderMembers() {
  const groups = [['owner', 'Owner'], ['admin', 'Admins'], ['mod', 'Mods'], ['user', 'Members']]
  const row = (m) => {
    const items = memberActions(m)
    return h(
      'li',
      {},
      nameButton(m.name, m.key, face(m.name, m.key), h('strong', {}, m.name + (m.key === state.me.key ? ' (you)' : ''))),
      m.key !== state.me.key && iconButton('chat', 'Message ' + m.name, () => attempt(openChat(m.key))),
      items.length > 0 && iconButton('more', 'Manage ' + m.name, (e) => menu(e, items))
    )
  }
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Members'), iconButton('close', 'Close members', closeSide)),
    state.invites ? h('button', { type: 'button', class: 'button wide', onclick: openInvites }, 'Invite people') : '',
    h(
      'div',
      { class: 'member-list' },
      groups.map(([role, title]) => {
        const members = state.members.filter((m) => m.role === role).sort((a, b) => a.name.localeCompare(b.name))
        return members.length > 0 && h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, title)), h('ul', { class: 'members', 'aria-label': title }, members.map(row)))
      })
    ),
    state.bans ? banList() : ''
  )
}

// Only admins and the owner get the list.
const banList = () =>
  h(
    'section',
    { class: 'bans', 'aria-label': 'Ban list' },
    h('div', { class: 'section-title' }, h('h2', {}, 'Ban list')),
    state.bans.length === 0 && h('p', { class: 'empty' }, 'Nobody is banned.'),
    h(
      'ul',
      { class: 'members' },
      state.bans.map((m) =>
        h(
          'li',
          {},
          face(m.name, m.key),
          h('span', { class: 'member-text' }, h('strong', {}, m.name), h('small', {}, `By ${m.by} (${ROLES[m.role]}), ${when(m.ts)}`)),
          h(
            'div',
            { class: 'ban-actions' },
            h('button', { type: 'button', class: 'button quiet small', 'aria-label': 'Unban ' + m.name, onclick: () => unban(m) }, 'Unban'),
            h('button', { type: 'button', class: 'button danger small', onclick: () => deleteAll(m) }, removeAllLabel(m.name))
          )
        )
      )
    )
  )

// ---- Reports ----

const openReports = () => ((side = { kind: 'reports' }), refresh())

// For mods, admins and the owner. Pictures stay closed here, so that nobody sees one unprepared.
function renderReports() {
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Reports'), iconButton('close', 'Close reports', closeSide)),
    state.reports.length === 0 ? h('p', { class: 'note' }, 'No open reports. When someone reports a message that you can remove, it appears here.') : '',
    h('ul', { class: 'reports' }, state.reports.map(reportRow))
  )
}

function reportRow({ post, by, hidden }) {
  const room = state.rooms.find((r) => r.id === post.room)
  const text = preview({ ...post, files: post.files.length })
  const files = post.files.length && oneLine(post.text) ? (post.files.length === 1 ? ' · 1 file' : ` · ${post.files.length} files`) : ''
  return h(
    'li',
    { 'aria-label': 'Report about ' + post.name },
    h('div', { class: 'byline' }, h('strong', {}, post.name), h('small', {}, `${post.parent ? 'Comment in' : 'In'} ${room ? room.name : ''}`), h('time', { title: new Date(post.ts).toLocaleString() }, when(post.ts))),
    h('p', {}, text + files),
    h('small', {}, `Reported by ${by.map((p) => p.name).join(', ')}`),
    h(
      'div',
      { class: 'report-actions' },
      !hidden && h('button', { type: 'button', class: 'button quiet small', onclick: () => attempt(showReported(post)) }, 'Show'),
      h('button', { type: 'button', class: 'button quiet small', onclick: () => dismissReports(post, by) }, 'Dismiss'),
      h('button', { type: 'button', class: 'button danger small', onclick: () => deleteMessage(post) }, post.parent ? 'Remove This Comment' : 'Remove This Post')
    )
  )
}

// In a narrow window the reports lie over the messages.
function showReported(post) {
  if (window.innerWidth <= 860) side = null
  return openMessage(post)
}

const dismissReports = (post, by) =>
  dialog({
    title: by.length === 1 ? 'Dismiss this report?' : `Dismiss these ${by.length} reports?`,
    body: [h('p', {}, `The message stays. The report disappears for everyone who can review it, and ${by.length === 1 ? by[0].name + ' still does' : 'the people who reported it still do'} not see the message.`)],
    action: 'Dismiss',
    submit: () => api.dismissReports({ id: post.id, reporters: by.map((p) => p.key) })
  })

async function report(m) {
  const reviewers = await attempt(api.countReviewers({ id: m.id }))
  if (reviewers === undefined) return
  const what = m.parent ? 'comment' : 'post'
  const done = await dialog({
    title: `Report this ${what}?`,
    body: [
      h('p', {}, reviewers === 0 ? `Nobody else here can remove a ${what} by ${m.name}, so nobody is alerted. Reporting it only hides it from you.` : `It alerts the people who can remove it. They see that you reported it. The app does not tell ${m.name}.`),
      h('p', {}, `The ${what} disappears for you${m.comments > 0 ? ', with its comments' : ''}, on all your devices. You cannot bring it back.`)
    ],
    action: 'Report',
    danger: true,
    submit: () => api.report({ id: m.id })
  })
  if (done) toast(reviewers === 0 ? `The ${what} is hidden from you` : 'Reported. You no longer see it')
}

// A long name is cut short to fit the menu. The confirmation shows all of it.
const removeAllLabel = (name) => {
  const letters = [...name]
  return `Remove All ${letters.length > 20 ? letters.slice(0, 19).join('').trimEnd() + '…' : name}’s Posts`
}

// For someone who is banned or has left. Mods find it on that person's messages.
async function deleteAll({ key, name }) {
  const count = await attempt(api.countPosts({ key }))
  if (count === undefined) return
  if (count === 0) return toast(`${name} has no posts here`)
  const done = await dialog({
    title: count === 1 ? `Remove the only post by ${name}?` : `Remove all ${count} posts by ${name}?`,
    body: [h('p', {}, 'That covers every room and channel, with the comments on their posts. Admins and the owner see who removed each message, but not what it said. This cannot be undone.')],
    action: 'Remove',
    danger: true,
    submit: () => api.deleteAll({ key })
  })
  if (done) toast(`The posts by ${name} are removed`)
}

const unban = (m) =>
  dialog({
    title: `Unban ${m.name}?`,
    body: [h('p', {}, 'They can join again with an invite, as an ordinary member. Posts that were deleted do not come back.')],
    action: 'Unban',
    submit: () => api.unban({ key: m.key })
  })

function renderDevices() {
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Your devices'), iconButton('close', 'Close devices', closeSide)),
    h('button', { type: 'button', class: 'button wide', onclick: linkDevice }, 'Link a device'),
    h(
      'ul',
      { class: 'members' },
      client.devices.map((d) =>
        h(
          'li',
          {},
          icon('device'),
          h('span', { class: 'member-text' }, h('strong', {}, d.name), h('small', {}, (d.current ? 'This device · added ' : 'Added ') + new Date(d.added).toLocaleDateString([], { dateStyle: 'medium' }))),
          client.devices.length > 1 && h('button', { type: 'button', class: 'button quiet small', 'aria-label': 'Sign out ' + d.name, onclick: () => signOut(d) }, 'Sign out')
        )
      )
    ),
    client.exposed > 0
      ? h(
          'div',
          { class: 'exposed' },
          h('strong', {}, client.exposed === 1 ? 'Was the device you signed out lost or stolen?' : `Were any of the ${client.exposed} devices you signed out lost or stolen?`),
          h('p', {}, 'Whoever has it can still join new communities as you. Your recovery phrase stops that.'),
          h('button', { type: 'button', class: 'button quiet small', onclick: blockDevices }, 'Block with recovery phrase')
        )
      : '',
    client.home ? h('p', { class: 'note' }, `Your recovery phrase looks in ${client.home} first, even if you leave it. If nobody there is online, add an invite code from another of your communities.`) : ''
  )
}

const blockDevices = async () => {
  const done = await dialog({
    title: 'Block signed-out devices',
    body: [
      h('p', {}, 'They can no longer join communities or write to new people as you. This covers every device you signed out so far. Your other devices are not affected.'),
      field('Recovery phrase', { name: 'phrase', required: true, multiline: true, rows: 3, autocomplete: 'off', spellcheck: false }),
      h('p', {}, 'The words are used once and not kept on this device.')
    ],
    action: 'Block',
    submit: (data) => app.block({ phrase: data.get('phrase') }).then(() => true)
  })
  if (done) toast('Your signed-out devices are blocked')
}

const signOut = (d) =>
  dialog({
    title: d.current ? 'Sign out this device?' : `Sign out ${d.name}?`,
    body: [h('p', {}, d.current ? 'This erases all your communities from this device. Your other devices stay signed in.' : 'It stops receiving messages in all your communities. It keeps any messages and files already on it.'), !d.current && h('p', {}, 'If it was lost or stolen, have your recovery phrase ready to block it afterwards.')].filter(Boolean),
    action: 'Sign out',
    danger: true,
    submit: () => app.signOut({ install: d.install })
  })

async function linkDevice() {
  const code = await attempt(api.createLinkCode())
  if (!code) return
  const before = client.devices.length
  const closed = dialog({
    title: 'Link a device',
    body: [
      h('p', {}, `Install ${APP} on the other device, choose Link this device, and paste this code. Keep this window open until it is linked. It gets all your communities.`),
      codeBox(code),
      copyButton(code),
      h('p', {}, 'The code works once. Do not share it: whoever uses it can act as you.')
    ]
  })
  const el = document.querySelector('dialog:last-of-type')
  const timer = setInterval(() => {
    if (client.devices.length <= before) return
    el.close()
    toast('Your new device is linked. Keep the app open until it has all your communities')
  }, 300)
  await closed
  clearInterval(timer)
  await attempt(api.cancelLinkCode())
}

// Shows the phrase, checks that the person has it, and only then erases it from this device.
async function savePhrase() {
  const result = await attempt(app.recoveryPhrase())
  if (!result) return
  const words = result.phrase.split(' ')
  const written = await dialog({
    title: 'Your recovery phrase',
    body: [
      h('p', {}, 'Write these 12 words down in order and keep them somewhere safe. They are the only way back in if you lose all your devices. Whoever has them can act as you.'),
      h('ol', { class: 'phrase' }, words.map((w) => h('li', {}, w)))
    ],
    action: 'I wrote them down',
    submit: () => true
  })
  if (!written) return
  const first = Math.floor(Math.random() * 6)
  const asked = [first, first + 1 + Math.floor(Math.random() * 6)]
  const saved = await dialog({
    title: 'Check your phrase',
    body: [
      ...asked.map((i) => field(`Word ${i + 1}`, { name: 'word' + i, required: true, autocomplete: 'off', spellcheck: false })),
      h('p', {}, 'After this, the phrase is erased from this device and cannot be shown again.')
    ],
    action: 'Finish',
    submit(data) {
      if (asked.some((i) => data.get('word' + i).trim().toLowerCase() !== words[i])) {
        throw new Error('Those words do not match. Check what you wrote down')
      }
      return app.confirmPhrase().then(() => true)
    }
  })
  if (saved) toast('Your recovery phrase is saved')
}

function memberActions(m) {
  if (m.key === state.me.key) return []
  const items = []
  const setRole = (role) => attempt(api.setRole({ key: m.key, role }))
  if (state.canRunRooms && m.role !== 'owner') {
    if (m.role !== 'admin') items.push({ label: 'Make admin', run: () => setRole('admin') })
    if (m.role !== 'mod') items.push({ label: 'Make mod', run: () => setRole('mod') })
    if (m.role !== 'user') items.push({ label: `Remove as ${m.role}`, run: () => setRole('user') })
  }
  if (state.isOwner) items.push({ label: 'Transfer ownership', run: () => transfer(m) })
  if (m.canRemovePicture) items.push({ label: `Remove their ${shownOf(m)}`, danger: true, run: () => removePictureOf(m) })
  if (m.canRemove) items.push({ label: 'Remove and ban', danger: true, run: () => removeMember(m) })
  return items
}

const shownOf = (m) => (!m.bio ? 'picture' : m.picture ? 'picture and text' : 'text')

const removePictureOf = (m) =>
  dialog({
    title: `Remove the ${shownOf(m)} of ${m.name}?`,
    body: [h('p', {}, `This is for everyone in ${state.community}. Their other communities still show what they had, and they can set something new here.`)],
    action: 'Remove',
    danger: true,
    submit: () => api.removePicture({ key: m.key })
  })

const transfer = (m) =>
  dialog({
    title: `Make ${m.name} the owner?`,
    body: [h('p', {}, `You become an admin, and only ${m.name} can give ownership back. Your invite codes keep working and move to ${m.name}. Do this while ${m.name} is online: the change is complete once their app has received it.`)],
    action: 'Transfer ownership',
    danger: true,
    submit: () => api.transferOwnership({ key: m.key })
  })

const removeMember = (m) =>
  dialog({
    title: `Remove and ban ${m.name}?`,
    body: [
      h('p', {}, 'They stop receiving messages, and cannot rejoin with any invite code until an admin or the owner takes them off the ban list. They keep any messages and files already on their device.'),
      state.inviteSettings[m.role === 'admin' ? 'admin' : 'user'] && h('p', {}, 'Any invite codes they made stop working.'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'posts' }), 'Also delete everything they posted'),
      h('p', {}, 'That covers every room and channel, with the comments on their posts. Admins and the owner see who removed each message, but not what it said. This cannot be undone.')
    ],
    action: 'Remove and ban',
    danger: true,
    submit: (data) => api.removeMember({ key: m.key, posts: data.has('posts') })
  })

const openInvites = () => ((side = { kind: 'invites' }), refresh())

// Each person sees only the codes that they manage. Admins, and mods and
// members, get here only while the setting for them is on.
function renderInvites() {
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Invite codes'), iconButton('close', 'Close invite codes', closeSide)),
    h('button', { type: 'button', class: 'button wide', onclick: newInvite }, 'New invite code'),
    h('p', { class: 'note' }, 'Anyone with a code can join and read past messages, except people on the ban list. A code works until you delete it' + (state.isOwner ? '.' : state.canRunRooms ? ', or until the owner turns off Admin Invite Codes.' : ', or until an admin turns off User Invite Codes.')),
    state.invites.length === 0 ? h('p', { class: 'note' }, 'You have no invite codes yet.') : '',
    h(
      'ul',
      { class: 'members' },
      state.invites.map((invite) =>
        h(
          'li',
          {},
          h('span', { class: 'member-text' }, h('strong', { title: invite.label }, invite.label), h('small', {}, `Created ${when(invite.ts)}`)),
          iconButton('copy', 'Copy ' + invite.label, () => copyInvite(invite)),
          iconButton('edit', 'Edit label of ' + invite.label, () => editInvite(invite)),
          iconButton('trash', 'Delete ' + invite.label, () => deleteInvite(invite))
        )
      )
    )
  )
}

const copyInvite = async ({ code, label }) => {
  const copied = await attempt(window.bridge.copy(code).then(unwrap).then(() => true))
  if (copied) toast(`Copied the code for ${label}`)
}

const labelField = (value = '') =>
  field('Label', { name: 'label', value, required: true, maxLength: 48, autocomplete: 'off', placeholder: 'Website, spring event…' })

const newInvite = () =>
  dialog({
    title: 'New invite code',
    body: [labelField(), h('p', {}, 'Only you see the label. It tells your codes apart.')],
    action: 'Create code',
    submit: (data) => api.createInvite({ label: data.get('label') })
  })

const editInvite = (invite) =>
  dialog({
    title: 'Edit label',
    body: [labelField(invite.label), h('p', {}, 'The code itself stays the same.')],
    action: 'Save',
    submit: (data) => api.editInvite({ id: invite.id, label: data.get('label') })
  })

const deleteInvite = (invite) =>
  dialog({
    title: `Delete ${invite.label}?`,
    body: [h('p', {}, 'Nobody can join with this code any more, and it cannot be brought back. People who already joined stay.')],
    action: 'Delete code',
    danger: true,
    submit: () => api.deleteInvite({ id: invite.id })
  })

// ---- Community settings ----

const openSettings = () => ((side = { kind: 'settings' }), refresh())

const INVITE_SETTINGS = {
  admin: {
    title: 'Admin Invite Codes',
    note: 'Admins can make their own invite codes. Turning this off deletes all their codes. The owner can always invite. Only you see this setting.',
    lost: 'Every invite code that belongs to an admin stops working.',
    kept: 'Your own codes keep working, and so do those of mods and members.'
  },
  user: {
    title: 'User Invite Codes',
    note: 'Mods and members can make their own invite codes. Turning this off deletes all their codes.',
    lost: 'Every invite code that belongs to a mod or member stops working.',
    kept: 'Codes of admins and the owner keep working.'
  }
}

// ---- Keeping copies of files for the others ----

const GB = 1024 * 1024 * 1024
const LIMITS = [1, 2, 3, 5, 10, 20, 50, 100, 200, 500].map((n) => n * GB).concat(null) // the last is no limit
const limitName = (max) => (max === null ? 'Unlimited' : bytes(max))
const openCopies = () => ((side = { kind: 'copies' }), refresh())

function setCopies(on) {
  const { max } = state.copies
  if (!on) {
    return dialog({
      title: 'Stop keeping copies?',
      body: [h('p', {}, 'This erases the copies that this computer keeps for others. Files that you opened or sent stay, up to the space you allow.'), h('p', {}, 'Members can no longer get those files from you, so some may be out of reach while their sender is offline.')],
      action: 'Stop and erase',
      submit: () => api.setCopies({ on })
    })
  }
  return dialog({
    title: `Keep copies of files in ${state.community}?`,
    body: [
      h('p', {}, 'You would be storing files that you have not seen. Anything members post here is saved on this computer, whatever it is, until it is removed for everyone or makes room for newer files.'),
      h('p', {}, `This computer downloads files in the background, newest first, ${max === null ? 'until it has all of them' : `until ${bytes(max)} are used`}. In an old, busy community that can be a large download.`),
      h('p', {}, 'Passing files on to others uses your internet connection too. How much depends on what they open.')
    ],
    action: 'Keep copies',
    submit: () => api.setCopies({ on })
  })
}

// One bar, as long as the space that is allowed. It shows what a limit would mean before it is set:
// `show` gives how much of other people's files would have to go.
function storageBar({ used, mine, room }) {
  const part = (name, label) => ({ name, bar: h('span', { class: name }), amount: h('b', {}), label })
  const parts = [part('mine', 'My files'), part('others', 'Files from others'), part('free', 'Free')]
  const bar = h('div', { class: 'storage-bar', role: 'img' }, parts[0].bar, parts[1].bar)
  const el = h('div', { class: 'storage' }, bar, h('ul', { class: 'storage-legend' }, ...parts.map((p) => h('li', { class: p.name }, p.label, p.amount))))
  const show = (max) => {
    const length = max === null ? used + room : max
    const others = Math.min(used - mine, Math.max(0, length - mine))
    const free = Math.max(0, length - mine - others)
    ;[mine, others, free].forEach((n, i) => {
      parts[i].amount.textContent = bytes(n)
      parts[i].bar.hidden = !n
      parts[i].bar.style.width = `max(3px, ${length ? Math.min(100, (n / length) * 100) : 0}%)`
      parts[i].bar.title = `${parts[i].label}: ${bytes(n)}`
    })
    bar.setAttribute('aria-label', parts.map((p) => `${p.label}: ${p.amount.textContent}`).join(', '))
    return used - mine - others
  }
  return { el, show }
}

// For every member. Drawn again only when something changed, but not while the slider is moving.
function renderCopies() {
  const { copies } = state
  const drawn = JSON.stringify([community, state.community, copies])
  const old = layout.side.querySelector('.copies')
  if (old && (old.dataset.drawn === drawn || old.dataset.sliding)) return
  const focused = old && old.contains(document.activeElement) && document.activeElement.id
  const { on, max, full, diskFull } = copies
  const at = max === null ? LIMITS.length - 1 : LIMITS.findIndex((n) => n !== null && n >= max)
  const value = h('strong', { id: 'copies-value' })
  const storage = storageBar(copies)
  const note = h('p', { class: 'copies-status', role: 'status' })
  const preview = (limit) => {
    const erased = storage.show(limit)
    value.textContent = limitName(limit)
    slider.setAttribute('aria-valuetext', value.textContent)
    note.textContent = erased ? `This would erase about ${bytes(erased)} of older files from others.` : status || ''
    note.hidden = !note.textContent
    return erased
  }
  const set = (limit) => api.setCopies({ on, max: limit }).then(refresh)
  const slider = h('input', {
    type: 'range',
    id: 'copies-max',
    min: 0,
    max: LIMITS.length - 1,
    step: 1,
    'aria-label': 'Space for files',
    oninput() {
      panel.dataset.sliding = 'yes'
      preview(LIMITS[slider.value])
    },
    // Moving it only shows what would happen. It counts when the person lets go, and agrees if
    // files have to go.
    async onchange() {
      const limit = LIMITS[slider.value]
      const erased = preview(limit)
      if (!erased) await attempt(set(limit))
      else {
        await dialog({
          title: `Lower the space to ${limitName(limit)}?`,
          body: [h('p', {}, `This erases about ${bytes(erased)} of older files from others on this computer. Your own files stay.`), h('p', {}, 'An erased file downloads again when you open it, if someone who has it is online.')],
          action: 'Lower and erase',
          submit: () => set(limit)
        })
      }
      delete panel.dataset.sliding
      delete panel.dataset.drawn
      if (side && side.kind === 'copies') renderCopies()
    }
  })
  slider.value = at
  const status = diskFull
    ? 'This computer is almost out of disk space, so no more copies are made.'
    : full
      ? 'The space is full, so older files are left out. Move the slider to keep more.'
      : null
  const panel = h(
    'div',
    { class: 'copies' },
    h('p', {}, `A file normally stays with whoever sent it and whoever opened it. If you turn this on, this computer keeps copies too, so that members get files while the sender is offline, as long as ${APP} is open here. You would be storing files that you have not seen.`),
    h(
      'ul',
      { class: 'settings' },
      h(
        'li',
        {},
        h(
          'label',
          {},
          h('strong', {}, 'Keep copies of files'),
          h('input', {
            type: 'checkbox',
            role: 'switch',
            class: 'switch',
            id: 'copies-on',
            checked: on,
            onclick(event) {
              // It moves once the change is made.
              event.preventDefault()
              setCopies(!on)
            }
          })
        ),
        h('small', {}, 'Only on this computer, and only for this community.')
      ),
      h(
        'li',
        {},
        h('label', { htmlFor: 'copies-max' }, h('span', {}, 'Space for files'), value),
        storage.el,
        slider,
        note,
        h('small', {}, 'This counts all files of this community on this computer. When it is full, the oldest from others make room for new ones. Your own always stay.')
      )
    )
  )
  preview(max)
  panel.dataset.drawn = drawn
  layout.side.replaceChildren(h('header', { class: 'side-header' }, h('h2', {}, 'Support this community'), iconButton('close', 'Close', closeSide)), panel)
  const again = focused && document.getElementById(focused)
  if (again) again.focus()
  if (copies.alert) attempt(api.seenCopiesFull())
}

// For admins and the owner. Drawn again only when something changed, so that the keyboard focus
// stays where it is.
function renderSettings() {
  const drawn = JSON.stringify([community, state.community, state.icon, state.hasIcon, state.banner, state.hasBanner, state.isOwner, state.inviteSettings])
  const old = layout.side.querySelector('.settings')
  if (old && old.dataset.drawn === drawn) return
  const focused = old && old.contains(document.activeElement) && document.activeElement.id
  const setting = (id, title, note, on, change) => {
    const toggle = h('input', {
      type: 'checkbox',
      role: 'switch',
      class: 'switch',
      id,
      checked: on,
      'aria-describedby': id + '-note',
      onclick(event) {
        // It moves once the change is made.
        event.preventDefault()
        change(!on)
      }
    })
    return h('li', {}, h('label', {}, h('strong', {}, title), toggle), h('small', { id: id + '-note' }, note))
  }
  const inviteSetting = (group) => {
    const { title, note } = INVITE_SETTINGS[group]
    return setting(group + '-invites', title, note, state.inviteSettings[group], (on) => setInvites(group, on))
  }
  const list = h(
    'ul',
    { class: 'settings' },
    h(
      'li',
      {},
      emblem(state, state.community),
      h('span', { class: 'member-text' }, h('strong', {}, 'Community icon'), h('small', {}, 'Every member sees it')),
      h(
        'div',
        { class: 'icon-actions' },
        h('button', { type: 'button', class: 'button quiet small', id: 'change-icon', onclick: changeIcon }, state.hasIcon ? 'Change icon' : 'Upload icon'),
        state.hasIcon && h('button', { type: 'button', class: 'button danger small', id: 'remove-icon', onclick: removeIcon }, 'Remove icon')
      )
    ),
    h(
      'li',
      {},
      h('span', { class: 'member-text' }, h('strong', {}, 'Banner'), h('small', {}, 'A wide picture above the rooms')),
      h(
        'div',
        { class: 'icon-actions' },
        h('button', { type: 'button', class: 'button quiet small', id: 'change-banner', onclick: changeBanner }, state.hasBanner ? 'Change banner' : 'Upload banner'),
        state.hasBanner && h('button', { type: 'button', class: 'button danger small', id: 'remove-banner', onclick: removeBanner }, 'Remove banner')
      )
    ),
    h(
      'li',
      {},
      h('span', { class: 'member-text' }, h('strong', {}, 'Community name'), h('small', {}, state.community)),
      h('button', { type: 'button', class: 'button quiet small', id: 'rename-community', onclick: renameCommunity }, 'Rename')
    ),
    state.isOwner && inviteSetting('admin'),
    inviteSetting('user')
  )
  list.dataset.drawn = drawn
  layout.side.replaceChildren(
    h('header', { class: 'side-header' }, h('h2', {}, 'Community settings'), iconButton('close', 'Close community settings', closeSide)),
    list
  )
  const again = focused && document.getElementById(focused)
  if (again) again.focus()
}

const changeIcon = () =>
  attempt(
    choosePicture({
      title: 'Community icon',
      note: `Every member of ${state.community} sees it in their list of communities.`,
      save: (picture) => api.setIcon({ picture })
    })
  )

const removeIcon = () =>
  dialog({
    title: 'Remove the community icon?',
    body: [h('p', {}, 'Everyone sees the initials of the community again.')],
    action: 'Remove',
    danger: true,
    submit: () => api.setIcon({ picture: null })
  })

const changeBanner = () =>
  attempt(
    choosePicture({
      title: 'Community banner',
      note: `Every member of ${state.community} sees it above the list of rooms.`,
      size: BANNER,
      save: (picture) => api.setBanner({ picture })
    })
  )

const removeBanner = () =>
  dialog({
    title: 'Remove the banner?',
    body: [h('p', {}, 'It disappears for everyone.')],
    action: 'Remove',
    danger: true,
    submit: () => api.setBanner({ picture: null })
  })

const renameCommunity = () =>
  dialog({
    title: 'Rename community',
    body: [field('Community name', { name: 'name', value: state.community, required: true, maxLength: 64 })],
    action: 'Save',
    submit: (data) => api.setCommunity({ name: data.get('name') })
  })

async function setInvites(group, on) {
  if (on) return attempt(api.setInvites({ group, on }))
  const count = await attempt(api.countInvites({ group }))
  if (count === undefined) return
  const { title, lost, kept } = INVITE_SETTINGS[group]
  const now = count === 0 ? 'There are none right now.' : count === 1 ? 'There is 1 such code now.' : `There are ${count} such codes now.`
  await dialog({
    title: `Turn off ${title}?`,
    body: [
      h('p', {}, `${lost} ${now}`),
      h('p', {}, `Turning this on again does not bring them back. People who already joined stay. ${kept}`)
    ],
    action: 'Turn off',
    danger: true,
    submit: () => api.setInvites({ group, on })
  })
}

const codeBox = (code) => h('textarea', { class: 'code', 'aria-label': 'Code', readOnly: true, rows: 4, value: code, onfocus: (e) => e.target.select() })

function copyButton(code) {
  const el = h('button', { type: 'button', class: 'button', onclick: async () => (unwrap(await window.bridge.copy(code)), (el.textContent = 'Copied')) }, 'Copy code')
  return el
}

const accountMenu = (event) =>
  menu(event, [
    { label: 'Your profile', run: () => openPerson(state.me.key, state.me.name) },
    { label: 'Change your name', run: editProfile },
    { label: client.hasPicture ? 'Change your picture' : 'Add your picture', run: changePicture },
    client.hasPicture && { label: 'Remove your picture', run: dropPicture },
    { label: 'Who can message you privately', run: () => attempt(chooseWriters(app, client).then(refresh)) },
    { label: 'Your devices', run: () => ((side = { kind: 'devices' }), refresh()) },
    { label: 'Blocked and ignored people', run: () => showBlocked(app, client, attempt) },
    { label: client.previews ? 'Turn off link previews' : 'Turn on link previews', run: () => switchPreviews(!client.previews) },
    theme !== 'system' && { label: 'Use the computer’s light or dark mode', run: () => setTheme('system') },
    client.unsavedPhrase && { label: 'Save your recovery phrase', run: savePhrase }
  ])

const communityMuteItems = () => muteItems(state.mute, (to) => setMute({ community }, to), ' community')
// Muting one room more makes no difference while its community is muted.
const roomMuteItems = (room) => [
  ...(state.mute ? communityMuteItems() : []),
  ...(state.mute && !room.mute ? [] : muteItems(room.mute, (to) => setMute({ community, room: room.id }, to), ' ' + room.kind))
]

function communityMenu(event) {
  menu(event, [
    state.invites && { label: 'Invite people', run: openInvites },
    state.reports && { label: 'Reports', run: openReports },
    state.canRunRooms && { label: 'Community settings', run: openSettings },
    state.canRunRooms && { label: 'New section', run: newSection },
    { label: 'Support this community', run: openCopies },
    ...communityMuteItems(),
    { label: state.isOwner ? 'Leave or delete community' : 'Leave community', danger: true, run: state.isOwner ? leaveAsOwner : leave }
  ])
}

const eraseMine = () => [
  h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'purge' }), 'Also erase everything I posted here'),
  h('p', {}, 'That covers your messages, files, polls, votes and reactions, and the comments on your channel posts. Polls by others that have ended keep their results, without your name. Copies that people saved stay with them. This cannot be undone.')
]

const leave = () =>
  dialog({
    title: `Leave ${state.community}?`,
    body: [
      h('p', {}, 'You leave on all your devices, and the community is erased from this one. Your other communities are not affected. To come back you need a new invite, and you start as an ordinary member.'),
      ...eraseMine()
    ],
    action: 'Leave',
    danger: true,
    submit: (data) => app.leave({ id: community, purge: data.has('purge') })
  })

// A community always has an owner, so the owner either finds another one or deletes it.
async function leaveAsOwner() {
  if (state.members.length < 2) return deleteCommunity()
  const choice = (value, title, text) =>
    h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'how', value, required: true }), h('span', {}, h('strong', {}, title), h('small', {}, text)))
  const how = await dialog({
    title: `Leave ${state.community}?`,
    body: [
      choice('hand', 'Hand it over and leave', 'Somebody else becomes the owner, and the community goes on.'),
      choice('delete', 'Delete it for everyone', 'The community is gone, with everything in it.')
    ],
    action: 'Continue',
    submit: (data) => data.get('how')
  })
  if (how === 'hand') await handOver()
  if (how === 'delete') await deleteCommunity()
}

function handOver() {
  const id = community
  const others = state.members.filter((m) => m.key !== state.me.key)
  return dialog({
    title: `Hand over ${state.community}`,
    body: [
      h('label', { class: 'field' }, h('span', {}, 'New owner'), h('select', { name: 'heir', required: true }, h('option', { value: '' }, 'Choose somebody'), others.map((m) => h('option', { value: m.key }, `${m.name} (${ROLES[m.role]})`)))),
      h('p', {}, 'They become the owner at once, and only they can give that back. Your invite codes move to them. Then you leave on all your devices, and the community is erased from this one. Do this while they are online.'),
      ...eraseMine()
    ],
    action: 'Hand over and leave',
    danger: true,
    submit: (data) => app.leave({ id, heir: data.get('heir'), purge: data.has('purge') })
  })
}

function deleteCommunity() {
  const id = community
  const name = state.community
  const others = state.members.length - 1
  const who = others === 0 ? 'You are the only member, so there is nobody to hand it to. ' : others === 1 ? 'The other member loses it too. ' : `The ${others} other members lose it too. `
  return dialog({
    title: `Delete ${name}?`,
    body: [
      h('p', {}, `${who}Every room and channel goes, with all messages and files. This cannot be undone.`),
      others > 0 && h('p', {}, 'Private messages between members stay. Somebody who is offline loses the community once their app connects to anyone who knows. Copies that people saved stay with them.'),
      state.isHome && h('p', {}, PHRASE_WARNING),
      field(`Type ${name} to confirm`, { name: 'name', required: true, autocomplete: 'off', spellcheck: false })
    ].filter(Boolean),
    action: 'Delete for everyone',
    danger: true,
    submit: (data) => {
      if (data.get('name').trim() !== name) throw new Error('That is not the name of the community')
      return app.deleteCommunity({ id })
    }
  })
}

const switchPreviews = (on) =>
  dialog({
    title: on ? 'Turn on link previews?' : 'Turn off link previews?',
    body: [
      h('p', {}, 'To make a preview of a link that you write, this computer opens the page. The website can see its internet address, as if you had visited it. The people who read your message don’t contact the website unless they click the link.'),
      h('p', {}, on ? 'This is for this device only.' : 'Without previews, your links are sent as plain links. You still see the previews that others send. This is for this device only.')
    ],
    action: on ? 'Turn on' : 'Turn off',
    submit: () => app.setPreviews({ on })
  }).then(refresh)

const changePicture = () =>
  attempt(
    choosePicture({
      title: 'Your picture',
      note: (state.pictureRemoved ? 'Your last picture was removed from this community by a mod, an admin or the owner. ' : '') + 'It shows beside your name in all your communities.',
      round: true,
      save: (picture) => app.setPicture({ picture })
    })
  )

const dropPicture = () =>
  dialog({
    title: 'Remove your picture?',
    body: [h('p', {}, 'All your communities show your initials again.')],
    action: 'Remove',
    danger: true,
    submit: () => app.setPicture({ picture: null })
  })

const editProfile = () =>
  dialog({
    title: 'Your name',
    body: [field('Name shown in all your communities', { name: 'name', value: client.name, required: true, maxLength: 48 })],
    action: 'Save',
    submit: (data) => app.setProfile({ name: data.get('name') })
  })

const newSection = () =>
  dialog({
    title: 'New section',
    body: [h('p', {}, 'Sections put the list of rooms and channels in order, for everyone.'), field('Name', { name: 'name', required: true, maxLength: 64 })],
    action: 'Create',
    submit: (data) => api.addSection({ name: data.get('name') })
  })

function sectionMenu(event, id) {
  const at = state.sections.findIndex((s) => s.id === id)
  const { name } = state.sections[at]
  menu(event, [
    {
      label: 'Rename section',
      run: () =>
        dialog({
          title: 'Rename section',
          body: [field('Name', { name: 'name', value: name, required: true, maxLength: 64 })],
          action: 'Save',
          submit: (data) => api.renameSection({ id, name: data.get('name') })
        })
    },
    at > 0 && { label: 'Move up', run: () => attempt(api.moveSection({ id, by: -1 })) },
    at < state.sections.length - 1 && { label: 'Move down', run: () => attempt(api.moveSection({ id, by: 1 })) },
    {
      label: 'Delete section',
      danger: true,
      run: () =>
        dialog({
          title: `Delete the section ${name}?`,
          body: [h('p', {}, 'Its rooms and channels stay, with everything in them. They move to the end of the list.')],
          action: 'Delete',
          danger: true,
          submit: () => api.deleteSection({ id })
        })
    }
  ])
}

const roomMenu = (event, room, first = []) =>
  menu(event, [
    ...first,
    state.canRunRooms && { label: `Edit ${room.kind}`, run: () => editRoom(room.kind, room) },
    state.canRunRooms && {
      label: `Delete ${room.kind}`,
      danger: true,
      run: () =>
        dialog({
          title: `Delete ${room.name}?`,
          body: [h('p', {}, 'It disappears for everyone, with all its messages and files, and what was forwarded from it. This cannot be undone.')],
          action: 'Delete',
          danger: true,
          submit: () => api.deleteRoom({ id: room.id })
        })
    }
  ])

const duration = ({ n, unit }) => `${n} ${unit}${n === 1 ? '' : 's'}`

// The part of the form that sets a time limit. `read` returns it as the backend wants it.
function keepFields(keep) {
  const on = h('input', { type: 'checkbox', checked: !!keep, onchange: show })
  const n = h('input', { type: 'number', min: 1, max: 999, step: 1, required: true, value: keep ? keep.n : 1, 'aria-label': 'How many' })
  const unit = h(
    'select',
    { 'aria-label': 'Days, weeks or months' },
    ['day', 'week', 'month'].map((value) => h('option', { value, selected: value === (keep ? keep.unit : 'month') }, value + 's'))
  )
  const row = h('div', { class: 'keep-row' }, 'Older than', n, unit)
  function show() {
    row.hidden = n.disabled = !on.checked
  }
  show()
  return {
    el: h('div', { class: 'keep-fields' }, h('label', { class: 'check' }, on, 'Automatically delete old messages'), row),
    read: () => (on.checked ? { n: Number(n.value), unit: unit.value } : null)
  }
}

const confirmKeep = (keep, count) =>
  dialog({
    title: `Delete ${count} older message${count === 1 ? '' : 's'}?`,
    body: [h('p', {}, `Everything posted more than ${duration(keep)} ago is deleted for everyone now, with its files, comments and votes. This cannot be undone.`)],
    action: 'Delete and save',
    danger: true,
    submit: () => true
  })

async function editRoom(kind, room, section = room ? room.section : null) {
  const limit = keepFields(room && room.keep)
  const id = await dialog({
    title: room ? `Edit ${kind}` : `New ${kind}`,
    body: [
      !room && h('p', {}, kind === 'channel' ? 'Only admins post in a channel.' : 'Everyone can post in a room.'),
      field('Name', { name: 'name', value: room ? room.name : '', required: true, maxLength: 64 }),
      field('Description (optional)', { name: 'about', value: room ? room.about : '', maxLength: 300 }),
      state.sections.length > 0 &&
        h('label', { class: 'field' }, h('span', {}, 'Section'), h('select', { name: 'section' }, h('option', { value: '' }, 'None'), state.sections.map((s) => h('option', { value: s.id, selected: s.id === section }, s.name)))),
      kind === 'channel' && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'comments', checked: room ? room.comments : true }), 'Let members comment on posts'),
      limit.el
    ].filter(Boolean),
    action: room ? 'Save' : 'Create',
    submit: async (data) => {
      const args = { kind, name: data.get('name'), about: data.get('about'), comments: data.has('comments') }
      if (data.has('section')) args.section = data.get('section') || null
      const keep = limit.read()
      if (!room) return api.createRoom({ ...args, keep })
      if (JSON.stringify(keep) !== JSON.stringify(room.keep || null)) {
        const count = keep ? await api.countOlder({ room: room.id, keep }) : 0
        if (count && !(await confirmKeep(keep, count))) throw new Error('Nothing was changed')
        args.keep = keep
      }
      return api.editRoom({ ...args, id: room.id })
    }
  })
  if (id && !room) select(id)
}

// ---- Messages ----

const placeOf = (at) => at && (at.chat ? 'chat/' + at.chat : at.room + '/' + (at.parent || ''))
const apiOf = (at) => (at.chat ? mailbox.talk(at.chat) : api)

// Puts exactly these elements into a list. What is there already stays untouched, so that text
// selections, the focus, and a comment that is being written survive.
function fill(list, elements) {
  const wanted = new Set(elements)
  for (const el of [...list.children]) if (!wanted.has(el)) el.remove()
  let next = list.firstElementChild
  for (const el of elements) {
    if (el === next) next = next.nextElementSibling
    else list.insertBefore(el, next)
  }
}

// The rows of a list of messages. A row is only drawn again when something about it changed.
function messageRows(list) {
  let rows = new Map() // message id -> { json, el }
  let others = new Map() // the same for what is between them
  return {
    get: (id) => rows.get(id) && rows.get(id).el,
    count: () => rows.size,
    // Draws one message again although it has not changed, for what only this window knows.
    forget(id) {
      if (rows.has(id)) rows.get(id).json = ''
    },
    // `older` fetches more, if there are more. `since` is a time whose day needs no heading. `line` is
    // the first message that was new. `after` gives what goes below a message, and `props` what its row
    // needs.
    draw({ messages, room, older, olderLabel, since, line, blank, props, after = () => null }) {
      const [nextRows, nextOthers, out] = [new Map(), new Map(), []]
      const keep = (from, to, key, json, make) => {
        const old = from.get(key)
        const row = old && old.json === json ? old : { json, el: make() }
        to.set(key, row)
        out.push(row.el)
      }
      const other = (key, json, make) => keep(others, nextOthers, key, json, make)
      if (older) other('older', olderLabel, () => h('button', { type: 'button', class: 'button quiet older', onclick: older }, olderLabel))
      let day = since ? new Date(since).toDateString() : null
      let before = null
      for (const m of messages) {
        const d = new Date(m.ts).toDateString()
        if (d !== day) other('day/' + d, d, () => h('div', { class: 'day' }, h('span', {}, new Date(m.ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }))))
        if (m.id === line) {
          other('line', '', () => h('div', { class: 'unread-line', role: 'separator', 'aria-label': 'Unread messages' }, h('span', {}, 'Unread messages')))
          before = null
        }
        const grouped = !!before && d === day && before.from === m.from && m.ts - before.ts < 300000 && !m.reply
        day = d
        const json = JSON.stringify([m, faces.get(m.from), grouped, room.kind, room.canPost, room.canReact, room.canPin, room.comments, room.pin && room.pin.id])
        keep(rows, nextRows, m.id, json, () => {
          const el = messageRow(m, { grouped, room, ...props(m) })
          el.dataset.id = m.id
          return el
        })
        const below = after(m)
        if (below) out.push(below)
        before = below ? null : m
      }
      if (!messages.length) other('blank', blank, () => h('p', { class: 'blank' }, blank))
      rows = nextRows
      others = nextOthers
      fill(list, out)
    }
  }
}

function flash(target) {
  target.scrollIntoView({ block: 'center' })
  target.classList.remove('flash')
  void target.offsetWidth
  target.classList.add('flash')
}

// The comments on a channel post, which open below it. `outer` is the list that they are in: it
// scrolls, and draws them when it draws itself.
function commentsView(post, room, outer) {
  const at = { room, parent: post }
  const list = h('div', {})
  const rows = messageRows(list)
  const compose = composer(() => (outer.has(post) ? at : null), () => compose.el.scrollIntoView({ block: 'nearest' }))
  const end = h('button', { type: 'button', class: 'button quiet small comments-end', onclick: () => attempt(outer.close(post)) }, 'Hide comments')
  const el = h('section', { class: 'comments', 'aria-label': 'Comments' }, list, compose.el, end)
  let limit = COMMENTS
  let found = null // the comments to show, once they are here

  const older = () => {
    const first = found.messages[0]
    limit += COMMENTS * 4
    return attempt(outer.update(first && first.id))
  }
  const props = (m) => ({ talk: api, compose, reveal, stick: outer.stick, redraw: () => (rows.forget(m.id), attempt(refresh())) })

  async function reveal(id) {
    while (!rows.get(id)) {
      const count = rows.count()
      limit += PAGE * 4
      await outer.update()
      if (rows.count() === count) return toast('That message is no longer there')
    }
    flash(rows.get(id))
  }

  return {
    el,
    reveal,
    write: compose.focus,
    isLoaded: () => found !== null,
    async load() {
      found = await api.messages({ ...at, limit })
    },
    draw(room, since) {
      const { messages, more } = found
      rows.draw({ messages, room, since, older: more && older, olderLabel: 'Show older comments', blank: 'No comments yet.', props })
      end.hidden = messages.length < 6
    },
    // Needs to be on screen, to measure what is written.
    settle: (room) => compose.update(at, room),
    leave: () => compose.update(null) // keeps what was being written
  }
}

// A message list with its composer. `where` returns { room }, or { chat } for private messages, or
// null when there is nothing to show.
function messageView(where) {
  const list = h('div', { class: 'messages', role: 'log', 'aria-label': 'Messages', tabIndex: 0 })
  const compose = composer(where, () => toNewest())
  // Leads to what mentions this person here, the oldest first.
  const jump = h('button', { type: 'button', class: 'mention-jump', hidden: true, onclick: () => attempt(reveal(waiting()[0].id, waiting()[0].parent)) })
  const down = h('button', { type: 'button', class: 'to-newest', hidden: true, onclick: () => (toNewest(), list.focus({ preventScroll: true })) })
  const el = h('div', { class: 'message-view' }, h('div', { class: 'messages-frame' }, list, h('div', { class: 'jumps' }, jump, down)), compose.el)
  const rows = messageRows(list)
  const threads = new Map() // post id -> its comments, while they are open
  let shown = null
  let limit = PAGE
  let open = null // what is shown: { at, talk, room, messages, limit }
  let line = null // the first message that was new when this place was opened
  let atLine = false // whether the list is still where it was opened, at that line
  let leading = false // whether it is on its way to a message
  let told = null // the last message that was reported as read

  const seen = new Set() // mentions that were reported as seen
  const waiting = () => (open && open.at.room && state.mentions ? mentionsIn(open.at.room) : [])

  // The same as below, for each mention by itself, because it can be above what is on screen.
  function markMentions() {
    if (leading || !document.hasFocus()) return
    const { top, bottom } = list.getBoundingClientRect()
    const ids = waiting().map((m) => m.id).filter((id) => {
      const el = !seen.has(id) && elementOf(id)
      const box = el && el.getBoundingClientRect()
      return box && box.height > 0 && box.bottom - Math.min(box.height, 40) >= top && box.top + Math.min(box.height, 40) <= bottom
    })
    if (!ids.length) return
    for (const id of ids) seen.add(id)
    api.markMentions({ ids }).catch(() => ids.forEach((id) => seen.delete(id)))
  }

  // A message counts as read once it was on screen, in the window that the person is using.
  function markSeen() {
    if (!open || leading || !open.room.unread || !document.hasFocus()) return
    const end = list.getBoundingClientRect().bottom
    const isSeen = ({ id }) => {
      const { top, height } = rows.get(id).getBoundingClientRect()
      return height > 0 && top + Math.min(height, 40) <= end
    }
    const last = open.messages.findLast(isSeen)
    if (!last || told === last.id) return
    told = last.id
    open.talk.markRead({ room: open.room.id, id: last.id }).catch(() => (told = null))
  }
  let marking = false
  list.addEventListener('scroll', () => {
    if (marking) return
    marking = true
    requestAnimationFrame(() => ((marking = false), markSeen(), markMentions(), drawDown()))
  })
  for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) list.addEventListener(type, () => (atLine = false), { passive: true })

  const isAtEnd = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60
  function toNewest() {
    atLine = false
    list.scrollTop = list.scrollHeight
  }

  // The way to the newest message, while that is out of view.
  function drawDown() {
    down.hidden = !open || isAtEnd()
    if (down.hidden) return
    const { unread } = open.room
    if (down.dataset.unread === String(unread)) return
    down.dataset.unread = unread
    down.title = 'Newest message'
    down.setAttribute('aria-label', unread ? `Newest message, ${unread} unread` : 'Newest message')
    down.replaceChildren(...[icon('down'), badge(unread)].filter(Boolean))
  }

  // Shows the line at the top, with a little of what was read before it. Tells whether there is one.
  function toLine() {
    const el = list.querySelector('.unread-line')
    if (el) list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - 56
    return !!el
  }

  // Where the line goes when the message below it was removed: to the next one that is still there.
  function lineIn(messages, more) {
    const ids = new Set(messages.map((m) => m.id))
    const old = open.messages
    const at = old.findIndex((m) => m.id === line)
    if (ids.has(line) || at === -1) return line
    if (more && old.findIndex((m) => ids.has(m.id)) > at) return line // it is only too far back to be loaded
    const next = old.slice(at).find((m) => ids.has(m.id) && !m.own)
    return next ? next.id : null
  }

  const elementOf = (id) => list.querySelector(`.message[data-id="${CSS.escape(id)}"]`)
  // The first message or comment in view.
  const firstInView = () => {
    const { top } = list.getBoundingClientRect()
    const first = [...list.querySelectorAll('.message')].find((el) => el.getBoundingClientRect().bottom > top)
    return first && first.dataset.id
  }

  function forgetThread(id) {
    threads.get(id).leave()
    threads.delete(id)
  }

  // The message `hold` stays where it is on screen. Without one, the list stays at its end if it is
  // there, and otherwise what is in view stays.
  async function update(hold) {
    const at = where()
    const place = placeOf(at)
    const changed = place !== shown
    if (changed) {
      limit = PAGE
      open = told = line = null
      atLine = false
      for (const id of [...threads.keys()]) forgetThread(id)
    }
    if (!at) {
      shown = place
      jump.hidden = true
      rows.draw({ messages: [], blank: community === MAILBOX ? 'No conversation is open.' : state.canRunRooms ? 'Create a room or a channel to get started.' : 'Nothing here yet. An admin can add rooms and channels.' })
      compose.update(null)
      return
    }
    const talk = apiOf(at)
    const isLeft = () => JSON.stringify(where()) !== JSON.stringify(at)
    const [found] = await Promise.all([talk.messages({ ...at, limit, toNew: changed }), ...[...threads.values()].map((t) => t.load())])
    if (isLeft()) return
    let { messages, more } = found
    const { room = state.rooms.find((r) => r.id === at.room) } = found
    const known = new Set(open && open.messages.map((m) => m.id))
    const added = open ? messages.filter((m) => !known.has(m.id)).length : 0
    // New messages must not push out the oldest ones while somebody reads there.
    if (added && more && open.limit === limit && !isAtEnd()) {
      limit += added
      ;({ messages, more } = await talk.messages({ ...at, limit }))
      if (isLeft()) return
    }
    if (changed) {
      line = found.firstNew
      limit = Math.max(limit, messages.length)
    } else if (line && open) line = lineIn(messages, more)

    const toEnd = changed || (!hold && isAtEnd())
    if (added && toEnd) atLine = false // from here on, the list follows what is new
    const fromEnd = list.scrollHeight - list.scrollTop
    const held = hold || (toEnd ? null : firstInView())
    const topOf = (el) => el.getBoundingClientRect().top
    const before = held && elementOf(held) && topOf(elementOf(held))
    // What is being written about a post that is gone is kept, like anything else that is not sent.
    const posts = new Map(messages.map((m) => [m.id, m]))
    for (const id of [...threads.keys()]) if (!posts.has(id) || !hasComments(posts.get(id), room)) forgetThread(id)
    const drawn = [...threads].filter(([, thread]) => thread.isLoaded())
    for (const [id, thread] of drawn) thread.draw(room, posts.get(id).ts)
    rows.draw({
      messages,
      room,
      line,
      older: more && (() => ((limit += PAGE), attempt(update()))),
      olderLabel: 'Show older messages',
      blank: 'No messages yet.',
      props: (m) => ({ talk, compose, reveal, stick, redraw: () => (rows.forget(m.id), attempt(refresh())), toggleComments: () => attempt(threads.has(m.id) ? close(m.id) : openThread(m.id)) }),
      after: (m) => threads.has(m.id) && threads.get(m.id).isLoaded() && threads.get(m.id).el
    })
    for (const { id } of messages) {
      const link = rows.get(id).querySelector('.comments-link')
      if (link) link.setAttribute('aria-expanded', String(threads.has(id)))
    }
    for (const [, thread] of drawn) thread.settle(room)
    compose.update(at, room) // before the list is scrolled, because it can take more or less room than the one before
    shown = place
    const now = held && elementOf(held)
    if (changed && toLine()) atLine = true
    else if (toEnd) list.scrollTop = list.scrollHeight
    else if (now && typeof before === 'number') list.scrollTop += topOf(now) - before
    else list.scrollTop = list.scrollHeight - fromEnd
    open = { at, talk, room, messages, limit }
    const mentions = waiting().length
    jump.hidden = mentions === 0
    jump.title = mentionCount(mentions)
    jump.setAttribute('aria-label', mentionCount(mentions) + '. Show it')
    jump.replaceChildren(icon('at'), ...(mentions > 1 ? [String(mentions)] : []))
    markSeen()
    markMentions()
    drawDown()
  }

  // Opens the comments on a post, and shows as much of them as fits without moving the post away.
  async function openThread(id) {
    if (!threads.has(id)) threads.set(id, commentsView(id, where().room, outer))
    const thread = threads.get(id)
    await update(id)
    if (!thread.el.isConnected) return
    const view = list.getBoundingClientRect()
    const post = rows.get(id)
    const isLong = post.offsetHeight > view.height / 2
    const top = (isLong ? post.querySelector('.comments-link') : post).getBoundingClientRect().top
    const hidden = thread.el.getBoundingClientRect().bottom + 8 - view.bottom
    list.scrollTop += Math.max(0, Math.min(hidden, top - view.top - 8))
    if (!thread.el.querySelector('.message')) thread.write() // there is nothing to read
  }

  async function close(id) {
    const post = rows.get(id)
    const isInView = post && post.getBoundingClientRect().bottom > list.getBoundingClientRect().top
    forgetThread(id)
    await update(isInView ? id : undefined)
    const link = rows.get(id) && rows.get(id).querySelector('.comments-link')
    if (!link) return
    link.focus({ preventScroll: true })
    link.scrollIntoView({ block: 'nearest' })
  }

  // Pictures arrive after the list is drawn; keep the line or the newest message in view as they do.
  function stick(change) {
    const atEnd = isAtEnd()
    change()
    if (atLine && toLine()) return
    if (atEnd) list.scrollTop = list.scrollHeight
  }

  // Leads to a message, or to a comment on the post `parent`. `go` opens the place where it is. What
  // comes by on the way does not count as read.
  async function reveal(id, parent, go) {
    leading = true
    try {
      if (go) await go()
      atLine = false
      await lead(id, parent)
    } finally {
      leading = false
      markSeen()
      markMentions()
    }
  }

  async function lead(id, parent) {
    const wanted = parent || id
    while (!rows.get(wanted)) {
      const count = rows.count()
      limit += PAGE * 4
      await update()
      if (rows.count() === count) return toast('That message is no longer there')
    }
    if (!parent) return flash(rows.get(id))
    if (!threads.has(parent)) await openThread(parent)
    if (!threads.has(parent)) return toast('That message is no longer there')
    await threads.get(parent).reveal(id)
  }

  const outer = { has: (id) => threads.has(id), close, update, stick }
  // For a list that was out of sight: it opens like any other place.
  const arrive = () => (shown = null)
  return { el, update: () => update(), reveal, arrive }
}

const isTagged = (m) => !!m.mentions && m.mentions.some((t) => t.key === client.self?.key)
const tagsOf = (m) => tagger(m.mentions, { me: client.self?.key, open: openPerson })

// Only admins and the owner get these markers. They hold nothing of what the message said.
function removedRow(m, grouped, room) {
  const { name, role, ts } = m.removed
  const notice = h('p', { class: 'removed-by', title: new Date(ts).toLocaleString() }, `REMOVED BY ${name} (${ROLES[role].toUpperCase()})`)
  return bubbleRow(m, { grouped, room, content: [notice, stamp(m)] })
}

// A message in its bubble: a person's own on the right, everybody else's on the left. In a channel, all
// posts and comments are on the left, and posts are wider, because they are read like a notice board.
// Between two people it is clear who writes, so only a screen reader gets the name there. `under` goes
// below the bubble.
function bubbleRow(m, { grouped, room, content, under = [], tools, ...props }) {
  const isPost = room.kind === 'channel' && !m.parent
  const isRight = m.own && room.kind !== 'channel'
  const hasFace = !isRight && room.kind !== 'chat'
  const kind = (grouped ? ' grouped' : '') + (m.own ? ' own' : '') + (isRight ? ' right' : '') + (isPost ? ' post' : '') + (!m.own && isTagged(m) ? ' tagged' : '')
  const below = under.filter(Boolean)
  return h(
    'article',
    { class: 'message' + kind, ...props },
    hasFace && h('button', { type: 'button', class: 'face', tabIndex: -1, 'aria-hidden': 'true', onclick: () => openPerson(m.from, m.name) }, face(m.name, m.from)),
    h(
      'div',
      { class: 'message-body' },
      // It can have the focus, so that a tap shows the tools where nothing can hover.
      h('div', { class: 'bubble', tabIndex: -1 }, hasFace && !grouped ? byline(m) : h('span', { class: 'unseen' }, isRight ? 'You' : m.name), content),
      below.length > 0 && h('div', { class: 'under' }, below),
      tools && h('div', { class: 'message-tools' }, tools)
    )
  )
}

const byline = (m) => h('div', { class: 'byline' }, nameButton(m.name, m.from), m.role !== 'user' && h('span', { class: 'role ' + m.role }, ROLES[m.role]))

const stamp = (m) => h('small', { class: 'stamp' }, m.edited && h('span', { class: 'edited' }, 'edited '), h('time', { title: new Date(m.ts).toLocaleString() }, time(m.ts)))

// Above a forwarded message: who wrote it. It leads to the original if this person can see that.
function forwardedFrom(m) {
  const { name, original } = m.forward
  const text = [icon('forward'), h('span', {}, 'Forwarded from ', h('strong', {}, name))]
  if (!original) return h('div', { class: 'forwarded' }, text)
  return h('button', { type: 'button', class: 'forwarded', title: 'Show the original', onclick: () => attempt(m.chat ? openElsewhere(original) : openMessage(original)) }, text)
}

// The original of a forward in a private message, in the community that it is in.
async function openElsewhere({ community: place, id }) {
  const found = unwrap(await window.bridge.call('message', id, place))
  if (!found || found.removed) return toast('The original is no longer there')
  await show(place)
  await openMessage(found)
}

// Lets the person choose where a message goes: a room or channel here, or somebody they talk to in private.
async function forwardMessage(m) {
  const from = community
  const places = m.canForwardHere ? state.rooms.filter((r) => r.canPost && r.id !== m.room) : []
  const chats = client.takes ? client.chats.filter((c) => c.status === 'open') : []
  const choice = (value, mark, name) => h('label', { class: 'choice target' }, h('input', { type: 'radio', name: 'target', value, required: true }), mark, h('span', {}, name))
  const group = (title, choices) => choices.length > 0 && h('fieldset', { class: 'targets' }, h('legend', {}, title), choices)
  const writer = m.forward ? m.forward.name : m.own ? 'you' : m.name
  const any = places.length + chats.length > 0
  const done = await dialog({
    title: 'Forward to',
    body: [
      group('Rooms and channels', places.map((r) => choice('room/' + r.id, icon(r.kind), r.name))),
      group('Private messages', chats.map((c) => choice('chat/' + c.key, face(c.name, c.key), c.name))),
      !m.canForwardHere && h('p', {}, 'Forwarding to rooms and channels works once the owner of the community has updated the app.'),
      any
        ? h('p', {}, `It shows that ${writer} wrote it, and disappears when the original is removed.`)
        : m.canForwardHere && h('p', {}, 'There is nowhere to forward this to yet. It can go to another room or channel where you can post, or to somebody you have a private conversation with.')
    ].filter(Boolean),
    action: any ? 'Forward' : undefined,
    submit: async (data) => {
      const [kind, to] = data.get('target').split('/')
      if (kind === 'chat') await app.forward({ community: from, id: m.id, chat: to })
      else unwrap(await window.bridge.call('forward', { id: m.id, room: to }, from))
      return [...places, ...chats].find((p) => (p.id || p.key) === to).name
    }
  })
  if (done) toast('Forwarded to ' + done)
}

function deleteMessage(m) {
  const isUnseen = m.own || (m.forward && m.forward.from === state.me.key) // nobody is told
  return dialog({
    title: m.parent ? 'Remove this comment?' : 'Remove this post?',
    body: [
      m.comments > 0 && h('p', {}, 'Its comments are removed too.'),
      h('p', {}, `It is erased for everyone${m.files.length && !m.forward ? ', with its files' : ''}. ${m.forward ? 'The original stays. ' : 'Forwards of it disappear too. '}${isUnseen ? '' : 'Admins and the owner see that you removed it, but not what it said. '}Someone who already copied it still has their copy. This cannot be undone.`),
      m.forward && m.forward.canDelete && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'original' }), `Also remove the original by ${m.forward.name}, and all other forwards of it`)
    ].filter(Boolean),
    action: 'Remove',
    danger: true,
    submit: (data) => api.remove({ id: m.id, original: data.has('original') })
  })
}

const hasComments = (m, room) => room.kind === 'channel' && !m.parent && !m.removed && (room.comments || m.comments > 0 || m.removedComments > 0)

function commentsLabel(m) {
  const label = m.comments === 0 ? 'Comment' : m.comments === 1 ? '1 comment' : `${m.comments} comments`
  return m.removedComments > 0 ? `${label} · ${m.removedComments} removed` : label
}

const editLabel = (m) => (!m.files.length ? 'Edit' : m.text ? 'Edit caption' : 'Add a caption')

function messageRow(m, { grouped, room, talk, compose, reveal, stick, redraw, toggleComments }) {
  if (m.removed) return removedRow(m, grouped, room)
  const isPrivate = room.kind === 'chat'
  const canReact = !isPrivate || room.canReact
  const canWrite = m.parent ? room.comments : room.canPost
  const canReply = canWrite && !m.parent // comments go one level deep
  const pinned = room.pin && room.pin.id === m.id
  const react = (emoji, on) => attempt(talk.react({ id: m.id, emoji, on }))
  const mine = (emoji) => m.reactions.some((r) => r.emoji === emoji && r.mine)
  const actions = [
    canReply && { label: 'Reply', run: () => compose.reply(m) },
    !m.locked && m.text && { label: 'Copy text', run: () => window.bridge.copy(m.text) },
    m.canForward && { label: 'Forward', run: () => forwardMessage(m) },
    m.poll && m.poll.canClose && { label: 'End poll', run: () => endPoll(m, api) },
    m.own && !m.locked && !m.poll && !m.forward && canWrite && { label: editLabel(m), run: () => compose.edit(m) },
    !m.parent && room.canPin && { label: pinned ? 'Unpin' : 'Pin', run: () => attempt(api.pin({ id: m.id, on: !pinned })) },
    m.canReport && { label: 'Report', danger: true, run: () => report(m) },
    m.canDelete && {
      label: isPrivate ? 'Delete message' : m.parent ? 'Remove This Comment' : 'Remove This Post',
      danger: true,
      run: () => (isPrivate ? deletePrivate(() => talk.remove({ id: m.id })) : deleteMessage(m))
    },
    m.canDeleteAll && { label: removeAllLabel(m.name), danger: true, run: () => deleteAll({ key: m.from, name: m.name }) }
  ].filter(Boolean)
  const openMenu = (e) => actions.length && menu(e, actions)
  const reactMenu = (e) => {
    menu(e, REACTIONS.map((emoji) => ({ label: emoji, run: () => react(emoji, !mine(emoji)) })))
    document.querySelector('.menu').classList.add('emoji-menu')
  }

  // The time stands beside the last line of the text, or on a line of its own after anything else.
  const endsInText = m.text && !m.locked && !m.poll && !m.preview
  return bubbleRow(m, {
    grouped,
    room,
    oncontextmenu: (e) => !String(getSelection()) && openMenu(e),
    content: [
      m.forward && forwardedFrom(m),
      m.reply && h('button', { type: 'button', class: 'quote', onclick: () => reveal(m.reply.id) }, h('strong', {}, m.reply.name), h('span', {}, preview({ ...m.reply, files: m.reply.files.length }))),
      m.replyGone && h('div', { class: 'quote' }, m.replyHidden ? 'Reply to a hidden message' : m.replyReported ? 'Reply to a message you reported' : 'Deleted Message'),
      m.locked
        ? h('p', { class: 'locked' }, 'Waiting for the key to this message. It opens once a moderator is online.')
        : m.poll
          ? pollCard(m, { api, attempt, face, attachment: (index) => attachment(m, m.files[index], index, stick), redraw })
          : [
              ...m.files.map((file, index) => attachment(m, file, index, stick)),
              m.text && h('div', { class: 'said' }, h('div', { class: m.files.length ? 'text caption' : 'text' }, rich(m.text, tagsOf(m))), endsInText && stamp(m))
            ],
      m.preview && linkCard(m.preview, () => loadPreview(m)),
      !endsInText && stamp(m)
    ].flat(),
    under: [
      m.reactions.length > 0 &&
        h('div', { class: 'reactions' }, m.reactions.map((r) => h('button', { type: 'button', class: r.mine ? 'reaction mine' : 'reaction', disabled: !canReact, 'aria-pressed': String(r.mine), onclick: () => react(r.emoji, !r.mine) }, `${r.emoji} ${r.count}`))),
      m.status && h('small', { class: 'sent' }, m.status),
      hasComments(m, room) &&
        h('button', { type: 'button', class: 'comments-link', 'aria-expanded': 'false', onclick: toggleComments }, icon('chat'), commentsLabel(m), icon('down'))
    ],
    tools: [canReact && iconButton('smile', 'React', reactMenu), canReply && iconButton('reply', 'Reply', () => compose.reply(m)), actions.length > 0 && iconButton('more', 'More actions', openMenu)]
  })
}

async function saveFile(m, index, file, tell = toast) {
  const { error, result } = await window.bridge.saveFile({ community, chat: m.chat, id: m.id, index, name: file.name })
  if (error !== undefined) tell(error)
  else if (result) tell(`Saved ${file.name}`)
}

// Shows a picture or a video on its own, over the whole window.
function viewFile(m, index, file, { load = () => loadContent(m, index), find } = {}) {
  if (isVideo(file)) pauseSound()
  openViewer({
    file,
    caption: m.poll ? '' : m.text,
    about: `${m.forward ? `${m.forward.name}, forwarded by ${m.name}` : m.name}, ${when(m.ts) === time(m.ts) ? '' : when(m.ts) + ', '}${time(m.ts)}`,
    load,
    save: (tell) => saveFile(m, index, file, tell),
    gone: goneCheck(m, index),
    find
  })
}

// Gives what tells whether a file was removed since, also when another community is on screen.
function goneCheck(m, index) {
  const from = community
  return async () => {
    try {
      const now = m.chat
        ? (await app.chat({ key: m.chat, limit: Number.MAX_SAFE_INTEGER })).messages.find((x) => x.id === m.id)
        : unwrap(await window.bridge.call('message', m.id, from))
      return !now || !now.files[index]
    } catch {
      return true // the whole community is gone
    }
  }
}

function attachment(m, file, index, stick) {
  if (m.chat && file.share < 1) return onItsWay(m, file, index)
  const save = () => saveFile(m, index, file)
  const chip = () => h('button', { type: 'button', class: 'file', onclick: save }, icon('file'), h('span', {}, h('strong', {}, file.name), h('small', {}, `${bytes(file.size)} · Save`)))
  if (isVideo(file)) return video(m, file, index, stick)
  if (isSound(file)) return sound(m, file, index, stick)
  if (!isPicture(file)) return chip()

  const slot = h('div', { class: 'picture' }, h('span', { class: 'picture-wait' }, `Loading ${file.name}`))
  loadContent(m, index).then(
    (url) => {
      const img = h('img', { alt: file.name, onerror: () => stick(() => slot.replaceChildren(chip())) })
      img.onload = () => {
        // The bubble takes its width from this, and not from how large the picture really is.
        const { naturalWidth: width, naturalHeight: height } = img
        if (width) img.style.setProperty('--width', Math.round(width * Math.min(1, 420 / width, 320 / height)) + 'px')
        stick(() => slot.replaceChildren(h('button', { type: 'button', title: `Open ${file.name}`, 'aria-label': `Open ${file.name}`, onclick: () => viewFile(m, index, file) }, img)))
      }
      img.src = url
    },
    (err) => stick(() => slot.replaceChildren(chip(), h('small', { class: 'form-error' }, err.message)))
  )
  return slot
}

function video(m, file, index, stick) {
  const slot = h('div', { class: 'video' })
  const size = bytes(file.size)
  const play = () => viewFile(m, index, file, { load: () => loadContent(m, index).then((url) => (show(), url)) })
  const draw = (still) => slot.replaceChildren(videoCard({ file, size, still, play }))
  const show = async () => {
    try {
      const still = await loadStill(m, file, index)
      if (still) stick(() => draw(still))
    } catch {
      // Whoever has it may come online later.
      if (file.still) setTimeout(() => slot.isConnected && show(), 5000)
    }
  }
  draw(file.still)
  show()
  return slot
}

function playSound(m, index, about, load = () => loadContent(m, index)) {
  const from = community
  const find = () => attempt(m.chat ? openChat(m.chat) : show(from).then(() => openMessage(m)))
  toggleSound({ ...about, key: m.id + '/' + index, load, gone: goneCheck(m, index), find })
}

function sound(m, file, index, stick) {
  const slot = h('div', { class: 'sound-slot' })
  const load = () => loadContent(m, index).then((url) => (update(), url))
  let drawn = null
  const draw = (about) => {
    const focused = slot.contains(document.activeElement)
    drawn = about
    slot.replaceChildren(soundCard({ key: m.id + '/' + index, file, about, play: (about) => playSound(m, index, about, load), save: () => saveFile(m, index, file) }))
    if (focused) slot.querySelector('button').focus()
  }
  const update = async () => {
    try {
      const about = await loadSound(m, file, index)
      if (about && about !== drawn) stick(() => draw(about))
    } catch {
      // Whoever has its cover may come online later.
      if (file.still) setTimeout(() => slot.isConnected && update(), 5000)
    }
  }
  draw(file.sound)
  update()
  return slot
}

// What is known about a sound, or null. As with the picture of a video, it comes with the message in a
// community, and is otherwise read from the file once that is here.
function loadSound(m, file, index) {
  if (file.sound && !file.still) return Promise.resolve(null) // it is shown already
  const key = m.id + '/' + index
  if (!sounds.has(key)) {
    if (!file.sound && !m.chat && !pictures.has(key)) return Promise.resolve(null)
    const load = file.sound
      ? api.readStill({ id: m.id, index }).then((data) => ({ ...file.sound, url: urlOf(data) }))
      : withContent(m, index, readSound).then((about) => about && { ...about, url: about.cover && URL.createObjectURL(about.cover.blob) })
    load.catch(() => sounds.delete(key))
    sounds.set(key, load)
  }
  return sounds.get(key)
}

// The opening picture of a video, or null. In a community it comes with the message. For what was sent
// without one, it is made here from the video, but the video is not downloaded for that.
function loadStill(m, file, index) {
  const key = m.id + '/' + index
  if (!stills.has(key)) {
    const isHere = m.chat || pictures.has(key)
    if (!file.still && !isHere) return Promise.resolve(null)
    const load = file.still ? api.readStill({ id: m.id, index }).then((data) => ({ ...file.still, url: urlOf(data) })) : withContent(m, index, drawStill).then((still) => still && { ...still, url: URL.createObjectURL(still.blob) })
    load.catch(() => stills.delete(key))
    stills.set(key, load)
  }
  return stills.get(key)
}

// The picture of the preview of a link.
function loadPreview(m) {
  const key = m.id + '/preview'
  if (!pictures.has(key)) {
    const load = (m.chat ? app.chatReadPreview({ key: m.chat, id: m.id }) : api.readPreview({ id: m.id })).then(urlOf)
    load.catch(() => pictures.delete(key))
    pictures.set(key, load)
  }
  return pictures.get(key)
}

// Runs `read` with where the content of a file is. One after another, because each takes a whole file
// into memory.
let reading = Promise.resolve()
function withContent(m, index, read) {
  const known = pictures.get(m.id + '/' + index)
  const run = reading.then(async () => {
    const url = await (known || readContent(m, index))
    try {
      return await read(url)
    } finally {
      if (!known) URL.revokeObjectURL(url)
    }
  })
  reading = run.catch(() => {})
  return run
}

// Adds its opening picture to a video that is about to be sent, and its title, length and cover to a
// sound. Without them, it is still sent.
async function withDetails(file) {
  if (!file || !(isVideo(file) || isSound(file))) return file
  let url = null
  try {
    url = URL.createObjectURL(new Blob([unwrap(await window.bridge.readFile(file.path))], { type: file.type }))
    const pack = async ({ blob, ...size }) => ({ ...size, type: blob.type, data: await base64(blob) })
    if (isVideo(file)) {
      const still = await drawStill(url)
      return still ? { ...file, still: await pack(still) } : file
    }
    const about = await readSound(url)
    if (!about) return file
    const { cover, ...sound } = about
    return { ...file, sound, still: cover ? await pack(cover) : undefined }
  } catch (err) {
    console.log('Nothing to show about a file:', err.message)
    return file
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

// A file of a private message that this device doesn't have yet.
function onItsWay(m, file, index) {
  const size = bytes(file.size)
  if (file.waits) {
    const get = () => attempt(app.chatFile({ key: m.chat, id: m.id, index }).then(refresh))
    return h('button', { type: 'button', class: 'file', onclick: get }, icon('file'), h('span', {}, h('strong', {}, file.name), h('small', {}, `${size} · Download`)))
  }
  const text = file.full ? `${size} · Needs more free space on this computer` : file.share > 0 ? `${size} · ${Math.floor(file.share * 100)}%` : `${size} · Arrives while you are both online`
  return h('div', { class: 'file waiting' }, icon('file'), h('span', {}, h('strong', {}, file.name), h('small', {}, text)))
}

// The content of a picture, a video or a sound, which is downloaded if it is not here yet.
function loadContent(m, index) {
  const key = m.id + '/' + index
  if (!pictures.has(key)) {
    const load = readContent(m, index)
    load.catch(() => pictures.delete(key))
    pictures.set(key, load)
  }
  return pictures.get(key)
}

const readContent = ({ chat, id }, index) => (chat ? app.chatReadImage({ key: chat, id, index }) : api.readImage({ id, index })).then(urlOf)

// Somebody on the screen that is shown, with their picture. Someone who is gone has none.
function face(name, key) {
  const { community, id } = faces.get(key) || {}
  return avatar(name, key, id && community + '/' + id, async () => unwrap(await window.bridge.call('picture', { id }, community)))
}

// A community, with its icon.
const emblem = (c, name) =>
  avatar(name, c.key, c.icon && c.id + '/' + c.icon, async () => unwrap(await window.bridge.call('picture', { id: c.icon }, c.id)))

// ---- Composer ----

// What was dropped or pasted, as { files, errors }.
async function describe(dropped) {
  const files = []
  const errors = []
  for (const file of dropped) {
    const { result, error } = await window.bridge.fileInfo(file)
    if (error !== undefined) errors.push(error)
    else files.push(result)
  }
  return { files, errors }
}

function composer(where, sent) {
  let place = null
  let reply = null
  let editing = null
  let busy = false
  let isPrivate = false
  let canAttach = true // not before somebody accepted a request
  let picked = [] // whom the person tagged in what they write here, see mentions.js

  const input = h('textarea', {
    rows: 1,
    'aria-label': 'Message',
    maxLength: 8000,
    oninput() {
      fit()
      drawLink()
    },
    onkeydown(e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        submit()
      } else if (e.key === 'Escape' && (reply || editing)) {
        clearContext()
      }
    },
    onpaste(e) {
      if (e.clipboardData.files.length) {
        e.preventDefault()
        addFiles(e.clipboardData.files)
      }
    }
  })
  // Somebody who is blocked is no member as far as this person sees.
  const tag = (field) =>
    offerPeople(field, {
      face,
      find: () => {
        const at = where()
        return at && !at.chat && state.members ? { people: state.members.filter((m) => m.key !== state.me.key), picked } : null
      }
    })
  tag(input)
  const context = h('div', { class: 'compose-context', hidden: true })
  const link = linkDraft({ look: (url) => app.linkPreview({ url }), isOn: () => client.previews && canAttach && !editing })
  const drawLink = () => link.update(input.value)
  const attach = iconButton('clip', 'Attach files', async () => {
    const { result, error } = await window.bridge.pickFiles()
    if (error !== undefined) return toast(error)
    if (result.length) prepare(result)
  })
  const poll = iconButton('poll', 'New poll', async () => {
    const at = where()
    const to = reply
    const made = await newPoll({
      isPicture: (file) => PICTURES.includes(file.type),
      create: async (args) => api.createPoll({ ...args, file: await withDetails(args.file), explanationFile: await withDetails(args.explanationFile), ...at, reply: to ? to.id : undefined })
    })
    if (!made) return
    if (reply === to) clearContext()
    await refresh()
    sent()
  })
  const sendButton = iconButton('send', 'Send', submit, { class: 'icon-button send' })
  const bar = h('div', { class: 'compose-bar' }, input, attach, poll, sendButton)
  const closed = h('p', { class: 'compose-closed', hidden: true })
  const el = h(
    'div',
    {
      class: 'composer',
      ondragover: (e) => e.preventDefault(),
      ondrop: (e) => (e.preventDefault(), !bar.hidden && addFiles(e.dataTransfer.files))
    },
    context,
    link.el,
    bar,
    closed
  )

  // Needs the box to be on screen: a hidden one measures as zero.
  function fit() {
    if (bar.hidden) return
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight + 2, 180) + 'px'
  }

  async function addFiles(dropped) {
    if (!canAttach) return toast('You can send files once they have accepted your request')
    if (editing) return toast('Finish editing before you attach files')
    const { files, errors } = await describe(dropped)
    for (const message of errors) toast(message)
    if (files.length) prepare(files)
  }

  // Shows the files in a window of their own, where they get their captions. What was already written
  // becomes the first one, and comes back if nothing is sent.
  async function prepare(files) {
    const at = where()
    if (busy || !at || document.querySelector('dialog')) return
    const written = input.value
    const tags = picked
    input.value = ''
    drawLink()
    let sentAny = false
    const left = await sendFiles({
      files,
      text: written,
      tag,
      pick: async () => unwrap(await window.bridge.pickFiles()),
      describe,
      async send({ text, files }) {
        const to = reply ? reply.id : undefined
        await apiOf(at).send({ ...at, text, mentions: tags, reply: to, files: at.chat ? files : await Promise.all(files.map(withDetails)) })
        sentAny = true
        if (place === placeOf(at)) clearContext() // only the first one is the reply
      }
    })
    if (place === placeOf(at)) {
      input.value = left
      if (!left) picked = []
      fit()
      drawLink()
      input.focus()
    } else if (left) drafts.set(placeOf(at), { text: left, picked: tags })
    if (!sentAny) return
    await refresh()
    sent()
  }

  function drawTools() {
    attach.hidden = !canAttach || !!editing
    poll.hidden = isPrivate || !!editing
  }

  function setContext(label, m) {
    context.hidden = false
    context.replaceChildren(h('div', {}, h('strong', {}, label), h('span', {}, preview({ ...m, files: m.files.length }))), iconButton('close', 'Cancel', clearContext))
    drawTools()
    drawLink()
    input.focus()
  }

  function clearContext() {
    if (editing) {
      input.value = ''
      picked = []
    }
    reply = editing = null
    context.hidden = true
    drawTools()
    drawLink()
    fit()
  }

  async function submit() {
    const at = where()
    const text = input.value
    if (busy || !at || (!text.trim() && !(editing && editing.files.length))) return
    if (editing && at.chat && !text.trim()) return toast('A caption in a private message can be changed, but not removed')
    busy = true
    sendButton.disabled = input.readOnly = true
    try {
      if (editing) await apiOf(at).edit({ id: editing.id, text, mentions: picked })
      else {
        const to = reply ? reply.id : undefined
        const preview = await link.take()
        await apiOf(at).send({ ...at, text, mentions: picked, preview, reply: to })
      }
      if (place === placeOf(at)) {
        input.value = ''
        picked = []
        link.reset()
        clearContext()
      } else drafts.delete(placeOf(at))
      await refresh()
      sent()
    } catch (err) {
      toast(err.message)
    } finally {
      busy = false
      sendButton.disabled = input.readOnly = false
      input.focus()
    }
  }

  return {
    el,
    focus: () => input.focus({ preventScroll: true }),
    reply(m) {
      if (editing) clearContext()
      reply = m
      setContext(`Reply to ${m.name}`, m)
    },
    edit(m) {
      reply = null
      editing = m
      input.value = m.text
      picked = (m.mentions || []).map(({ key, name }) => ({ key, name }))
      fit()
      setContext(editLabel(m) === 'Edit' ? 'Edit message' : editLabel(m), m)
    },
    update(at, room) {
      isPrivate = !!at && !!at.chat
      canAttach = !isPrivate || (!!room && room.canAttach)
      drawTools()
      const next = placeOf(at)
      if (next !== place) {
        if (place) drafts.set(place, { text: editing ? '' : input.value, picked })
        clearContext()
        place = next
        ;({ text: input.value, picked } = drafts.get(next) || { text: '', picked: [] })
        link.reset()
        // Comments are mostly opened to read them, and a keyboard on the screen would cover them.
        if (at && !at.parent) requestAnimationFrame(() => input.focus())
      }
      drawLink()
      const allowed = at && (at.parent ? room.comments : room.canPost) && !state.locked
      bar.hidden = !allowed
      closed.hidden = !at || !!allowed
      el.hidden = !at || (isPrivate && !allowed) // chats.js says why
      if (allowed) fit()
      closed.textContent = state.locked
        ? 'Waiting for a moderator to come online and share the new key.'
        : at && at.parent
          ? 'Comments are turned off in this channel.'
          : 'Only admins post in this channel.'
      input.setAttribute('aria-label', at && at.parent ? 'Comment' : 'Message')
      input.placeholder = at && at.parent ? 'Write a comment' : room && room.kind === 'channel' ? 'Write a post' : 'Write a message'
    }
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('dialog, .menu') && side && layout.side.contains(e.target)) closeSide()
})
// Command or Ctrl with a number switches to that community.
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !/^[1-9]$/.test(e.key)) return
  if (!client || document.querySelector('dialog')) return
  const next = client.communities[e.key - 1]
  if (!next) return
  e.preventDefault()
  show(next.id)
})
// Files can also be pasted while no field is in use.
document.addEventListener('paste', (e) => {
  const box = document.querySelector('.conversation .message-view > .composer textarea')
  if (e.defaultPrevented || !e.clipboardData.files.length || !box || !box.offsetParent) return
  if (document.querySelector('dialog') || e.target.closest('input, textarea')) return
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: e.clipboardData, cancelable: true }))
})
document.addEventListener('dragover', (e) => e.preventDefault())
document.addEventListener('drop', (e) => e.preventDefault())
window.addEventListener('resize', closeMenu)

refresh()
