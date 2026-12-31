// Putting the list of rooms in order by dragging. Rooms and channels go up, down and into another
// section, and a section goes by its title. With a finger, one holds it for a moment first, because
// moving right away scrolls the list.

import { h } from './dom.js'

const HOLD = 350 // ms that a finger has to stay
const SLACK = 5 // px that a press can move and still be a click
const EDGE = 32 // px from the end of the list where it starts to scroll

// `list` has a `section` with `data-group` for each section, whose title has `data-title`, and in them
// the rows with `data-room` and `data-kind`. What can be dragged has `data-movable`. The places for
// channels and for rooms without a section are the groups 'channel' and 'room', and take only those.
// `moveRoom(id, group, before)` and `moveSection(id, before)` get what is to come right after, or null.
// `isDragging` tells the caller not to draw the list again, because that would end it. `done` comes after.
export function arrange(list, { moveRoom, moveSection, done }) {
  let press = null // { el, x, y, id, timer }, before it is clear that this is no click
  let drag = null // { el, room, kind } or { el, section }, with `ghost`, `dx`, `dy`, `x` and `y`
  let target = null // { group, before }
  const line = h('div', { class: 'drop-line', hidden: true })

  const visible = (els) => [...els].filter((el) => el.offsetHeight > 0)
  const middle = (el) => {
    const { top, height } = el.getBoundingClientRect()
    return top + height / 2
  }
  // The first one below the pointer, and where a line above it goes, or one below them all.
  function between(els, y, end) {
    const next = els.find((el) => middle(el) > y)
    const edge = next ? next.getBoundingClientRect().top - 1 : end
    return { next, top: edge - list.getBoundingClientRect().top + list.scrollTop }
  }
  // Whether it would only stay where it is.
  const stays = (els, next) => {
    const at = els.indexOf(drag.el)
    return at >= 0 && (next === drag.el || next === els[at + 1])
  }

  // Where it would go, or null.
  function find({ x, y }) {
    const box = list.getBoundingClientRect()
    if (x < box.left || x > box.right || y < box.top - EDGE || y > box.bottom + EDGE) return null
    const sections = visible(list.querySelectorAll('[data-group]'))
    if (!sections.length) return null
    const bottom = (el) => el.getBoundingClientRect().bottom + 1
    if (drag.section) {
      const { next, top } = between(sections, y, bottom(sections[sections.length - 1]))
      if (stays(sections, next)) return null
      return { before: next ? next.dataset.group : null, top }
    }
    const section = sections.find((el) => bottom(el) > y) || sections[sections.length - 1]
    const { group } = section.dataset
    if (['channel', 'room'].includes(group) && group !== drag.kind) return null
    const rooms = [...section.querySelectorAll('[data-room]')]
    const { next, top } = between(rooms, y, bottom(section))
    if (stays(rooms, next)) return null
    return { group, before: next ? next.dataset.room : null, top }
  }

  function begin() {
    const { el, x, y, id } = press
    release()
    if (!el.isConnected) return // the list was drawn again
    window.addEventListener('keydown', giveUp, { capture: true })
    const { left, top, width } = el.getBoundingClientRect()
    const ghost = el.cloneNode(true)
    for (const one of [ghost, ...ghost.querySelectorAll('[id]')]) one.removeAttribute('id')
    ghost.classList.add('drag-ghost')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.style.width = width + 'px'
    const { room, kind, title } = el.dataset
    drag = { ...(room ? { el, room, kind } : { el: el.closest('[data-group]'), section: title }), ghost, dx: left - x, dy: top - y, x, y }
    getSelection().removeAllRanges()
    list.setPointerCapture(id)
    list.append(line)
    list.classList.add('arranging')
    if (kind) list.dataset.kind = kind
    drag.el.classList.add('dragged')
    list.parentElement.append(ghost)
    requestAnimationFrame(scroll)
    draw()
  }

  function draw() {
    const { ghost, x, y, dx, dy } = drag
    ghost.style.transform = `translate(${x + dx}px, ${y + dy}px)`
    target = find(drag)
    line.hidden = !target
    if (target) line.style.top = target.top + 'px'
  }

  // What is out of view comes closer while the pointer is near the end of the list.
  function scroll() {
    if (!drag) return
    const { top, bottom } = list.getBoundingClientRect()
    const by = drag.y < top + EDGE ? -6 : drag.y > bottom - EDGE ? 6 : 0
    const before = list.scrollTop
    list.scrollTop += by
    if (list.scrollTop !== before) draw()
    requestAnimationFrame(scroll)
  }

  function giveUp(e) {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    end(null)
  }

  function release() {
    if (press) clearTimeout(press.timer)
    press = null
  }

  async function end(to) {
    release()
    if (!drag) return
    const { el, room, section, ghost } = drag
    drag = target = null
    window.removeEventListener('keydown', giveUp, { capture: true })
    ghost.remove()
    line.remove()
    el.classList.remove('dragged')
    list.classList.remove('arranging')
    delete list.dataset.kind
    // Letting go is not a click on what is there.
    const stop = (e) => (e.stopPropagation(), e.preventDefault())
    window.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }))
    if (to) await (section ? moveSection(section, to.before) : moveRoom(room, to.group, to.before))
    done()
  }

  list.addEventListener('pointerdown', (e) => {
    if (drag || !e.isPrimary || e.button !== 0) return
    const el = e.target.closest('[data-movable]')
    const inside = e.target.closest('button, input, textarea')
    if (!el || (inside && inside !== el)) return
    release()
    press = { el, x: e.clientX, y: e.clientY, id: e.pointerId, byHand: e.pointerType === 'touch' }
    if (press.byHand) press.timer = setTimeout(begin, HOLD)
  })
  list.addEventListener('pointermove', (e) => {
    if (!e.buttons) release() // it was let go elsewhere
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLACK) {
      if (press.byHand) release()
      else begin()
    }
    if (!drag || !e.isPrimary) return
    Object.assign(drag, { x: e.clientX, y: e.clientY })
    draw()
  })
  list.addEventListener('pointerup', (e) => e.isPrimary && end(target))
  for (const type of ['pointercancel', 'lostpointercapture']) list.addEventListener(type, () => end(null))
  list.addEventListener('touchmove', (e) => drag && e.preventDefault(), { passive: false }) // or it would scroll
  // Holding a finger down also asks for the menu.
  list.addEventListener('contextmenu', (e) => drag && (e.preventDefault(), e.stopPropagation()), { capture: true })
  return { isDragging: () => drag !== null }
}
