// Community icons and profile pictures: choosing one, and showing them.

import { h, dialog } from './dom.js'

const SIDE = 256 // pixels
const MAX_BYTES = 256 * 1024
const RETRIES = 10 // after a second each
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'

const urls = new Map() // community and picture -> its address in this window, or a promise of it

const urlOf = ({ type, data }) => {
  const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return URL.createObjectURL(new Blob([raw], { type }))
}

// A person or community: the picture, or the initials while there is none. `load` gets the picture,
// and `id` tells it apart from all others.
export function avatar(name, key, id, load) {
  const initials = name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()
  const el = h('span', { class: 'avatar tone-' + (parseInt(key.slice(0, 4), 16) % 6), 'aria-hidden': 'true' }, initials)
  if (!id) return el
  const show = (url) => {
    const img = h('img', { alt: '', draggable: false, onerror: () => (el.classList.remove('pictured'), el.replaceChildren(initials)) })
    img.src = url
    el.classList.add('pictured')
    el.replaceChildren(img)
  }
  const get = () => {
    if (!urls.has(id)) {
      const loading = load().then((picture) => {
        const url = urlOf(picture)
        urls.set(id, url)
        return url
      })
      loading.catch(() => urls.delete(id))
      urls.set(id, loading)
    }
    return urls.get(id)
  }
  // Nothing draws this again as long as the person or community stays the same, so a picture that
  // could not be read for a moment has to be asked for again from here.
  const fill = (tries) => {
    const known = get()
    // One that is here already shows at once, so that nothing flickers when the page is drawn again.
    if (typeof known === 'string') return show(known)
    known.then(show, () => tries && setTimeout(() => el.isConnected && fill(tries - 1), 1000))
  }
  fill(RETRIES)
  return el
}

// Asks for a picture and shows how it will look. `save` gets { type, data }.
export async function choosePicture({ title, note, round, save }) {
  const file = await pickFile()
  if (!file) return
  const picture = await shrink(file)
  const url = urlOf(picture)
  const img = h('img', { alt: 'Preview' })
  img.src = url
  await dialog({
    title,
    body: [h('div', { class: round ? 'picture-preview round' : 'picture-preview' }, img), h('p', {}, note)],
    action: 'Save',
    submit: () => save(picture)
  })
  URL.revokeObjectURL(url)
}

const pickFile = () =>
  new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: ACCEPT, onchange: () => resolve(input.files[0]), oncancel: () => resolve(null) })
    input.click()
  })

// Cuts the middle square out of a picture and makes it small. Drawing it again also leaves out
// what cameras hide in a photo, such as where it was taken.
async function shrink(file) {
  let source
  try {
    source = await createImageBitmap(file)
  } catch {
    throw new Error('That file can’t be used. Choose a PNG, JPEG, WebP or GIF picture')
  }
  const from = Math.min(source.width, source.height)
  const side = Math.min(from, SIDE)
  const canvas = h('canvas', { width: side, height: side })
  const pen = canvas.getContext('2d')
  pen.imageSmoothingQuality = 'high'
  pen.drawImage(source, (source.width - from) / 2, (source.height - from) / 2, from, from, 0, 0, side, side)
  source.close()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9))
  if (!blob || blob.size > MAX_BYTES) throw new Error('That picture can’t be used. Choose another one')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let raw = ''
  for (const byte of bytes) raw += String.fromCharCode(byte)
  return { type: blob.type, data: btoa(raw) }
}
