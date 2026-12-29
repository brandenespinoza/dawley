// Previews of links: making one while somebody writes, and showing it under a message.

import { h, iconButton, links } from './dom.js'
import { base64, urlOf } from './pictures.js'

const PAUSE = 500 // after the last key, so that a link is not looked up while it is being typed
const PATIENCE = 6000 // how long sending waits for a preview
const SIDE = 640 // pixels
const MAX_BYTES = 32 * 1024

// Makes the picture of a page small enough to travel with the message. Without one that can be used,
// the preview goes without a picture.
async function shrink({ type, data }) {
  let source = null
  try {
    source = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }))
    if (Math.min(source.width, source.height) < 32) return null // a dot for counting visitors, or an icon
    for (const [side, quality] of [[SIDE, 0.8], [SIDE, 0.6], [SIDE, 0.4], [320, 0.6], [160, 0.5]]) {
      const scale = Math.min(1, side / Math.max(source.width, source.height))
      const size = (n) => Math.max(1, Math.round(n * scale))
      const canvas = h('canvas', { width: size(source.width), height: size(source.height) })
      const pen = canvas.getContext('2d')
      pen.fillStyle = '#fff' // a JPEG can't be see-through
      pen.fillRect(0, 0, canvas.width, canvas.height)
      pen.imageSmoothingQuality = 'high'
      pen.drawImage(source, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (blob && blob.size <= MAX_BYTES) return { type: blob.type, data: await base64(blob), width: canvas.width, height: canvas.height }
    }
    return null
  } catch {
    return null
  } finally {
    if (source) source.close()
  }
}

const hostOf = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

// What shows under a message. The website's name comes from the link and not from the preview, because
// whoever sent it can write anything into that. `load` gets the address of the picture.
export function linkCard({ url, title, about, image }, load) {
  const isWide = !!image && image.width >= 240 && image.width / image.height >= 1.2
  const slot = image && h('span', { class: 'link-picture' })
  if (isWide) slot.style.aspectRatio = Math.min(3, image.width / image.height)
  if (slot) {
    load().then(
      (src) => {
        const img = h('img', { alt: '', draggable: false, onerror: () => slot.remove() })
        img.src = src
        slot.append(img)
      },
      () => isWide && slot.remove()
    )
  }
  return h(
    'a',
    { class: 'link-card' + (isWide ? ' wide' : ''), href: url, target: '_blank', rel: 'noreferrer', title: url },
    slot,
    h('span', { class: 'link-text' }, h('small', {}, hostOf(url)), title && h('strong', {}, title), about && h('span', {}, about))
  )
}

// The preview of what is being written. `look` asks for what a page says about itself, and `isOn` says
// whether there should be previews here.
export function linkDraft({ look, isOn }) {
  const el = h('div', { class: 'link-draft', hidden: true })
  const seen = new Map() // link -> its preview, for when a draft is opened again
  const refused = new Set() // links whose preview the person took away
  let url = null
  let timer = null
  let found = Promise.resolve(null)
  let cancel = () => {}

  function clear() {
    clearTimeout(timer)
    cancel()
    timer = url = null
    found = Promise.resolve(null)
    el.hidden = true
    el.replaceChildren()
  }

  const close = () =>
    iconButton('close', 'Remove preview', () => {
      refused.add(url)
      clear()
    })

  function start() {
    clearTimeout(timer)
    timer = null
    const mine = url
    const stopped = new Promise((resolve) => (cancel = () => resolve(null)))
    const run = async () => {
      if (seen.has(mine)) return seen.get(mine)
      const page = await look(mine)
      const image = page && page.image && (await shrink(page.image))
      const preview = page && (page.title || image) ? { ...page, image } : null
      if (seen.size === 20) seen.clear()
      seen.set(mine, preview)
      return preview
    }
    el.hidden = false
    el.replaceChildren(h('p', { role: 'status' }, `Getting a preview of ${hostOf(mine)}…`), close())
    const mineFound = Promise.race([run().catch(() => null), stopped])
    found = mineFound
    mineFound.then((preview) => {
      if (found !== mineFound) return
      if (!preview) el.hidden = true
      else el.replaceChildren(linkCard(preview, async () => urlOf(preview.image)), close())
    })
  }

  return {
    el,
    // Looks at the text again after it changed. Only the first link gets a preview.
    update(text) {
      const next = (isOn() && links(text).find((link) => !refused.has(link))) || null
      if (next === url) return
      clear()
      url = next
      if (url) timer = setTimeout(start, PAUSE)
    },
    // The preview to send, once it is there.
    async take() {
      if (timer) start()
      return Promise.race([found, new Promise((resolve) => setTimeout(resolve, PATIENCE, null))])
    },
    // For the next message.
    reset() {
      clear()
      refused.clear()
    }
  }
}
