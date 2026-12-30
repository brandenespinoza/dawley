// A picture or a video on its own, as large as the window allows, over everything else.

import { h, icon, iconButton, rich } from './dom.js'

export const PICTURES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const VIDEOS = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']
const MAX = 20 * 1024 * 1024 // what the backend reads for showing

export const isPicture = (file) => PICTURES.includes(file.type) && file.size <= MAX
export const isVideo = (file) => VIDEOS.includes(file.type) && file.size <= MAX

let close = null
let isGone = null

// `about` says who sent it and when. `load` resolves with where its content is, `save` takes a function
// that tells the person how it went, `gone` resolves with whether it was removed meanwhile, and
// `find`, if there is one, leads to its message.
export function openViewer({ file, caption, about, load, save, gone, find }) {
  if (close) close()
  const status = h('span', { class: 'viewer-status', role: 'status' })
  const stage = h('div', { class: 'viewer-stage' }, h('p', {}, 'Loading…'))
  const el = h(
    'dialog',
    {
      class: 'viewer',
      'aria-label': file.name,
      onclick: (e) => (e.target === el || e.target === stage) && el.close(),
      onclose() {
        el.remove()
        if (close === shut) close = isGone = null
      }
    },
    h(
      'header',
      {},
      h('div', {}, h('strong', {}, file.name), h('small', {}, about)),
      status,
      find && iconButton('chat', 'Show the message', () => (el.close(), find())),
      iconButton('download', 'Save', () => save((text) => (status.textContent = text))),
      iconButton('close', 'Close', () => el.close())
    ),
    stage,
    caption && h('div', { class: 'viewer-caption', tabIndex: 0 }, rich(caption))
  )
  const shut = () => el.close()
  close = shut
  isGone = gone
  const fail = (text) => stage.replaceChildren(h('p', { role: 'alert' }, text))

  // As large as fits, whatever its own size is.
  function show(media, width, height) {
    media.style.setProperty('--ratio', width / height)
    if (!media.isConnected) stage.replaceChildren(media)
  }

  function showPicture(url) {
    const img = h('img', { alt: file.name, onerror: () => fail('This picture can’t be shown. You can still save it.') })
    img.onload = () => show(img, img.naturalWidth, img.naturalHeight)
    img.src = url
  }

  function showVideo(url) {
    const cannot = () => fail('This video is in a format that can’t be played here. Save it to open it in another app.')
    const video = h('video', { controls: true, autoplay: true, disablePictureInPicture: true, onerror: cannot })
    video.setAttribute('controlslist', 'nodownload noremoteplayback')
    // Without a size there is only sound, because the picture is in a format that is not supported.
    video.onloadedmetadata = () => {
      if (video.videoWidth) return show(video, video.videoWidth, video.videoHeight)
      video.pause()
      cannot()
    }
    stage.replaceChildren(video)
    video.src = url
    video.focus()
  }

  document.body.append(el)
  el.showModal()
  load().then(
    (url) => el.isConnected && (isVideo(file) ? showVideo : showPicture)(url),
    (err) => fail(err.message)
  )
}

// Closes the viewer if what it shows was removed.
export async function checkViewer() {
  const [shut, gone] = [close, isGone]
  if (shut && (await gone()) && close === shut) shut()
}

// The opening picture of a video: { blob, width, height, length }, or null if it can't be played here.
const STILL_SIDE = 800 // pixels
const STILL_BYTES = 64 * 1024 // one chunk of a file
export async function drawStill(url) {
  const video = h('video', { muted: true, preload: 'auto' })
  try {
    const ready = await new Promise((resolve) => {
      video.onloadeddata = () => resolve(video.videoWidth > 0)
      video.onerror = () => resolve(false)
      setTimeout(resolve, 8000, false)
      video.src = url
    })
    if (!ready) return null
    const scale = Math.min(1, STILL_SIDE / Math.max(video.videoWidth, video.videoHeight))
    const size = (side) => Math.max(1, Math.round(side * scale))
    const canvas = h('canvas', { width: size(video.videoWidth), height: size(video.videoHeight) })
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await toJpeg(canvas)
    const length = Number.isFinite(video.duration) ? Math.round(video.duration) : null
    return blob && { blob, width: canvas.width, height: canvas.height, length }
  } finally {
    video.onerror = null
    video.removeAttribute('src')
    video.load()
  }
}

// A drawing as a picture that fits into one chunk of a file, or null. Every platform can make a JPEG,
// unlike WebP.
export async function toJpeg(canvas) {
  for (const quality of [0.85, 0.7, 0.5, 0.3, 0.1]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob || blob.size <= STILL_BYTES) return blob
  }
  return null
}

// A video in a message. `still` is what is known of its opening picture, { width, height, length } and,
// once it is here, its `url`.
export function videoCard({ file, size, still, play }) {
  const label = 'Play ' + file.name
  if (!still) return h('button', { type: 'button', class: 'file', title: label, onclick: play }, icon('play'), h('span', {}, h('strong', {}, file.name), h('small', {}, `${size} · Play`)))
  const { url, width, height, length } = still
  const time = length === null ? size : `${Math.floor(length / 60)}:${String(length % 60).padStart(2, '0')}`
  const img = url && h('img', { alt: '' })
  if (img) img.src = url
  const el = h('button', { type: 'button', class: 'still', title: `${label} (${size})`, 'aria-label': label, onclick: play }, img, h('span', {}, icon('play')), h('small', {}, time))
  // It has its size before the picture is here, so that nothing moves when it arrives.
  el.style.width = Math.max(96, Math.round(width * Math.min(1, 420 / width, 320 / height))) + 'px'
  el.style.aspectRatio = width / height
  return el
}
