// The screen with private messages: the list of conversations, and the one that is open.

import { h, iconButton, badge, dialog, menu, when } from './dom.js'
import { muteButton, muteItems, muteMark } from './mute.js'

// Nobody can look into private messages, so the app can only block, and say who else can help.
const outsideHelp = () => [
  h('p', {}, 'If a child is being abused or exploited, or this is about sexual images of a child, tell the ', h('a', { href: CYBERTIPLINE, target: '_blank', rel: 'noreferrer' }, 'CyberTipline'), ' of the National Center for Missing & Exploited Children in the United States. It opens in your browser. Do not copy or pass on the images.'),
  h('p', {}, 'If someone is in danger right now, call the police.')
]

// Blocks somebody after asking, or lets them through again.
export async function blockPerson(app, { key, name }, on) {
  if (!on) return app.chatBlock({ key, on })
  return dialog({
    title: `Block ${name}?`,
    body: [
      h('p', {}, 'You no longer see each other: no posts, files or pictures. This covers all communities, except where one of you is a mod, an admin or the owner.'),
      h('p', {}, 'Your private conversation and its files are deleted for both of you. This cannot be undone. If you unblock them, only the posts come back. You can do that under Blocked and ignored people, in the menu under your name.'),
      h('p', {}, 'They get no notification, but they can notice. No mod or admin is told.'),
      ...outsideHelp()
    ],
    action: 'Block',
    danger: true,
    submit: () => app.chatBlock({ key, on })
  })
}

// Lets the person choose whether they take private messages at all.
export function chooseWriters(app, { takes, requests }) {
  const choice = (value, label, note, checked) =>
    h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'writers', value, checked, required: true }), h('span', {}, h('strong', {}, label), h('small', {}, note)))
  return dialog({
    title: 'Who can message you privately?',
    body: [
      // From before 0.4.1. Neither choice is the same, so the person has to pick one.
      takes && !requests && h('p', {}, 'You turned off message requests in an earlier version. That stays so until you choose here.'),
      choice('anyone', 'Anyone', 'People in your communities. The first message is a request, and you decide whether to accept it.', takes && requests),
      choice('nobody', 'Nobody', 'This turns private messages off, for you too. Your conversations are hidden, not deleted, and come back when you change this. Others see that you don’t accept private messages. Tags with your name don’t work either, and you can’t tag others.', !takes),
      h('p', {}, 'This is for all your communities and devices.')
    ].filter(Boolean),
    action: 'Save',
    submit: async (data) => {
      const on = data.get('writers') === 'anyone'
      if (on && !requests) await app.setRequests({ on })
      await app.setTakes({ on })
    }
  })
}

const getHelp = () => dialog({ title: 'Get outside help', body: outsideHelp() })

// Ignores somebody after asking, or ends that.
export async function ignorePerson(app, { key, name }, on) {
  if (!on) return app.chatIgnore({ key, on })
  return dialog({
    title: `Ignore ${name}?`,
    body: [
      h('p', {}, 'You can no longer send each other private messages or tag each other. You still see each other’s posts in communities.'),
      h('p', {}, 'Your private conversation is hidden from you, not deleted. It comes back when you stop ignoring them. You can do that under Blocked and ignored people, in the menu under your name.'),
      h('p', {}, `${name} is not told that you ignore them. They only see that you don’t accept private messages and tags, as if you had turned them off for everybody. No mod or admin is told.`),
      ...outsideHelp()
    ],
    action: 'Ignore',
    submit: () => app.chatIgnore({ key, on })
  })
}

// Everybody whom this person blocked or ignores. Nothing else shows the blocked ones any more.
export function showBlocked(app, { blocked, ignored }, attempt) {
  const none = () => h('p', {}, 'You have not blocked or ignored anybody.')
  const sections = h('div', { class: 'apart' })
  const section = (title, note, people, label, end) => {
    if (!people.length) return
    const list = h('ul', { class: 'members' }, people.map((who) => {
      const button = h('button', { type: 'button', class: 'button quiet small', 'aria-label': `${label} ${who.name}`, onclick: () => stop() }, label)
      const row = h('li', {}, h('span', { class: 'member-text' }, h('strong', {}, who.name)), button)
      const stop = async () => {
        button.disabled = true
        await attempt(end(app, who, false).then(() => {
          row.remove()
          if (!list.children.length) el.remove()
          if (!sections.children.length) sections.replaceChildren(none())
        }))
        button.disabled = false
      }
      return row
    }))
    const el = h('section', {}, h('h3', {}, title), h('p', {}, note), list)
    sections.append(el)
  }
  section('Blocked', 'You don’t see each other at all. After you unblock somebody, the posts come back for both of you. Private messages start anew.', blocked, 'Unblock', blockPerson)
  section('Ignored', 'You see each other’s posts, but can’t send each other private messages or tag each other. When you stop ignoring somebody, your conversation comes back.', ignored, 'Stop ignoring', ignorePerson)
  const any = sections.children.length > 0
  if (!any) sections.append(none())
  return dialog({
    title: 'Blocked and ignored people',
    body: [sections, any && h('button', { type: 'button', class: 'button quiet small', onclick: getHelp }, 'Get outside help')].filter(Boolean)
  })
}

// `app` takes requests, `messageView` makes the message list, `person` shows a picture, `preview`
// shortens a message, and `refresh` draws everything again.
// `drawPerson` fills a panel with the card about somebody.
export function createMailbox({ app, attempt, messageView, person, drawPerson, preview, refresh }) {
  let el = null
  let selected = null // the person whose conversation is open
  let current = null // that conversation, without its messages
  let client = null
  let known = false // whether the open conversation was in the list

  const list = h('div', { class: 'sidebar-body' })
  const header = h('header', { class: 'room-header' })
  const panel = h('div', { class: 'chat-panel' })
  const side = h('aside', { class: 'side', hidden: true })
  let about = null // the person whose card is open
  const view = messageView(() => (selected ? { chat: selected } : null))

  // What the message list calls to read and change this conversation. It has the names that the
  // same things have in a community, see workers/main.js.
  const isLive = (chat) => chat.status === 'open' && chat.takes && !chat.ignored
  const talk = (key) => ({
    async messages({ limit }) {
      const chat = await app.chat({ key, limit })
      if (key === selected) current = chat
      const own = chat.messages.filter((m) => m.own)
      const newest = own[own.length - 1]
      const messages = chat.messages.map((m) => ({
        ...m,
        chat: key,
        role: 'user',
        canDelete: m.own,
        reply: m.reply && { ...m.reply, files: new Array(m.reply.files) },
        status: m.own && (m === newest || ['waiting', 'files'].includes(m.sent)) ? STATUS[m.sent] : null
      }))
      const known = client.chats.find((c) => c.key === key)
      const unread = known && chat.status === 'open' ? known.unread : 0
      return { messages, more: chat.more, room: { kind: 'chat', canPost: chat.canWrite, canReact: isLive(chat), canAttach: isLive(chat), unread } }
    },
    send: ({ text, reply, files }) => app.chatSend({ key, text, reply, files }),
    edit: ({ id, text }) => app.chatEdit({ key, id, text }),
    react: ({ id, emoji, on }) => app.chatReact({ key, id, emoji, on }),
    remove: ({ id }) => app.chatRemove({ key, id }),
    markRead: ({ id }) => app.chatRead({ key, id })
  })

  function build() {
    el = h(
      'div',
      { class: 'layout' },
      h(
        'nav',
        { class: 'sidebar', 'aria-label': 'Conversations' },
        h('div', { class: 'sidebar-top chat-top' }, h('h1', {}, 'Messages'), iconButton('more', 'Message settings', settingsMenu)),
        list
      ),
      h('main', { class: 'conversation' }, header, view.el, panel),
      side
    )
    return el
  }

  const choose = () => attempt(chooseWriters(app, client).then(refresh))

  const settingsMenu = (event) =>
    menu(event, [
      { label: 'Who can message you privately', run: choose },
      { label: 'Blocked and ignored people', run: () => showBlocked(app, client, attempt) }
    ])

  async function render(next) {
    client = next
    if (!client.takes) selected = null
    const isListed = () => client.chats.some((c) => c.key === selected)
    if (known && !isListed()) selected = null // it was deleted, perhaps on another device
    if (!selected && client.takes) selected = (client.chats[0] || { key: null }).key
    known = isListed()
    drawList()
    current = selected ? await app.chat({ key: selected, limit: 1 }) : null
    drawHeader()
    await view.update()
    drawPanel()
    if (about !== selected && !(client.self && about === client.self.key)) about = null
    side.hidden = !about
    if (about) await drawPerson(side, { key: about, isOpen: true }, closeAbout)
    else side.replaceChildren()
  }

  const closeAbout = () => ((about = null), refresh())
  const showPerson = (key) => ((about = key), refresh())

  function drawList() {
    const section = (title, chats) => chats.length > 0 && h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, title)), chats.map(row))
    const { chats } = client
    const drawn = JSON.stringify([selected, chats, client.requests, client.takes])
    if (list.dataset.drawn === drawn) return
    list.dataset.drawn = drawn
    const focused = document.activeElement && document.activeElement.dataset.chat
    list.replaceChildren(
      ...[
        section('Requests', chats.filter((c) => c.status === 'request')),
        section('Conversations', chats.filter((c) => ['open', 'asked'].includes(c.status))),
        !client.takes && h('p', { class: 'empty' }, 'Private messages are turned off.'),
        client.takes && chats.length === 0 && h('p', { class: 'empty' }, 'To write to somebody, open the member list of a community and choose Message.'),
        client.takes && !client.requests && h('p', { class: 'empty' }, 'New people can’t ask to message you.')
      ].filter(Boolean)
    )
    const again = focused && list.querySelector(`[data-chat="${focused}"]`)
    if (again) again.focus()
  }

  function row(c) {
    const text = c.status === 'request' ? 'Wants to message you' : c.last ? (c.last.own ? 'You: ' : '') + preview(c.last) : 'No messages yet'
    const button = h(
      'button',
      { type: 'button', class: c.key === selected ? 'row chat-row current' : 'row chat-row', 'aria-current': c.key === selected ? 'true' : null, onclick: () => open(c.key) },
      person(c.name, c.key),
      h(
        'span',
        { class: 'chat-row-text' },
        h('span', { class: 'row-top' }, h('strong', {}, c.name), h('time', {}, c.last ? when(c.last.ts) : '')),
        h('span', { class: 'row-bottom' }, h('span', { class: 'row-preview' }, text), muteMark(c.name, c.mute), badge(c.unread, !!c.mute))
      )
    )
    button.dataset.chat = c.key
    return button
  }

  function drawHeader() {
    if (!current) return header.replaceChildren(h('h1', {}, 'Messages'))
    const { key, name, shared, status, mute } = current
    const setMute = (to) => attempt(app.setMute({ chat: key, ...to }))
    header.replaceChildren(
      h('button', { type: 'button', class: 'face', title: 'About ' + name, 'aria-label': 'About ' + name, onclick: () => showPerson(key) }, person(name, key)),
      h('div', { class: 'room-title' }, h('h1', {}, name), h('p', {}, shared.length ? 'Also in ' + shared.join(', ') : 'Not in any of your communities')),
      status === 'open' ? muteButton(name, mute, () => muteItems(mute, setMute)) : '',
      iconButton('more', 'Manage conversation', (e) =>
        menu(e, [
          status !== 'blocked' && (current.ignored ? { label: 'Stop ignoring', run: () => ignore(false) } : { label: 'Ignore', run: () => ignore(true) }),
          status === 'blocked' ? { label: 'Unblock', run: () => block(false) } : current.canBlock && { label: 'Block', danger: true, run: () => block(true) },
          client.chats.some((c) => c.key === key) && { label: 'Delete conversation', danger: true, run: clear }
        ])
      )
    )
  }

  // What to do or to know about the conversation, above the box to write in or in its place.
  function drawPanel() {
    const parts = !client.takes ? OFF() : !current ? [] : isIgnored() ? IGNORED() : !current.takes ? CLOSED() : PANELS[current.status]()
    panel.replaceChildren(...parts.filter(Boolean))
    panel.classList.toggle('alone', !client.takes) // in place of a conversation
    view.el.hidden = !client.takes
    panel.hidden = panel.children.length === 0
  }

  const button = (label, run, kind = '') => h('button', { type: 'button', class: 'button ' + kind, onclick: run }, label)
  const act = (promise) => attempt(promise.then(refresh))
  const OFF = () => [h('p', {}, 'You turned off private messages. Nobody can write to you, and your conversations are hidden until you turn them on again.'), h('div', { class: 'chat-actions' }, button('Change', choose))]
  const isIgnored = () => current.ignored && current.status !== 'blocked'
  const IGNORED = () => [h('p', {}, `You ignore ${current.name}. You can’t send each other private messages.`), h('div', { class: 'chat-actions' }, button('Stop ignoring', () => ignore(false), 'quiet'))]
  const CLOSED = () => [h('p', {}, `${current.name} doesn’t accept private messages.`)]
  const PANELS = {
    request: () => [
      h('p', {}, `${current.name} wants to message you. They are told if you accept, but not if you decline.`),
      h('div', { class: 'chat-actions' }, button('Accept', () => act(app.chatAccept({ key: selected }))), button('Decline', () => act(app.chatDecline({ key: selected })), 'quiet'), current.canBlock ? button('Block', () => block(true), 'danger') : button('Ignore', () => ignore(true), 'quiet'))
    ],
    asked: () => [h('p', {}, current.canWrite ? `${current.name} has not accepted your request. You can send another message.` : `${current.name} has not accepted your request yet. You can write more once they do.`)],
    blocked: () => [h('p', {}, `You blocked ${current.name}. The conversation is deleted for both of you.`), h('div', { class: 'chat-actions' }, button('Unblock', () => block(false), 'quiet'), button('Get outside help', getHelp, 'quiet'))],
    none: () => [h('p', {}, current.canWrite ? `Your first message is a request. You can write more once ${current.name} accepts.` : current.apart ? 'You cannot message this person.' : 'You can only write first to people in your communities.')],
    open: () => [!current.hasKeeper && h('p', {}, 'New messages arrive when you are both online.')]
  }

  function block(on) {
    return act(blockPerson(app, current, on))
  }

  function ignore(on) {
    return act(ignorePerson(app, current, on))
  }

  function clear() {
    const { key, name } = current
    return dialog({
      title: `Delete your conversation with ${name}?`,
      body: [
        h('p', {}, 'It disappears from all your devices. This cannot be undone.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'both' }), `Also delete what I wrote from ${name}’s devices`),
        h('p', {}, 'That happens once their devices are online. Copies they made stay with them.')
      ],
      action: 'Delete',
      danger: true,
      submit: (data) => app.chatClear({ key, both: data.has('both') })
    }).then((done) => {
      if (done && selected === key) selected = null
      return refresh()
    })
  }

  function open(key) {
    selected = key
    known = false
    return refresh()
  }

  return { get el() { return el || build() }, render, open, showPerson, talk, selected: () => selected }
}

const CYBERTIPLINE = 'https://report.cybertip.org'
const STATUS = { waiting: 'Waiting to be sent', sent: 'Sent', delivered: 'Delivered', files: 'Delivered, but not all files yet. They follow while you are both online' }

export const deletePrivate = (run) =>
  dialog({
    title: 'Delete this message?',
    body: [h('p', {}, 'It disappears for both of you, on their side once their devices are online. Copies they made stay with them. This cannot be undone.')],
    action: 'Delete',
    danger: true,
    submit: run
  })
