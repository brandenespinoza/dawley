// Sound files: what is known about them, and playing them in the chat. Only one plays at a time, and
// it goes on while the person looks at something else.

import { h, icon, iconButton, bytes } from './dom.js'
import { readTags } from './tags.js'
import { toJpeg } from './viewer.js'

const SOUNDS = [
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/vnd.dlna.adts', 'audio/wav', 'audio/x-wav',
  'audio/flac', 'audio/x-flac', 'audio/ogg', 'audio/opus', 'audio/webm'
]
const MAX = 20 * 1024 * 1024 // what the backend reads for showing
const COVER = 256 // pixels

export const isSound = (file) => SOUNDS.includes(file.type) && file.size <= MAX

const clock = (s) => {
  const [hours, minutes, seconds] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(Math.floor(s % 60)).padStart(2, '0')]
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

// ---- Playing ----

const audio = new Audio()
let now = null // { key, title, artist, load, gone, find, ready, error } of what was started last

export const isPlaying = (key) => now !== null && now.key === key && !now.error && (!now.ready || !audio.paused)
const lengthNow = () => (now && now.ready && Number.isFinite(audio.duration) ? Math.round(audio.duration) : null)

// `load` resolves with where its content is, `gone` with whether it was removed meanwhile, and `find`
// leads to its message.
export function toggleSound(sound) {
  if (now && now.key === sound.key && !now.error) {
    if (!now.ready) stopSound()
    else if (audio.paused) audio.play().catch(() => {})
    else audio.pause()
    return
  }
  stopSound()
  const mine = (now = { ...sound, ready: false, error: null })
  draw()
  mine.load().then(
    (url) => {
      if (now !== mine) return
      mine.ready = true
      audio.src = url
      audio.play().catch(() => {}) // `error` below says why
      // For the media keys of the keyboard, and what the system shows about it.
      navigator.mediaSession.metadata = new MediaMetadata({ title: mine.title, artist: mine.artist })
    },
    (err) => fail(mine, err.message)
  )
}

function fail(sound, text) {
  if (now !== sound) return
  sound.error = text
  draw()
}

export function stopSound() {
  if (!now) return
  now = null
  audio.removeAttribute('src')
  audio.load()
  navigator.mediaSession.metadata = null
  draw()
}

export const pauseSound = () => (now && !now.ready ? stopSound() : audio.pause())

// Stops if what plays was removed, and shows how it goes on whatever came on screen.
export async function checkSound() {
  const sound = now
  if (sound && (await sound.gone()) && now === sound) stopSound()
  draw()
}

audio.addEventListener('error', () => now && now.ready && fail(now, 'This sound can’t be played here. Save it to open it in another app.'))
for (const event of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'seeked']) audio.addEventListener(event, () => draw())

// ---- On screen ----

const drawers = new WeakMap() // element with the class "sounding" -> what brings it up to date

function draw() {
  for (const el of document.querySelectorAll('.sounding')) drawers.get(el)()
}

// Keeps `el` up to date with what plays, as long as it is on screen.
export function follow(el, update) {
  el.classList.add('sounding')
  drawers.set(el, update)
  update()
  return el
}

export function drawPlay(button, key, title) {
  const playing = isPlaying(key)
  const label = `${playing ? 'Pause' : 'Play'} ${title}`
  if (button.title === label) return
  button.title = label
  button.setAttribute('aria-label', label)
  button.querySelector('svg').replaceWith(icon(playing ? 'pause' : 'play'))
}

function slider() {
  const el = h('input', { type: 'range', min: 0, value: 0, 'aria-label': 'Position', oninput: () => lengthNow() !== null && (audio.currentTime = el.value) })
  return el
}

function drawSlider(el, active, length) {
  const at = active && now.ready ? audio.currentTime : 0
  el.disabled = !active || lengthNow() === null
  el.max = length || 1
  el.step = length > 60 ? 1 : 0.1
  el.value = at
  el.setAttribute('aria-valuetext', length ? `${clock(at)} of ${clock(length)}` : clock(at))
}

// A sound in a message. `about` is what is known of it, { title, artist, length } and maybe the `url`
// of its cover.
export function soundCard({ key, file, about, play, save }) {
  const { title, artist, length, url } = about || {}
  const name = title || file.name
  const cover = url && h('img', { alt: '', onerror: () => cover.remove() })
  if (cover) cover.src = url
  const button = h('button', { type: 'button', class: cover ? 'sound-play covered' : 'sound-play', onclick: () => play({ title: name, artist: artist || '' }) }, cover, icon('play'))
  const position = slider()
  const state = h('small', { class: 'sound-time' })
  const error = h('small', { class: 'form-error', role: 'alert' })
  const el = h(
    'div',
    { class: 'sound', role: 'group', 'aria-label': name },
    button,
    h('div', { class: 'sound-main' }, h('strong', { title: file.name }, name), artist && h('span', {}, artist), position, state, error),
    iconButton('download', `Save ${file.name} (${bytes(file.size)})`, save)
  )
  el.dataset.sound = key
  return follow(el, () => {
    const active = now !== null && now.key === key && !now.error
    const whole = (active && lengthNow()) || length
    drawPlay(button, key, name)
    drawSlider(position, active, whole)
    const loading = active && !now.ready
    state.textContent = loading ? 'Loading…' : [active && clock(audio.currentTime), whole && clock(whole)].filter(Boolean).join(' / ') || bytes(file.size)
    const text = now && now.key === key && now.error ? now.error : ''
    if (error.textContent !== text) error.textContent = text
  })
}

// Above everything else while the message of what plays is not on screen.
export function soundBar() {
  const button = h('button', { type: 'button', class: 'icon-button', onclick: () => toggleSound(now) }, icon('play'))
  const title = h('strong')
  const by = h('span')
  const position = slider()
  const time = h('small')
  const el = h(
    'div',
    { class: 'sound-bar', role: 'group', 'aria-label': 'Now playing' },
    button,
    h('button', { type: 'button', class: 'sound-find', title: 'Show the message', onclick: () => now.find() }, title, by),
    position,
    time,
    iconButton('close', 'Stop playing', stopSound)
  )
  return follow(el, () => {
    el.hidden = now === null || [...document.querySelectorAll('.sound')].some((card) => card.dataset.sound === now.key)
    if (el.hidden) return
    drawPlay(button, now.key, now.title)
    title.textContent = now.title
    by.textContent = now.error || now.artist
    drawSlider(position, !now.error, lengthNow())
    time.textContent = now.error ? '' : now.ready ? [audio.currentTime, lengthNow()].filter((t) => t !== null).map(clock).join(' / ') : 'Loading…'
  })
}

// ---- What is known about a file ----

// Its title, artist, length in seconds and cover: { title, artist, length, cover }, with the cover as
// { blob, width, height } or null. Null if it can't be played here.
export async function readSound(url) {
  const length = await measure(url)
  if (length === undefined) return null
  const { title, artist, cover } = readTags(new Uint8Array(await (await fetch(url)).arrayBuffer()))
  return { title, artist, length, cover: cover && (await shrink(cover)) }
}

// Null if it has no known length, and undefined if it can't be played.
async function measure(url) {
  const probe = new Audio()
  probe.preload = 'metadata'
  try {
    return await new Promise((resolve) => {
      probe.onloadedmetadata = () => resolve(Number.isFinite(probe.duration) ? Math.round(probe.duration) : null)
      probe.onerror = () => resolve(undefined)
      setTimeout(resolve, 8000)
      probe.src = url
    })
  } finally {
    probe.onerror = null
    probe.removeAttribute('src')
    probe.load()
  }
}

// The middle square of a cover, small enough for one chunk of a file.
async function shrink(cover) {
  const source = await createImageBitmap(new Blob([cover])).catch(() => null)
  if (!source) return null
  const part = Math.min(source.width, source.height)
  const side = Math.min(COVER, part)
  const canvas = h('canvas', { width: side, height: side })
  const pen = canvas.getContext('2d')
  pen.imageSmoothingQuality = 'high'
  pen.drawImage(source, (source.width - part) / 2, (source.height - part) / 2, part, part, 0, 0, side, side)
  source.close()
  const blob = await toJpeg(canvas)
  return blob && { blob, width: side, height: side }
}
