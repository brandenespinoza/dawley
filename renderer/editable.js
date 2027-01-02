// Changing a single text right where it is shown. A pencil turns it into a field in the same place, with
// ✕ and ✓ inside. Enter saves and Escape leaves it as it was. In a longer text, Shift and Enter start a new
// line. The field stays until one of them is chosen, whatever else the person does or arrives meanwhile.

import { h, iconButton, toast } from './dom.js'

// Turns what is in `box` into a field. `back` puts something in its place again, `refresh` draws what is
// new, and `focus` is the id of the button that gets the keyboard focus afterwards.
export function editText(box, { label, value, max, multiline, optional, save, back, refresh, focus }) {
  const near = Math.max(10, max / 10) // so many characters before the limit, the count appears
  const count = h('small', { 'aria-live': 'polite' })
  const input = h(multiline ? 'textarea' : 'input', { 'aria-label': label, value, maxLength: max, rows: multiline ? 1 : null, required: !optional, autocomplete: 'off', oninput: fit })
  const form = h(
    'form',
    {
      class: multiline ? 'editing long' : 'editing',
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
        await close()
      },
      onkeydown(e) {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        } else if (multiline && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault()
          form.requestSubmit()
        }
      }
    },
    input,
    h('div', { class: 'editing-actions' }, count, iconButton('close', 'Cancel', () => close()), iconButton('check', 'Save', null, { type: 'submit' }))
  )
  function fit() {
    const left = max - input.value.length
    count.textContent = left <= near ? `${input.value.length} of ${max}` : ''
    form.classList.toggle('counting', left <= near)
    if (!multiline) return
    input.style.height = 'auto'
    input.style.height = input.scrollHeight + 2 + 'px'
  }
  async function close() {
    // A list that was kept as it is because of this field has to be drawn again.
    for (let el = box.closest('[data-drawn]'); el; el = el.parentElement.closest('[data-drawn]')) delete el.dataset.drawn
    back()
    await refresh()
    // Whoever is already somewhere else, such as writing in the room they just made, stays there.
    const button = document.getElementById(focus)
    if (button && document.activeElement === document.body) button.focus()
  }
  box.replaceChildren(form)
  input.focus()
  if (!multiline) input.select()
  fit()
}

// A text with a pencil beside it. The `id` names it on its panel.
export function editable(id, shown, options) {
  const box = h('div', { class: 'editable ' + id, 'data-key': id })
  const focus = 'edit-' + id
  const back = () => box.replaceChildren(shown, iconButton('pencil', 'Edit ' + options.label[0].toLowerCase() + options.label.slice(1), () => editText(box, { ...options, back, focus }), { id: focus }))
  back()
  return box
}

const keyOf = (el) => (el.dataset ? el.dataset.key : undefined)

// Replaces the children of an element, but leaves fields alone in which the person is writing. What is
// around them needs a `data-key` on every level, down to the part that stays as it is.
export function redraw(parent, children) {
  const next = children.flat().filter(Boolean)
  const busy = new Map([...parent.children].filter((el) => keyOf(el) && el.querySelector('form.editing')).map((el) => [keyOf(el), el]))
  const stay = next.map((el) => busy.get(keyOf(el)))
  if (!stay.some(Boolean)) return parent.replaceChildren(...next)
  for (const el of [...parent.childNodes]) if (!stay.includes(el)) el.remove()
  next.forEach((el, i) => {
    if (!stay[i]) return parent.insertBefore(el, stay.slice(i + 1).find(Boolean) || null)
    const inside = [...el.childNodes]
    if (!inside.some(keyOf)) return
    Object.assign(stay[i].dataset, el.dataset)
    redraw(stay[i], inside)
  })
}
