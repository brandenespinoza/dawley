// A picture or a video on its own, as large as the window allows, over everything else.

import { h, icon, iconButton } from './dom.js'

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
export function openViewer({ file, about, load, save, gone, find }) {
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
    stage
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

// A video in a message. It is downloaded only once somebody plays it, and has a still picture from then on.
export function videoCard({ file, size, url, play }) {
  const label = 'Play ' + file.name
  if (!url) return h('button', { type: 'button', class: 'file', title: label, onclick: play }, icon('play'), h('span', {}, h('strong', {}, file.name), h('small', {}, `${size} · Play`)))
  const length = h('small', {})
  const still = h('video', { muted: true, preload: 'metadata', tabIndex: -1 })
  const el = h('button', { type: 'button', class: 'still', title: label, 'aria-label': label, onclick: play }, still, h('span', {}, icon('play')), length)
  still.onloadedmetadata = () => {
    const s = Math.round(still.duration)
    if (Number.isFinite(s)) length.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    else length.remove()
    if (!still.videoWidth) el.replaceWith(videoCard({ file, size, play }))
  }
  still.onerror = () => el.replaceWith(videoCard({ file, size, play }))
  still.src = url
  return el
}
