// Reads one HEIC photo, the usual format of an iPhone. It runs beside the window, as a worker, because a
// large photo takes seconds. Browsers can't read HEIC, and only some systems can, so the app brings its
// own reader.

/* global importScripts, libheif */
importScripts('../node_modules/libheif-js/libheif-wasm/libheif-bundle.js')

self.onmessage = async ({ data: bytes }) => {
  try {
    self.postMessage({ picture: await read(bytes) })
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) })
  }
}

async function read(bytes) {
  const heif = await libheif()
  const all = new heif.HeifDecoder().decode(bytes)
  const image = all.find((one) => one.is_primary()) || all[0]
  if (!image) throw new Error('There is no picture in it')
  // The reader turns the picture the right way up, but leaves the meaning of its colors to us.
  const colorSpace = isWide(bytes) ? 'display-p3' : 'srgb'
  const pixels = new ImageData(image.get_width(), image.get_height(), { colorSpace })
  if (!(await new Promise((resolve) => image.display(pixels, resolve)))) throw new Error('It can’t be read')
  return createImageBitmap(pixels)
}

// Whether the colors are those of Display P3, as in photos of an iPhone. Taken for ordinary ones, they
// would look pale. A `colr` box has either a number for them, or a color profile that says where red is.
function isWide(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = new TextDecoder('latin1').decode(bytes)
  for (let at = text.indexOf('colr'); at !== -1; at = text.indexOf('colr', at + 4)) {
    const kind = text.slice(at + 4, at + 8)
    if (kind === 'nclx' && at + 10 <= bytes.length && view.getUint16(at + 8) === 12) return true
    if (kind !== 'prof' && kind !== 'rICC') continue
    const start = at + 8
    if (start + 132 > bytes.length) continue
    const tags = Math.min(view.getUint32(start + 128), 100)
    for (let tag = start + 132; tag < start + 132 + tags * 12 && tag + 12 <= bytes.length; tag += 12) {
      if (text.slice(tag, tag + 4) !== 'rXYZ') continue
      const red = start + view.getUint32(tag + 4) + 8
      if (red + 4 <= bytes.length && Math.abs(view.getInt32(red) / 65536 - 0.515) < 0.01) return true
    }
  }
  return false
}
