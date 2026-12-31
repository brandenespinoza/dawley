// Putting the list of rooms in order by dragging. Rooms and channels go up, down and into another
// section, and a section goes by its title. On a keyboard, Alt and the arrow up or down move what has the
// focus by one step.

import { h } from './dom.js'

// `list` has a `section` with `data-group` for each section, whose title has `data-title`, and in them
// the rows with `data-room` and `data-kind`. What can be dragged is `draggable`. The places for channels
// and for rooms without a section are the groups 'channel' and 'room', and take only those.
// `moveRoom(id, group, before)` and `moveSection(id, before)` get what is to come right after, or null.
// `isDragging` tells the caller not to draw the list again, because that would end it. `done` comes after.
export function arrange(list, { moveRoom, moveSection, done }) {
  let drag = null // { el, room, kind } or { el, section }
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
  function find(e) {
    const sections = visible(list.querySelectorAll('[data-group]'))
    if (!sections.length) return null
    const bottom = (el) => el.getBoundingClientRect().bottom + 1
    if (drag.section) {
      const { next, top } = between(sections, e.clientY, bottom(sections[sections.length - 1]))
      if (stays(sections, next)) return null
      return { before: next ? next.dataset.group : null, top }
    }
    const section = sections.find((el) => bottom(el) > e.clientY) || sections[sections.length - 1]
    const { group } = section.dataset
    if (['channel', 'room'].includes(group) && group !== drag.kind) return null
    const rooms = [...section.querySelectorAll('[data-room]')]
    const { next, top } = between(rooms, e.clientY, bottom(section))
    if (stays(rooms, next)) return null
    return { group, before: next ? next.dataset.room : null, top }
  }

  function end() {
    if (!drag) return
    drag = target = null
    line.remove()
    list.classList.remove('arranging')
    delete list.dataset.kind
    done()
  }

  list.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-room], [data-title]')
    if (!el) return
    if (el.querySelector('form.editing')) return e.preventDefault() // selecting text there is not dragging
    drag = el.dataset.room ? { el, room: el.dataset.room, kind: el.dataset.kind } : { el: el.closest('[data-group]'), section: el.dataset.title }
    e.dataTransfer.effectAllowed = 'move'
    // Changing the list right away would end it.
    setTimeout(() => {
      if (!drag) return
      line.hidden = !target
      list.append(line)
      list.classList.add('arranging')
      if (drag.kind) list.dataset.kind = drag.kind
    })
  })
  list.addEventListener('dragover', (e) => {
    if (!drag) return
    e.stopPropagation() // the page takes any drop, to keep files from replacing it
    target = find(e)
    line.hidden = !target
    if (!target) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    line.style.top = target.top + 'px'
  })
  list.addEventListener('dragleave', (e) => {
    if (list.contains(e.relatedTarget)) return
    line.hidden = true
    target = null
  })
  list.addEventListener('drop', (e) => {
    if (!drag || !target) return
    e.preventDefault()
    const { group, before } = target
    if (drag.section) moveSection(drag.section, before)
    else moveRoom(drag.room, group, before)
  })
  list.addEventListener('dragend', end)

  // One step up or down. A room at the edge of its section goes on into the next one that takes it.
  async function step(el, up) {
    const sections = [...list.querySelectorAll('[data-group]')]
    const section = el.closest('[data-group]')
    const next = (els, one) => els[els.indexOf(one) + (up ? -1 : 2)]
    const isAtEdge = (els, one) => one === els.at(up ? 0 : -1)
    const { room, kind, title } = el.dataset
    if (!room) {
      const shown = visible(sections)
      if (!isAtEdge(shown, section)) await moveSection(title, next(shown, section)?.dataset.group || null)
      return
    }
    const roomsOf = (group) => [...group.querySelectorAll('[data-room]')]
    const rooms = roomsOf(section)
    if (!isAtEdge(rooms, el)) return moveRoom(room, section.dataset.group, next(rooms, el)?.dataset.room || null)
    const at = sections.indexOf(section)
    const others = up ? sections.slice(0, at).reverse() : sections.slice(at + 1)
    const to = others.find(({ dataset: { group } }) => group === kind || !['channel', 'room'].includes(group))
    if (to) await moveRoom(room, to.dataset.group, up ? null : roomsOf(to)[0]?.dataset.room || null)
  }

  let stepping = false
  list.addEventListener('keydown', async (e) => {
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key) || e.target.matches('input, textarea')) return
    const el = e.target.closest('[data-room], [data-title]')
    if (!el || !el.draggable) return
    e.preventDefault()
    if (stepping) return
    stepping = true
    try {
      await step(el, e.key === 'ArrowUp')
    } finally {
      stepping = false
    }
  })
  return { isDragging: () => drag !== null }
}
