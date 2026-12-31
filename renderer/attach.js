// The window that shows files before they are sent, and asks for their captions.

import { h, icon, iconButton, bytes } from './dom.js'
import { isPicture, isVideo, drawStill } from './viewer.js'
import { isPhoto, shrinkPhoto } from './photos.js'
import { isSound, readSound } from './sound.js'

// `text` is what was already written. `pick` lets the person choose more files, `describe` does the
// same for what they drop or paste, `tag` lets them tag people in a caption, and `send` sends one message, { text, files }. Resolves with the
// text that was not sent.
export function sendFiles({ files, text, tag, pick, describe, send }) {
  let items = []
  let split = false // whether every file has a caption, and a message, of its own
  let busy = false
  let preparing = false // photos are being made smaller, and the window can still be closed

  const title = h('h2')
  const note = h('small')
  const toggle = h('button', { type: 'button', class: 'button quiet', onclick: () => (setSplit(!split), draw(), focus()) })
  const list = h('div', { class: 'sending-files' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  const box = captionBox('Caption', () => submit())
  tag(box)
  box.value = text
  const more = iconButton('clip', 'Add more files', () => add(async () => ({ files: await pick(), errors: [] })))
  const button = iconButton('send', 'Send', () => submit(), { class: 'icon-button send' })
  const close = iconButton('close', 'Cancel', () => el.close())
  const el = h(
    'dialog',
    {
      class: 'sending',
      'aria-label': 'Send files',
      oncancel: (e) => busy && !preparing && e.preventDefault(),
      onpaste(e) {
        if (!e.clipboardData.files.length) return
        e.preventDefault()
        add(() => describe(e.clipboardData.files))
      },
      ondrop: (e) => (e.preventDefault(), add(() => describe(e.dataTransfer.files)))
    },
    h('header', {}, close, h('div', {}, title, note), toggle),
    list,
    error,
    h('footer', { class: 'compose-bar' }, more, box, button)
  )

  const joined = () => [box, ...items.map((item) => item.caption)].map((field) => field.value.trim()).filter(Boolean).join('\n')
  const focus = () => (split ? items[0].caption : box).focus()

  // No caption is lost on the way: the first file gets what was in the box, and the box gets them all.
  function setSplit(on) {
    if (on === split) return
    split = on
    const all = on ? box.value : joined()
    box.value = on ? '' : all
    for (const { caption } of items) caption.value = ''
    if (on) items[0].caption.value = all
  }

  function draw() {
    const count = items.length
    const kind = items.every(({ file }) => isPicture(file) || isPhoto(file)) ? 'picture' : items.every(({ file }) => isVideo(file)) ? 'video' : 'file'
    title.textContent = `${count} ${kind}${count === 1 ? '' : 's'}`
    toggle.hidden = count < 2
    toggle.textContent = split ? 'One caption for all' : 'Caption each'
    note.hidden = !split && !preparing
    note.textContent = preparing ? 'Preparing photos…' : 'Each goes in its own message'
    box.hidden = split
    el.classList.toggle('split', split)
    el.classList.toggle('single', count === 1)
    list.replaceChildren(...items.map((item) => item.el))
  }

  async function add(find) {
    if (busy) return
    error.textContent = ''
    try {
      const { files, errors } = await find()
      if (!el.isConnected || busy) return
      error.textContent = errors.join(' ')
      items.push(...files.map(newItem))
      draw()
      if (!split) focus()
    } catch (err) {
      error.textContent = err.message
    }
  }

  function drop(gone) {
    for (const item of gone) forget(item)
    items = items.filter((item) => !gone.includes(item))
    if (items.length === 0) return el.close()
    if (items.length === 1) setSplit(false)
    draw()
  }

  function newItem(file) {
    const face = h('div', { class: 'sending-face' }, icon(isVideo(file) || isSound(file) ? 'play' : 'file'))
    const name = h('strong', { title: file.name }, file.name)
    const about = h('small', {}, bytes(file.size))
    const caption = captionBox('Caption for ' + file.name, () => {
      const next = items[items.indexOf(item) + 1]
      if (next) next.caption.focus()
      else submit()
    })
    tag(caption)
    const remove = iconButton('close', 'Remove ' + file.name, () => {
      drop([item])
      if (items.length) focus()
    })
    const item = { file, caption, img: null, gone: false, ready: null }
    item.el = h('div', { class: 'sending-file' }, face, h('div', { class: 'sending-about' }, name, about, caption), remove)
    look(item, { face, name, about })
    return item
  }

  function setBusy(on) {
    busy = on
    for (const field of el.querySelectorAll('button')) field.disabled = on
    for (const field of [box, ...items.map((item) => item.caption)]) field.readOnly = on
  }

  async function submit() {
    if (busy) return
    error.textContent = ''
    setBusy(true)
    preparing = true
    close.disabled = false
    draw()
    await Promise.all(items.map((item) => item.ready))
    if (!el.isConnected) return
    preparing = false
    close.disabled = true
    draw()
    const messages = split ? items.map((item) => ({ text: item.caption.value, items: [item] })) : [{ text: box.value, items }]
    const done = []
    try {
      for (const { text, items } of messages) {
        await send({ text, files: items.map((item) => item.file) })
        done.push(...items)
        for (const item of items) item.caption.value = ''
      }
      box.value = ''
    } catch (err) {
      error.textContent = err.message
    }
    setBusy(false)
    if (done.length) drop(done)
  }

  return new Promise((resolve) => {
    el.addEventListener('close', () => {
      const left = joined()
      for (const item of items) forget(item)
      el.remove()
      resolve(left)
    })
    items = files.map(newItem)
    draw()
    document.body.append(el)
    el.showModal()
    focus()
  })
}

const captionBox = (label, enter) =>
  h('textarea', {
    rows: 1,
    maxLength: 8000,
    placeholder: 'Add a caption',
    'aria-label': label,
    onkeydown(e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
      e.preventDefault()
      enter()
    }
  })

function forget(item) {
  item.gone = true
  window.bridge.forgetFile(item.file.path)
  if (!item.img) return
  const url = item.img.src
  item.img.removeAttribute('src') // so that it doesn't look for what is gone
  URL.revokeObjectURL(url)
}

// Makes a photo smaller, and shows what is in a file, if that is possible. One after another, because
// each is read as a whole.
let looking = Promise.resolve()
function look(item, { face, name, about }) {
  let { file } = item
  if (!isPhoto(file) && !isPicture(file) && !isVideo(file) && !isSound(file)) return
  // `seen` is for pictures and videos, which need no name beside them.
  const show = (blob, seen) => {
    if (item.gone) return
    const img = h('img', { alt: '' })
    img.onload = () => {
      if (isVideo(file)) face.prepend(img)
      else face.replaceChildren(img)
      if (!seen) return
      item.el.classList.add('seen')
      face.title = file.name
    }
    item.img = img
    img.src = URL.createObjectURL(blob)
  }
  looking = looking.then(async () => {
    if (item.gone) return
    if (isPhoto(file)) {
      file = await shrinkPhoto(file)
      if (item.gone) return window.bridge.forgetFile(file.path)
      item.file = file
      name.textContent = name.title = file.name
      about.textContent = bytes(file.size)
      if (!isPicture(file)) return
    }
    const { result, error } = await window.bridge.readFile(file.path)
    if (error !== undefined) return
    const blob = new Blob([result], { type: file.type })
    if (isPicture(file)) return show(blob, true)
    const url = URL.createObjectURL(blob)
    try {
      if (isVideo(file)) {
        const still = await drawStill(url)
        if (still) show(still.blob, true)
        return
      }
      const sound = await readSound(url)
      if (!sound) return
      if (sound.title) name.textContent = sound.title
      if (sound.artist) about.textContent = `${sound.artist} · ${bytes(file.size)}`
      if (sound.cover) show(sound.cover.blob, false)
    } finally {
      URL.revokeObjectURL(url)
    }
  }).catch((err) => console.log('No preview of a file:', err.message))
  if (isPhoto(file)) item.ready = looking
}
