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
      h('p', {}, 'You won’t see each other in any community. Your private conversation is deleted for both of you, and this can’t be undone.'),
      h('button', { type: 'button', class: 'button quiet small', onclick: getHelp }, 'Get outside help')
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
      takes && !requests && h('p', {}, 'New people can’t write to you now. That stays so until you choose here.'),
      choice('anyone', 'Anyone', 'New people send a request first.', takes && requests),
      choice('nobody', 'Nobody', 'Your conversations are hidden until you change this.', !takes)
    ].filter(Boolean),
    action: 'Save',
    submit: async (data) => {
      const on = data.get('writers') === 'anyone'
      if (on && !requests) await app.setRequests({ on })
      await app.setTakes({ on })
    }
  })
}

export const getHelp = () => dialog({ title: 'Get outside help', body: outsideHelp() })

// `app` takes requests, `messageView` makes the message list, `person` shows a picture, `preview`
// shortens a message, and `refresh` draws everything again.
// `drawPerson` fills a panel with the card about somebody, and `you` with the one about this person.
// `showMembers` opens the member list of a community.
export function createMailbox({ app, attempt, messageView, person, drawPerson, you, showMembers, preview, refresh }) {
  let el = null
  let selected = null // the person whose conversation is open
  let current = null // that conversation, without its messages
  let client = null
  let known = false // whether the open conversation was in the list

  const list = h('div', { class: 'sidebar-body' })
  const header = h('header', { class: 'room-header' })
  const panel = h('div', { class: 'chat-panel' })
  const side = h('aside', { class: 'side', hidden: true })
  let about = null // the person whose card is open, or YOU
  const me = h('button', { type: 'button', class: 'me', onclick: () => (you.reset(), showPerson(about === YOU ? null : YOU)) })
  const view = messageView(() => (selected ? { chat: selected } : null))

  // What the message list calls to read and change this conversation. It has the names that the
  // same things have in a community, see workers/main.js.
  const talk = (key) => ({
    async messages({ limit, toNew }) {
      const chat = await app.chat({ key, limit, toNew })
      if (key === selected) current = chat
      const own = chat.messages.filter((m) => m.own)
      const newest = own[own.length - 1]
      const messages = chat.messages.map((m) => ({
        ...m,
        chat: key,
        role: 'user',
        canDelete: m.own,
        carried: m.carried && { ...m.carried, chat: key },
        reply: m.reply && { ...m.reply, files: new Array(m.reply.files) },
        status: m.own && (m === newest || ['waiting', 'files'].includes(m.sent)) ? STATUS[m.sent] : null
      }))
      const known = client.chats.find((c) => c.key === key)
      const unread = known && chat.status === 'open' ? known.unread : 0
      return { messages, more: chat.more, firstNew: chat.firstNew, room: { kind: 'chat', canPost: chat.canWrite, canReact: chat.status === 'open' && chat.takes, canAttach: chat.status === 'open' && chat.takes, unread } }
    },
    send: ({ text, reply, files }) => app.chatSend({ key, text, reply, files }),
    forward: (args) => app.forward({ ...args, chat: key }),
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
        h('div', { class: 'sidebar-top chat-top' }, h('h1', {}, 'Messages')),
        list,
        me
      ),
      h('main', { class: 'conversation' }, header, view.el, panel),
      side
    )
    return el
  }

  const choose = () => attempt(chooseWriters(app, client).then(refresh))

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
    me.replaceChildren(...you.face(client.self))
    me.setAttribute('aria-expanded', String(about === YOU))
    if (about !== selected && about !== YOU && !(client.self && about === client.self.key)) about = null
    side.hidden = !about
    if (about === YOU) await you.draw(side, client, closeAbout)
    else if (about) await drawPerson(side, { key: about, isOpen: true }, closeAbout)
    else side.replaceChildren()
  }

  const findSomebody = (event) => {
    const places = client.communities.filter((c) => c.status === 'ready')
    if (places.length === 1) return showMembers(places[0].id)
    menu(event, places.map((c) => ({ label: c.community, run: () => showMembers(c.id) })))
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
        client.takes && chats.length === 0 && h('p', { class: 'empty' }, 'No messages yet.'),
        client.takes && chats.length === 0 && h('button', { type: 'button', class: 'button quiet small first-message', onclick: findSomebody }, 'Write to somebody'),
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
          status === 'blocked' ? { label: 'Unblock', run: () => block(false) } : current.canBlock ? { label: 'Block', danger: true, run: () => block(true) } : { label: 'Get outside help', run: getHelp },
          client.chats.some((c) => c.key === key) && { label: 'Delete conversation', danger: true, run: clear }
        ])
      )
    )
  }

  // What to do or to know about the conversation, above the box to write in or in its place.
  function drawPanel() {
    const parts = !client.takes ? OFF() : !current ? [] : !current.takes ? CLOSED() : PANELS[current.status]()
    panel.replaceChildren(...parts.filter(Boolean))
    panel.classList.toggle('alone', !client.takes) // in place of a conversation
    view.el.hidden = !client.takes
    panel.hidden = panel.children.length === 0
  }

  const button = (label, run, kind = '') => h('button', { type: 'button', class: 'button ' + kind, onclick: run }, label)
  const act = (promise) => attempt(promise.then(refresh))
  const OFF = () => [h('p', {}, 'Private messages are off.'), h('div', { class: 'chat-actions' }, button('Change', choose))]
  const CLOSED = () => [h('p', {}, `${current.name} doesn’t accept private messages.`)]
  const PANELS = {
    request: () => [
      h('p', {}, `${current.name} wants to message you. They aren’t told if you decline.`),
      h('div', { class: 'chat-actions' }, button('Accept', () => act(app.chatAccept({ key: selected }))), button('Decline', () => act(app.chatDecline({ key: selected })), 'quiet'), current.canBlock && button('Block', () => block(true), 'danger'))
    ],
    asked: () => [h('p', {}, current.canWrite ? `${current.name} hasn’t accepted your request.` : `${current.name} hasn’t accepted your request yet. You can write more once they do.`)],
    blocked: () => [h('p', {}, `You blocked ${current.name}.`), h('div', { class: 'chat-actions' }, button('Unblock', () => block(false), 'quiet'), button('Get outside help', getHelp, 'quiet'))],
    none: () => [h('p', {}, current.canWrite ? 'Your first message is a request.' : current.apart ? 'You can’t message this person.' : 'You can only write first to people in your communities.')],
    open: () => [!current.hasKeeper && h('p', {}, 'New messages arrive when you are both online.')]
  }

  function block(on) {
    return act(blockPerson(app, current, on))
  }

  function clear() {
    const { key, name } = current
    return dialog({
      title: `Delete your conversation with ${name}?`,
      body: [
        h('p', {}, 'It’s erased from all your devices. This can’t be undone.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'both' }), `Also delete what I wrote from ${name}’s devices`)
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

  return { get el() { return el || build() }, arrive: view.arrive, compose: view.compose, render, open, showPerson, talk, selected: () => selected }
}

const YOU = 'you' // no key looks like this
const CYBERTIPLINE = 'https://report.cybertip.org'
const STATUS = { waiting: 'Waiting to be sent', sent: 'Sent', delivered: 'Delivered', files: 'Delivered, but not all files yet. They follow while you are both online' }

export const deletePrivate = (run) =>
  dialog({
    title: 'Delete this message?',
    body: [h('p', {}, 'It’s erased for both of you. This can’t be undone.')],
    action: 'Delete',
    danger: true,
    submit: run
  })
