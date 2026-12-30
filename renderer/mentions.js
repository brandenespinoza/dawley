// Tags: choosing people while writing, and showing tags in a text. lib/mentions.js says how they are
// stored, and lib/chats.js between whom they work.

import { h } from './dom.js'

// The same as in lib/mentions.js.
function patternOf(names) {
  const all = [...new Set(names)].sort((a, b) => b.length - a.length).map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  return new RegExp(`(?<![\\p{L}\\p{N}_])@(${all.join('|')})(?![\\p{L}\\p{N}_])`, 'gu')
}

// Makes a function for `rich`, which turns the tags in a piece of text into elements. One that does not
// work stays text, and looks like any other word.
export function tagger(mentions, { me, open }) {
  if (!mentions || !mentions.length) return undefined
  const left = [...mentions]
  const pattern = patternOf(left.map((t) => t.name))
  return (text) => {
    const out = []
    let at = 0
    for (const m of text.matchAll(pattern)) {
      const next = left.findIndex((t) => t.name === m[1])
      if (next === -1) continue
      const [{ key, name, off }] = left.splice(next, 1)
      if (off) continue
      const run = () => open(key, name)
      const press = (e) => ['Enter', ' '].includes(e.key) && (e.preventDefault(), run())
      if (m.index > at) out.push(text.slice(at, m.index))
      out.push(h('span', { class: key === me ? 'tag self' : 'tag', role: 'button', tabIndex: 0, title: 'About ' + name, onclick: run, onkeydown: press }, m[0]))
      at = m.index + m[0].length
    }
    if (at < text.length) out.push(text.slice(at))
    return out
  }
}

const MAX_SHOWN = 50

// Those whose name starts like that come first, then those with another word that does.
function search(people, query) {
  const wanted = query.toLowerCase()
  const rank = ({ name }) => {
    const all = name.toLowerCase()
    return all.startsWith(wanted) ? 0 : all.split(/\s+/).some((word) => word.startsWith(wanted)) ? 1 : 2
  }
  return people.map((p) => ({ p, r: rank(p) })).filter(({ r }) => r < 2).sort((a, b) => a.r - b.r || a.p.name.localeCompare(b.p.name)).slice(0, MAX_SHOWN).map(({ p }) => p)
}

let count = 0

// Offers people while somebody writes "@" and a name in `input`. `find` gives { people, note, picked }
// or null where there are no tags: whom to offer, or a `note` that says why there is nobody, and the
// list that takes who was picked. `face` draws a person.
export function offerPeople(input, { find, face }) {
  const id = 'people-' + ++count
  const list = h('div', { class: 'menu people', id, role: 'listbox', 'aria-label': 'People to tag' })
  let shown = [] // people
  let current = 0
  let at = -1 // where the "@" is
  let left = -1 // the one that the person closed the list for

  function close() {
    list.remove()
    shown = []
    input.removeAttribute('aria-activedescendant')
    input.removeAttribute('aria-controls')
  }

  function place() {
    if (!list.isConnected) return
    const box = (input.closest('.compose-bar') || input).getBoundingClientRect()
    const above = box.top - 14
    const isAbove = above > 180 || above > innerHeight - box.bottom
    list.style.maxHeight = Math.min(280, isAbove ? above : innerHeight - box.bottom - 14) + 'px'
    list.style.left = Math.max(8, Math.min(box.left, innerWidth - list.offsetWidth - 8)) + 'px'
    list.style.top = (isAbove ? box.top - list.offsetHeight - 6 : box.bottom + 6) + 'px'
  }

  function mark(next) {
    current = (next + shown.length) % shown.length
    for (const [i, el] of [...list.children].entries()) el.setAttribute('aria-selected', String(i === current))
    list.children[current].scrollIntoView({ block: 'nearest' })
    input.setAttribute('aria-activedescendant', list.children[current].id)
  }

  function pick({ key, name }) {
    const found = find()
    if (!found) return close()
    found.picked.push({ key, name })
    const space = /^\s/.test(input.value.slice(input.selectionStart)) ? '' : ' '
    input.focus()
    input.setSelectionRange(at, input.selectionStart)
    document.execCommand('insertText', false, '@' + name + space) // can be undone
    close()
  }

  function look() {
    const found = document.activeElement === input && !input.readOnly && input.selectionStart === input.selectionEnd && find()
    const [, before, query] = (found && /(^|[^\p{L}\p{N}_])@([^\n@]{0,64})$/u.exec(input.value.slice(0, input.selectionStart))) || []
    if (query === undefined) {
      left = -1
      return close()
    }
    at = input.selectionStart - query.length - 1
    const isDone = found.picked.some(({ name }) => query === name || query.startsWith(name + ' '))
    if (at === left || isDone) return close()
    shown = found.note ? [] : search(found.people, query)
    if (!shown.length && !(found.note && query === '')) return close()
    list.replaceChildren(
      ...(found.note
        ? [h('p', {}, found.note)]
        : shown.map((p, i) => h('div', { id: `${id}-${i}`, role: 'option', onclick: () => pick(p) }, face(p.name, p.key), h('span', {}, p.name))))
    )
    // Inside of a dialog, because nothing outside of it can be reached.
    if (!list.isConnected) (input.closest('dialog') || document.body).append(list)
    input.setAttribute('aria-controls', id)
    place()
    if (shown.length) mark(0)
  }

  list.addEventListener('mousedown', (e) => e.preventDefault()) // the text field keeps the focus
  list.addEventListener('click', (e) => e.stopPropagation())
  input.setAttribute('aria-autocomplete', 'list')
  input.addEventListener('input', look)
  input.addEventListener('click', look)
  input.addEventListener('keyup', (e) => ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && look())
  input.addEventListener('blur', close)
  // Before the text field itself gets the key, because Enter would send the message.
  input.addEventListener('keydown', (e) => {
    if (!list.isConnected || e.isComposing) return
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (e.key === 'Escape') {
      left = at
      close()
    } else if (!shown.length) return
    else if (step) mark(current + step)
    else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) pick(shown[current])
    else return
    e.preventDefault()
    e.stopImmediatePropagation()
  }, true)
  window.addEventListener('resize', place)
  document.addEventListener('scroll', (e) => e.target !== list && place(), true)
}
