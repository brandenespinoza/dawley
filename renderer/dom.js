// Small helpers for building the page. Everything other members write reaches the page as text
// nodes or properties, never as HTML.

// What the parts of Dawley are in Basecoat (https://basecoatui.com): its classes and variants.
const COMPONENTS = {
  button: { class: 'btn' },
  quiet: { variant: 'outline' },
  danger: { variant: 'destructive' },
  small: { size: 'sm' },
  'icon-button': { class: 'btn', variant: 'ghost', size: 'icon-sm' },
  role: { class: 'badge', variant: 'secondary' },
  unread: { class: 'badge' }
}
const FIELDS = { INPUT: 'input', TEXTAREA: 'textarea', SELECT: 'select' }

function dress(el) {
  for (const name of [...el.classList]) {
    const { class: component, ...data } = COMPONENTS[name] || {}
    if (component) el.classList.add(component)
    if (component || el.classList.contains('button')) Object.assign(el.dataset, data)
  }
  if (FIELDS[el.tagName] && !['range', 'file', 'hidden'].includes(el.type)) el.classList.add(FIELDS[el.tagName])
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value)
    else if (name === 'class') el.className = value
    else if (name in el && name !== 'list') el[name] = value
    else el.setAttribute(name, value === true ? '' : value)
  }
  dress(el)
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false))
  return el
}

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  down: 'M7 10l5 5 5-5',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 11v5.5M12 7.5v.1',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  pencil: 'M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19zM14 6.5l3.5 3.5',
  camera: 'M4 8h3.5l1.5-3h6l1.5 3H20v11H4zM12 16.5a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6Z',
  letter: 'M4 5.5h16v13H4zM4.5 6.5l7.5 6.5 7.5-6.5',
  block: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM6 6l12 12',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  room: 'M9 4 7 20M17 4l-2 16M4.5 9h16M3.5 15h16',
  channel: 'M4 10v4h3l9 4V6l-9 4zM19.5 9.5a3.5 3.5 0 0 1 0 5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  clip: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7',
  send: 'M12 19V5M6 11l6-6 6 6',
  reply: 'M10 7L4 12l6 5M4 12h9a7 7 0 0 1 7 7',
  forward: 'M14 7l6 5-6 5M20 12h-9a7 7 0 0 0-7 7',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  pin: 'M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7',
  flag: 'M6 21V4M6 5h11l-2.5 4L17 13H6',
  play: 'M8 5l11 7-11 7z',
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4',
  chat: 'M4 5h16v11H9l-5 4z',
  list: 'M4 6h16M4 12h16M4 18h10',
  poll: 'M5 20V11M12 20V4M19 20v-6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  device: 'M5 5h14v10H5zM2 19h20',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M18.4 5.6l-1.1 1.1M6.7 17.3l-1.1 1.1',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2.2 2.2 0 0 0 4 0',
  'bell-off': 'M6 9.5V16.5L4.5 18H17M8.5 6.1A6 6 0 0 1 18 11v3.5M10 20.5a2.2 2.2 0 0 0 4 0M4 4l16 16',
  at: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM15.5 8.5v5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.5 6.9',
  timer: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM12 9v4l2.5 2M9.5 2h5'
}

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  if (name === 'more') svg.setAttribute('class', 'dots')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  return svg
}

export const iconButton = (name, label, onclick, props = {}) =>
  h('button', { type: 'button', class: 'icon-button', title: label, 'aria-label': label, onclick, ...props }, icon(name))

// How many messages are new. It is gray for what is muted.
export const badge = (n, quiet = false) => n > 0 && h('span', { class: quiet ? 'unread quiet' : 'unread', 'aria-label': `${n} unread` }, n > 98 ? '99+' : n)

const TOKENS =
  /```([\s\S]+?)```|`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|~~([^\n]+?)~~|(https?:\/\/[^\s<>"]+)/g

const trimLink = (url) => url.replace(/[.,;:!?)\]]+$/, '')

// The links in a text that `rich` makes clickable, in their order.
export function links(text) {
  return [...text.matchAll(TOKENS)].flatMap((m) => {
    const inner = m[3] || m[4] || m[5]
    return inner ? links(inner) : m[6] ? [trimLink(m[6])] : []
  })
}

// Turns **bold**, __italic__, ~~struck~~, `code`, ```blocks``` and links into elements. `tags` does the
// same for the tags in the rest of the text, see mentions.js.
export function rich(text, tags = (piece) => [piece]) {
  const out = []
  let at = 0
  for (const m of text.matchAll(TOKENS)) {
    if (m.index > at) out.push(...tags(text.slice(at, m.index)))
    at = m.index + m[0].length
    if (m[1]) out.push(h('pre', {}, m[1].replace(/^\n/, '')))
    else if (m[2]) out.push(h('code', {}, m[2]))
    else if (m[3]) out.push(h('strong', {}, rich(m[3], tags)))
    else if (m[4]) out.push(h('em', {}, rich(m[4], tags)))
    else if (m[5]) out.push(h('s', {}, rich(m[5], tags)))
    else {
      const url = trimLink(m[6])
      out.push(h('a', { href: url, target: '_blank', rel: 'noreferrer' }, url), m[6].slice(url.length))
    }
  }
  if (at < text.length) out.push(...tags(text.slice(at)))
  return out
}

// The same text without its formatting marks, for places too short to show formatting.
export function plain(text) {
  return text.replace(TOKENS, (all, block, code, bold, italic, struck) => {
    if (block) return ` ${block} `
    return code || (bold || italic || struck ? plain(bold || italic || struck) : all)
  })
}

// A modal form. Resolves once `submit` succeeds, or with null when the person cancels.
export function dialog({ title, body = [], action, danger = false, submit }) {
  return new Promise((resolve) => {
    let result = null
    const error = h('p', { class: 'form-error', role: 'alert' })
    const button = action && h('button', { class: danger ? 'button danger' : 'button' }, action)
    const form = h(
      'form',
      {
        async onsubmit(event) {
          event.preventDefault()
          button.disabled = true
          error.textContent = ''
          try {
            result = (await submit(new FormData(form))) ?? true
            el.close()
          } catch (err) {
            error.textContent = err.message
            button.disabled = false
          }
        }
      },
      h('h2', {}, title),
      body.length > 0 && h('div', { class: 'dialog-body' }, body),
      error,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'button quiet', onclick: () => el.close() }, action ? 'Cancel' : 'Close'),
        button
      )
    )
    const el = h('dialog', { 'aria-label': title, onclose: () => (el.remove(), resolve(result)) }, form)
    document.body.append(el)
    el.showModal()
  })
}

export const field = (label, props) => {
  const { multiline, ...rest } = props
  return h('label', { class: 'field' }, h('span', {}, label), h(multiline ? 'textarea' : 'input', rest))
}

let openMenu = null
export function closeMenu() {
  if (openMenu) openMenu.remove()
  openMenu = null
}

// An item either runs something, or has `items` of its own that take the place of the first ones. For a
// choice, `on` says whether it is the one that counts now.
export function menu(event, items) {
  event.preventDefault()
  event.stopPropagation()
  closeMenu()
  const from = document.activeElement
  const el = h(
    'div',
    {
      class: 'menu',
      role: 'menu',
      onkeydown(e) {
        const all = [...el.children]
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (step) {
          e.preventDefault()
          all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus()
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          closeMenu()
          if (from) from.focus()
        }
      }
    },
  )
  document.body.append(el)
  openMenu = el
  const rect = event.currentTarget.getBoundingClientRect()
  const pointer = event.type === 'contextmenu'
  const more = (e, choices) => {
    e.stopPropagation() // a click closes the menu
    draw(choices)
  }
  function draw(list) {
    el.replaceChildren(
      ...list.filter(Boolean).map(({ label, run, danger, on, items: choices }) =>
        h('button', { type: 'button', role: on === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': on === undefined ? null : String(on), 'aria-haspopup': choices && 'menu', class: danger ? 'danger-text' : '', onclick: (e) => (choices ? more(e, choices) : (closeMenu(), run())) }, label, choices && icon('next'), on && icon('check'))
      )
    )
    const x = pointer ? event.clientX : rect.right - el.offsetWidth
    const y = pointer ? event.clientY : rect.bottom + 4
    el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) + 'px'
    if (el.firstChild) el.firstChild.focus()
  }
  draw(items)
}
document.addEventListener('click', closeMenu)

let toastTimer = null
export function toast(text) {
  const el = document.getElementById('toast')
  el.textContent = text
  el.classList.add('visible')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('visible'), 5000)
}

export function when(ts) {
  const d = new Date(ts)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return time(ts)
  const sameYear = d.getFullYear() === today.getFullYear()
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
}
export const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function bytes(n) {
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB'
  if (n < 1000 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  return (n / 1024 / 1024 / 1024).toFixed(1).replace('.0', '') + ' GB'
}
