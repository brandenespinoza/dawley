// Home, behind the rat at the top left: what is new and what waits for this person, in all their
// communities and in private. It only shows what the other screens show too, and leads there.

import { h, icon, badge, bytes, when } from './dom.js'
import { isQuiet } from './mute.js'
import { logo } from './logo.js'

const ALL = 'all'
const PRIVATE = 'private'
const NEWS = 6 // how many channels to show the last post of, besides those with new ones
const RECENT = 4
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// `go` opens things: chat(key), room(community, id), message(community, message), reports(community) and
// community(id). `counts` says how much is new in a community and in private, as { loud, quiet }. `person` and `emblem`
// draw faces, `drawPerson` fills a panel with the card about somebody.
export function createHome({ app, attempt, go, counts, person, emblem, drawPerson, preview, storageBar, updateButton, refresh }) {
  let client = null
  let filter = ALL // or PRIVATE, or the id of a community
  let about = false // whether the card about this person is open

  const list = h('div', { class: 'sidebar-body home-list' })
  const update = updateButton({ class: 'update-notice', hidden: true })
  const store = h('section', { class: 'home-store' })
  const me = h('button', { type: 'button', class: 'me', onclick: () => ((about = !about), refresh()) })
  const header = h('header', { class: 'room-header' })
  const body = h('div', { class: 'home-body', tabIndex: 0, role: 'region', 'aria-label': 'What is new' })
  const side = h('aside', { class: 'side', hidden: true })
  const el = h(
    'div',
    { class: 'layout' },
    h('nav', { class: 'sidebar', 'aria-label': 'Home' }, h('div', { class: 'sidebar-top chat-top' }, h('h1', {}, 'Home')), list, update, store, me),
    h('main', { class: 'conversation' }, header, body),
    side
  )

  const ready = () => client.communities.filter((c) => c.status === 'ready')

  async function render(next, { version }) {
    client = next
    const communities = ready()
    if (filter === PRIVATE && !client.takes) filter = ALL
    if (filter !== ALL && filter !== PRIVATE && !communities.some((c) => c.id === filter)) filter = ALL
    update.hidden = !version
    drawList(communities)
    drawStore(communities.filter((c) => fits(c.id)))
    if (client.self) draw(me, [client.self, client.bio], () => [person(client.self.name, client.self.key), h('span', { class: 'me-text' }, h('strong', {}, client.self.name), h('small', {}, 'Your profile'))])
    drawMain(collect(communities))
    side.hidden = !about || !client.self
    if (side.hidden) side.replaceChildren()
    else await drawPerson(side, { key: client.self.key }, () => ((about = false), refresh()))
  }

  // Leaves an element alone while what it shows is the same, and keeps the keyboard focus in it.
  function draw(box, shown, make) {
    const drawn = JSON.stringify(shown)
    if (box.dataset.drawn === drawn) return
    box.dataset.drawn = drawn
    const focused = box.contains(document.activeElement) && document.activeElement.dataset.place
    box.replaceChildren(...make().filter(Boolean))
    const again = focused && [...box.querySelectorAll('[data-place]')].find((e) => e.dataset.place === focused)
    if (again) again.focus({ preventScroll: true })
  }

  const place = (button, id) => ((button.dataset.place = id), button)
  const fits = (id) => filter === ALL || filter === id
  const pick = (id) => ((filter = id), (body.scrollTop = 0), refresh())

  function drawList(communities) {
    draw(list, [filter, client.takes, client.chats.length, counts(null), communities.map((c) => [c.id, c.key, c.community, c.icon, counts(c)])], () => {
      const row = (id, name, picture, count) =>
        place(h('button', { type: 'button', class: 'row room-row' + (filter === id ? ' current' : '') + (count.loud ? ' new' : ''), 'aria-current': filter === id ? 'true' : null, onclick: () => pick(id) }, picture, h('strong', {}, name), badge(count.loud || count.quiet, !count.loud)), id)
      return [
        row(ALL, 'Everything', icon('list'), { loud: 0, quiet: 0 }),
        client.takes && row(PRIVATE, 'Private messages', icon('chat'), counts(null)),
        communities.length > 0 && h('div', { class: 'section-title' }, h('h2', {}, 'Communities')),
        ...communities.map((c) => row(c.id, c.community, emblem(c, c.community), counts(c)))
      ]
    })
  }

  // The space for files is set for each community, so this adds it up. Without a limit, it is what the
  // disk has left.
  function drawStore(communities) {
    store.hidden = communities.length === 0
    const sum = { used: 0, mine: 0, room: 0 }
    let disk = 0
    for (const { copies } of communities) {
      sum.used += copies.used
      sum.mine += copies.mine
      if (copies.max === null) disk = Math.max(disk, copies.room)
      else sum.room += Math.max(0, copies.max - copies.used)
    }
    sum.room += disk
    draw(store, sum, () => {
      const bar = storageBar(sum)
      bar.show(null)
      return [h('h2', {}, 'Files on this computer'), bar.el]
    })
  }

  // Everything that Home shows, without drawing it.
  function collect(communities) {
    const shown = communities.filter((c) => fits(c.id))
    // What is muted stays out, except for a muted community that was picked in the list.
    const isOut = (c, id) => {
      const room = c.rooms.find((r) => r.id === id)
      return !!room && isQuiet(filter === c.id ? {} : c, room)
    }
    const chats = fits(PRIVATE) ? client.chats.filter((c) => !c.mute) : []
    const waiting = [
      ...chats.filter((c) => c.status === 'request').map((c) => ({ kind: 'request', id: c.key, name: c.name, shared: c.shared })),
      // Also from muted places.
      ...shown.flatMap((c) => c.mentions.map((m) => ({ kind: 'mention', in: c.id, community: c.community, where: (c.rooms.find((r) => r.id === m.room) || {}).name, ...m }))).sort((a, b) => a.ts - b.ts),
      ...shown.flatMap((c) => (c.reports && c.reports.length ? [{ kind: 'reports', id: c.id, community: c.community, names: [...new Set(c.reports.flatMap((r) => r.by.map((p) => p.name)))], count: c.reports.length }] : [])),
      ...shown.flatMap((c) => c.openPolls.filter((p) => !isOut(c, p.room)).map((p) => ({ kind: 'poll', in: c.id, community: c.community, where: (c.rooms.find((r) => r.id === p.room) || {}).name, ...p }))).sort((a, b) => (a.closes || Infinity) - (b.closes || Infinity) || b.ts - a.ts)
    ]
    const rooms = shown.flatMap((c) => c.rooms.filter((r) => r.last && !isOut(c, r.id)).map((r) => ({ in: c.id, community: c.community, id: r.id, kind: r.kind, name: r.name, last: r.last, unread: r.unread })))
    const open = chats.filter((c) => c.status === 'open' && c.last).map((c) => ({ in: PRIVATE, id: c.key, kind: 'chat', name: c.name, last: c.last, unread: c.unread }))
    const all = [...rooms, ...open].sort((a, b) => b.last.ts - a.last.ts)
    const talk = all.filter((r) => r.kind !== 'channel')
    const channels = all.filter((r) => r.kind === 'channel')
    const fresh = all.filter((r) => r.unread)
    const calm = !waiting.length && !fresh.length
    const muted = shown.some((c) => c.rooms.some((r) => r.unread && isOut(c, r.id))) || (fits(PRIVATE) && client.chats.some((c) => c.mute && c.unread))
    return {
      waiting,
      fresh,
      calm,
      muted, // whether something new was left out
      rows: calm ? talk.slice(0, RECENT) : talk.filter((r) => r.unread),
      news: channels.filter((r, i) => r.unread || i < NEWS)
    }
  }

  const markAllRead = (fresh, waiting) =>
    attempt(
      app
        .markAllRead({
          rooms: fresh.filter((r) => r.in !== PRIVATE).map((r) => ({ community: r.in, room: r.id, id: r.last.id })),
          mentions: waiting.filter((w) => w.kind === 'mention').map((m) => ({ community: m.in, id: m.id })),
          chats: fresh.filter((r) => r.in === PRIVATE).map((r) => ({ key: r.id, id: r.last.id }))
        })
        .then(refresh)
    )

  function drawMain(all) {
    const { waiting, fresh, calm, muted, rows, news } = all
    const community = ready().find((c) => c.id === filter)
    const title = community ? community.community : filter === PRIVATE ? 'Private messages' : 'Everything'
    const icons = ready().map((c) => [c.id, c.icon])
    const faces = client.chats.map((c) => c.picture)
    draw(header, [title, filter, fresh, waiting], () => {
      const count = fresh.reduce((n, r) => n + r.unread, 0)
      const canMark = count > 0 || waiting.some((w) => w.kind === 'mention')
      return [
        h('div', { class: 'room-title' }, h('h1', {}, title), h('p', {}, count ? `${plural(count, 'new message')} in ${plural(fresh.length, 'place')}` : 'No new messages')),
        community && place(h('button', { type: 'button', class: 'button quiet small', onclick: () => attempt(go.community(filter)) }, 'Open community'), 'open'),
        canMark && place(h('button', { type: 'button', class: 'button quiet small', onclick: () => markAllRead(fresh, waiting) }, 'Mark all as read'), 'mark')
      ]
    })
    // The date, because what was said today is shown with its time.
    draw(body, [filter, all, icons, faces, new Date().toDateString()], () => [
      calm && h('div', { class: 'done' }, logo(), h('strong', {}, 'You’re all caught up'), h('p', {}, filter === ALL ? 'Nothing is waiting for you, in your communities or in private.' : 'Nothing is waiting for you here.'), muted && h('p', {}, 'New messages in muted places are not shown here.')),
      waiting.length > 0 && h('h2', {}, 'Waiting for you'),
      waiting.length > 0 && h('div', { class: 'home-cards' }, waiting.map(card)),
      rows.length > 0 && h('h2', {}, calm ? 'Recent conversations' : 'New messages'),
      ...rows.map(row),
      news.length > 0 && h('h2', {}, 'Latest announcements'),
      news.length > 0 && h('div', { class: 'home-cards' }, news.map(announcement))
    ])
  }

  const emblemOf = (id) => {
    const c = client.communities.find((o) => o.id === id)
    const el = emblem(c, c.community)
    el.classList.add('square')
    return el
  }

  function card(w) {
    const { face, title, where, text, action, run } = CARDS[w.kind](w)
    return h(
      'article',
      { class: 'home-card' },
      h('div', { class: 'head' }, face, h('span', { class: 'head-text' }, h('strong', {}, title), h('small', {}, where))),
      h('p', {}, text),
      place(h('button', { type: 'button', class: 'button quiet small', onclick: () => attempt(run()) }, action), w.kind + w.id)
    )
  }

  const CARDS = {
    request: ({ id, name, shared }) => ({
      face: person(name, id),
      title: name,
      where: shared.length ? 'Also in ' + shared.join(', ') : 'Not in any of your communities',
      text: 'Wants to message you.',
      action: 'Read request',
      run: () => go.chat(id)
    }),
    mention: (m) => ({
      face: person(m.name, m.from),
      title: `${m.name} mentioned you`,
      where: [m.where, m.community, when(m.ts)].filter(Boolean).join(', '),
      text: preview(m),
      action: 'Show message',
      run: () => go.message(m.in, m)
    }),
    // What was reported stays out of it: nobody should have to see it unprepared.
    reports: ({ id, community, names, count }) => ({
      face: h('span', { class: 'avatar flag-face' }, icon('flag')),
      title: plural(count, 'reported message'),
      where: community,
      text: `Reported by ${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others` : names.join(', ')}.`,
      action: 'Review',
      run: () => go.reports(id)
    }),
    poll: (poll) => ({
      face: emblemOf(poll.in),
      title: poll.closes ? `Poll ends ${endOf(poll.closes)}` : `Poll by ${poll.name}`,
      where: [poll.where, poll.community].filter(Boolean).join(', '),
      text: poll.question,
      action: 'Vote',
      run: () => go.message(poll.in, poll)
    })
  }

  const openRow = (r) => attempt(r.in === PRIVATE ? go.chat(r.id) : go.room(r.in, r.id))
  const said = ({ kind, last }) => (last.own ? 'You: ' : kind === 'chat' ? '' : last.name + ': ') + preview(last)

  const row = (r) =>
    place(
      h(
        'button',
        { type: 'button', class: 'row chat-row home-row' + (r.unread ? '' : ' read'), onclick: () => openRow(r) },
        r.in === PRIVATE ? person(r.name, r.id) : emblemOf(r.in),
        h(
          'span',
          { class: 'chat-row-text' },
          h('span', { class: 'row-top' }, h('strong', {}, r.name, r.community && h('span', { class: 'where' }, ' ' + r.community)), h('time', {}, when(r.last.ts))),
          h('span', { class: 'row-bottom' }, h('span', { class: 'row-preview' }, said(r)), badge(r.unread))
        )
      ),
      r.in + r.id
    )

  const announcement = (r) =>
    place(
      h(
        'button',
        { type: 'button', class: 'home-card', onclick: () => openRow(r) },
        h('span', { class: 'head' }, emblemOf(r.in), h('span', { class: 'head-text' }, h('strong', {}, r.name), h('small', {}, `${r.community} · ${when(r.last.ts)}`)), badge(r.unread)),
        h('span', { class: 'said' }, preview(r.last))
      ),
      r.in + r.id
    )

  // Starts over with everything, for a press on the rat.
  function reset() {
    filter = ALL
    about = false
    body.scrollTop = 0
  }

  return { el, render, reset }
}

function endOf(ts) {
  const [end, now] = [new Date(ts), new Date()]
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((day(end) - day(now)) / 86400000)
  if (days <= 0) return 'today at ' + end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return days === 1 ? 'tomorrow' : end.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
