// Putting the list of rooms and channels in order by dragging. The row goes up and down with the pointer
// and the others make way, so the list always looks the way it will be. With a finger, one holds it for
// a moment first, because moving right away scrolls the list.

const HOLD = 350 // ms that a finger has to stay
const SLACK = 5 // px that a press can move and still be a click
const EDGE = 32 // px from the end of the list where it starts to scroll
const SETTLE = 120 // ms that the row takes to its place

// `list` has the rows with `data-room`, all of the same height. Those that can be dragged have
// `data-movable`. `move(id, before)` gets what comes right after, or null, and `done` is called last.
// `isBusy` tells the caller not to draw the list again, because that would end it.
export function arrange(list, { move, done }) {
  let press = null // { el, y, id, timer }, before it is clear that this is no click
  let drag = null // { el, others, from, to, step, by, y } and where it began
  let missed = false // whether it was to be drawn again meanwhile

  function watch(on) {
    const change = on ? window.addEventListener : window.removeEventListener
    change('pointermove', moved)
    change('pointerup', up)
    change('pointercancel', cancel)
    change('keydown', giveUp, { capture: true })
  }

  function begin() {
    const { el, id, y } = press
    clearTimeout(press.timer)
    press = null
    const rows = [...list.querySelectorAll('[data-room]')]
    const from = rows.indexOf(el)
    const step = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : 0
    if (from < 0 || !step) return stop()
    drag = { el, others: rows.filter((row) => row !== el), from, to: from, step, by: 0, y, startY: y, startTop: list.scrollTop }
    getSelection().removeAllRanges()
    list.setPointerCapture(id)
    list.classList.add('arranging')
    el.classList.add('dragged')
    requestAnimationFrame(scroll)
  }

  function draw() {
    const { el, others, from, step } = drag
    const by = drag.y - drag.startY + list.scrollTop - drag.startTop
    drag.by = Math.min(Math.max(by, -from * step), (others.length - from) * step)
    drag.to = from + Math.round(drag.by / step)
    el.style.transform = `translateY(${drag.by}px)`
    others.forEach((row, i) => {
      const way = i >= from && i < drag.to ? -step : i < from && i >= drag.to ? step : 0
      row.style.transform = way ? `translateY(${way}px)` : ''
    })
  }

  // What is out of view comes closer while the pointer is near the end of the list.
  function scroll() {
    if (!drag || drag.over) return
    const { top, bottom } = list.getBoundingClientRect()
    const before = list.scrollTop
    list.scrollTop += drag.y < top + EDGE ? -6 : drag.y > bottom - EDGE ? 6 : 0
    if (list.scrollTop !== before) draw()
    requestAnimationFrame(scroll)
  }

  // Lets go of it, where it is now or, with `back`, where it was.
  async function end(back) {
    const { el, others, from, step, by } = drag
    const to = back ? from : drag.to
    drag.over = true
    watch(false)
    // Letting go is not a click on what is there.
    const ignore = (e) => (e.stopPropagation(), e.preventDefault())
    window.addEventListener('click', ignore, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', ignore, { capture: true }))
    list.classList.remove('arranging')
    for (const row of [el, ...others]) row.removeAttribute('style')
    const next = others[to] || null
    if (next) next.before(el)
    else others[others.length - 1].after(el)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const settled = el.animate([{ transform: `translateY(${by - (to - from) * step}px)` }, { transform: 'none' }], still ? 0 : SETTLE).finished
    await Promise.all([to !== from && move(el.dataset.room, next && next.dataset.room), settled.catch(() => {})])
    el.classList.remove('dragged')
    drag = null
    missed = false
    done()
  }

  // It was a click, or a finger that scrolls.
  function stop() {
    if (press) clearTimeout(press.timer)
    press = null
    watch(false)
    if (missed) done()
    missed = false
  }

  function moved(e) {
    if (press && e.pointerId === press.id) {
      if (!e.buttons) return stop() // it was let go elsewhere
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= SLACK) return
      if (press.byHand) return stop()
      begin()
    }
    if (!drag || !e.isPrimary) return
    drag.y = e.clientY
    draw()
  }
  const up = (e) => e.isPrimary && (drag ? end(false) : stop())
  const cancel = (e) => e.isPrimary && (drag ? end(true) : stop())
  function giveUp(e) {
    if (e.key !== 'Escape' || !drag) return
    e.stopPropagation()
    end(true)
  }

  list.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-movable]')
    if (press || drag || !el || !e.isPrimary || e.button !== 0) return
    press = { el, x: e.clientX, y: e.clientY, id: e.pointerId, byHand: e.pointerType === 'touch' }
    if (press.byHand) press.timer = setTimeout(begin, HOLD)
    watch(true)
  })
  list.addEventListener('touchmove', (e) => drag && e.preventDefault(), { passive: false }) // or it would scroll
  // Holding a finger down also asks for the menu.
  list.addEventListener('contextmenu', (e) => drag && (e.preventDefault(), e.stopPropagation()), { capture: true })
  return { isBusy: () => (missed = press !== null || drag !== null) }
}
