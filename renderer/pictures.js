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
// `role` puts the border of an owner, admin or mod around it.
export function avatar(name, id, load, role) {
  const initials = name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()
  const plain = h('span', {}, initials)
  const el = h('span', { class: 'avatar', 'aria-hidden': 'true' }, plain)
  if (BORDERS[role]) el.append(border(role))
  if (id) fillPicture(el, id, load, plain)
  return el
}

// The borders have one color and differ in shape: a crown on top, a point on each side, and a shield
// below. The face is a circle with a radius of 16 around 0.
const BORDERS = {
  owner: ['M17.5 0A17.5 17.5 0 1 1-17.5 0A17.5 17.5 0 1 1 17.5 0Z', 'M-6.5-16.5L-8.5-24.5L-3.7-21L0-26.5L3.7-21L8.5-24.5L6.5-16.5Z'],
  admin: ['M17.5 0A17.5 17.5 0 1 1-17.5 0A17.5 17.5 0 1 1 17.5 0Z', 'M0-22.5L3.8-17.5L0-12.5L-3.8-17.5ZM0 22.5L3.8 17.5L0 12.5L-3.8 17.5ZM22.5 0L17.5 3.8L12.5 0L17.5-3.8ZM-22.5 0L-17.5 3.8L-12.5 0L-17.5-3.8Z'],
  mod: ['M8.4 15.4A17.5 17.5 0 1 0-8.4 15.4', 'M0 11.5L6.3 13.6V18.3C6.3 22 3.6 24.3 0 26C-3.6 24.3-6.3 22-6.3 18.3V13.6Z']
}

const border = (role) => draw('rank ' + role, '-24 -24 48 48', BORDERS[role])

// Only what tells a border apart, small, beside the name of the role.
const ICONS = { owner: '-10 -28 20 13', admin: '-24 -24 48 48', mod: '-9 10 18 18' }
export const roleIcon = (role) => draw('role-icon', ICONS[role], BORDERS[role].slice(role === 'admin' ? 0 : 1))

function draw(name, box, paths) {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', box)
  svg.setAttribute('class', name)
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

// Puts a picture into `el` once it is there, and `other` if it cannot be shown.
export function fillPicture(el, id, load, other = '') {
  const put = (child) => el.replaceChildren(child, ...el.querySelectorAll('.rank'))
  const show = (url) => {
    const img = h('img', { alt: '', draggable: false, onerror: () => (el.classList.remove('pictured'), put(other)) })
    img.src = url
    el.classList.add('pictured')
    put(img)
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
