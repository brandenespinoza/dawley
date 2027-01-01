// Community icons and profile pictures: choosing one, and showing them.

import { h, dialog } from './dom.js'
import { openPicture } from './photos.js'

const SIDE = 256 // pixels
const MAX_BYTES = 256 * 1024
const RETRIES = 10 // after a second each
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif,.hif'

const urls = new Map() // community and picture -> its address in this window, or a promise of it

export const urlOf = ({ type, data }) => {
  const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return URL.createObjectURL(new Blob([raw], { type }))
}

// A person or community: the picture, or the initials while there is none. `load` gets the picture,
// and `id` tells it apart from all others.
export function avatar(name, key, id, load) {
  const initials = name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()
  const el = h('span', { class: 'avatar tone-' + (parseInt(key.slice(0, 4), 16) % 6), 'aria-hidden': 'true' }, initials)
  if (id) fillPicture(el, id, load, initials)
  return el
}

// Puts a picture into `el` once it is there, and `other` if it cannot be shown.
export function fillPicture(el, id, load, other = '') {
  const show = (url) => {
    const img = h('img', { alt: '', draggable: false, onerror: () => (el.classList.remove('pictured'), el.replaceChildren(other)) })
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
}

// Asks for a picture and shows how it will look. `save` gets { type, data }. Without a `size` it is
// a small square.
export async function choosePicture({ title, note, round, size, save }) {
  const file = await pickFile()
  if (!file) return
  const picture = await shrink(file, size)
  const url = urlOf(picture)
  const img = h('img', { alt: 'Preview' })
  img.src = url
  await dialog({
    title,
    body: [h('div', { class: 'picture-preview' + (round ? ' round' : size ? ' wide' : '') }, img), note && h('p', {}, note)],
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

// Cuts the middle out of a picture and makes it small. Drawing it again also leaves out
// what cameras hide in a photo, such as where it was taken.
async function shrink(file, { width, height } = { width: SIDE, height: SIDE }) {
  let source
  try {
    source = await openPicture(file)
  } catch {
    throw new Error('That file can’t be used. Choose a PNG, JPEG, WebP, GIF or HEIC picture')
  }
  const scale = Math.max(1, Math.min(source.width / width, source.height / height)) // never larger
  const part = Math.min(source.width / width, source.height / height)
  const [w, tall] = [width * part, height * part]
  const canvas = h('canvas', { width: Math.round(w / scale), height: Math.round(tall / scale) })
  const pen = canvas.getContext('2d')
  pen.imageSmoothingQuality = 'high'
  pen.drawImage(source, (source.width - w) / 2, (source.height - tall) / 2, w, tall, 0, 0, canvas.width, canvas.height)
  source.close()
  let blob = null
  for (const quality of [0.9, 0.75, 0.5, 0.3]) {
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality))
    if (!blob || blob.size <= MAX_BYTES) break
  }
  if (!blob || blob.size > MAX_BYTES) throw new Error('That picture can’t be used. Choose another one')
  return { type: blob.type, data: await base64(blob) }
}

export async function base64(blob) {
  let raw = ''
  for (const byte of new Uint8Array(await blob.arrayBuffer())) raw += String.fromCharCode(byte)
  return btoa(raw)
}
