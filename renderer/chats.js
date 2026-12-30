// The screen with private messages: the list of conversations, and the one that is open.

import { h, iconButton, badge, dialog, menu, when } from './dom.js'
import { muteButton, muteItems, muteMark } from './mute.js'

// Blocks somebody's private messages after asking, or lets them through again.
export async function blockPerson(app, { key, name }, on) {
  if (!on) return app.chatBlock({ key, on })
  return dialog({
    title: `Block ${name}?`,
    body: [h('p', {}, 'Nothing they write to you reaches you, and what they write while blocked does not arrive later either. They are not told. They still see you in communities you are both in.')],
    action: 'Block',
    danger: true,
    submit: () => app.chatBlock({ key, on })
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
      return { messages, more: chat.more, room: { kind: 'chat', canPost: chat.canWrite, canReact: chat.status === 'open', canAttach: chat.status === 'open', unread } }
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

  const settingsMenu = (event) =>
    menu(event, [
      {
        label: client.requests ? 'Turn off message requests' : 'Allow message requests',
        run: () => (client.requests ? turnOff() : attempt(app.setRequests({ on: true }).then(refresh)))
      }
    ])

  const turnOff = () =>
    dialog({
      title: 'Turn off message requests?',
      body: [h('p', {}, 'People in your communities can no longer ask to message you. They are not told. Conversations you already have go on, and you can still write to others first.')],
      action: 'Turn off',
      submit: () => app.setRequests({ on: false })
    })

  async function render(next) {
    client = next
    const isListed = () => client.chats.some((c) => c.key === selected)
    if (known && !isListed()) selected = null // it was deleted, perhaps on another device
    if (!selected) selected = (client.chats.find((c) => c.status !== 'blocked') || { key: null }).key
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
    const drawn = JSON.stringify([selected, chats, client.requests])
    if (list.dataset.drawn === drawn) return
    list.dataset.drawn = drawn
    const focused = document.activeElement && document.activeElement.dataset.chat
    list.replaceChildren(
      ...[
        section('Requests', chats.filter((c) => c.status === 'request')),
        section('Conversations', chats.filter((c) => ['open', 'asked'].includes(c.status))),
        section('Blocked', chats.filter((c) => c.status === 'blocked')),
        chats.length === 0 && h('p', { class: 'empty' }, 'To write to somebody, open the member list of a community and choose Message.'),
        !client.requests && h('p', { class: 'empty' }, 'Message requests are turned off.')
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
          status === 'blocked' ? { label: 'Unblock', run: () => block(false) } : { label: 'Block', danger: true, run: () => block(true) },
          status !== 'none' && { label: 'Report', danger: true, run: report },
          client.chats.some((c) => c.key === key) && { label: 'Delete conversation', danger: true, run: clear }
        ])
      )
    )
  }

  // What to do or to know about the conversation, above the box to write in or in its place.
  function drawPanel() {
    const parts = current ? PANELS[current.status]() : []
    panel.replaceChildren(...parts.filter(Boolean))
    panel.hidden = panel.children.length === 0
  }

  const button = (label, run, kind = '') => h('button', { type: 'button', class: 'button ' + kind, onclick: run }, label)
  const act = (promise) => attempt(promise.then(refresh))
  const PANELS = {
    request: () => [
      h('p', {}, `${current.name} wants to message you. They are told if you accept, but not if you decline.`),
      h('div', { class: 'chat-actions' }, button('Accept', () => act(app.chatAccept({ key: selected }))), button('Decline', () => act(app.chatDecline({ key: selected })), 'quiet'), button('Block', () => block(true), 'danger'), button('Report', report, 'danger'))
    ],
    asked: () => [h('p', {}, current.canWrite ? `${current.name} has not accepted your request. You can send another message.` : `${current.name} has not accepted your request yet. You can write more once they do.`)],
    blocked: () => [h('p', {}, `You blocked ${current.name}. Nothing they write reaches you, and they are not told.`), h('div', { class: 'chat-actions' }, button('Unblock', () => block(false), 'quiet'), button('Report', report, 'quiet'))],
    none: () => [h('p', {}, current.canWrite ? `Your first message is a request. You can write more once ${current.name} accepts.` : 'You can only write first to people in your communities.')],
    open: () => [!current.hasKeeper && h('p', {}, 'New messages arrive when you are both online.')]
  }

  function block(on) {
    return act(blockPerson(app, current, on))
  }

  // Nobody can look into private messages, so this can only block, and say who else can help.
  function report() {
    const { name, status } = current
    const key = selected
    const isBlocked = status === 'blocked'
    return dialog({
      title: `Report ${name}?`,
      body: [
        h('p', {}, 'Private messages are only between the two of you. Nobody else can read them, so no mod or admin can step in.'),
        !isBlocked && h('p', {}, `This blocks ${name}. They are not told. The conversation stays here under Blocked.`),
        h('p', {}, 'If this is about sexual images of a child, or a child is being abused or exploited, report it to the CyberTipline of the National Center for Missing & Exploited Children in the United States. Do not copy or pass on the images.'),
        h('p', {}, 'If someone is in danger right now, call the police.')
      ].filter(Boolean),
      action: isBlocked ? 'Continue' : 'Block and continue',
      danger: !isBlocked,
      submit: () => (isBlocked ? true : app.chatBlock({ key, on: true }))
    }).then(async (done) => {
      await refresh()
      if (!done) return
      await dialog({
        title: isBlocked ? 'Report to the CyberTipline' : `${name} is blocked`,
        body: [
          h('p', {}, 'If a child is involved, report what happened on the CyberTipline’s website. It opens in your browser. The app sends nothing there.'),
          h('a', { class: 'button', href: CYBERTIPLINE, target: '_blank', rel: 'noreferrer' }, 'Open report.cybertip.org')
        ]
      })
    })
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
