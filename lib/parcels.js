// The files of private messages on this device, both sent and received.
//
// The app that sends a file encrypts it with a key of its own, in chunks. The key travels in the
// message, and the encrypted chunks are what is stored and passed on. So whoever has the message can
// check every chunk that arrives, and nobody else can make sense of one.

const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const box = require('./crypto')
const { CHUNK, MAX_FILE } = require('./pictures')

const SEALED = CHUNK + box.MAC
const PART = '.part'
const SPARE = 2 * 1024 ** 3 // of the disk is left free by files that arrive

const countOf = (size) => Math.max(1, Math.ceil(size / CHUNK))
const sealedSize = (size) => size + countOf(size) * box.MAC

module.exports = class Parcels {
  constructor(dir, { spare = SPARE } = {}) {
    this.dir = dir
    this.spare = spare
    this.chunks = new Map() // id -> how many chunks are here, or true if it is complete
    this._new = new Set() // files that no message has yet
    this._queue = Promise.resolve()
  }

  // Changes happen one after another.
  _change(run) {
    const result = this._queue.then(run)
    this._queue = result.catch(noop)
    return result
  }

  open() {
    return this._change(async () => {
      this.chunks.clear()
      this._new.clear()
      let names = []
      try {
        names = await fs.promises.readdir(this.dir)
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      for (const name of names) {
        if (!name.endsWith(PART)) {
          this.chunks.set(name, true)
          continue
        }
        const { size } = await fs.promises.stat(path.join(this.dir, name))
        this.chunks.set(name.slice(0, -PART.length), Math.floor(size / SEALED))
      }
    })
  }

  has(id) {
    return this.chunks.get(id) === true
  }

  // How much of a file is here, from 0 to 1.
  share({ id, size }) {
    const here = this.chunks.get(id) || 0
    return here === true ? 1 : here / countOf(size)
  }

  _path(id) {
    return path.join(this.dir, id)
  }

  // Takes in a file that this person sends, from the disk or from the `chunks` of one in a community.
  // Returns what the message has to say about it.
  async add({ path: file, name, type, size: expected, chunks }) {
    const id = box.randomId()
    const key = box.randomBytes(box.KEY)
    name = String(name).slice(0, 255) || 'File'
    const from = chunks ? null : await fs.promises.open(file, 'r')
    try {
      const size = chunks ? expected : (await from.stat()).size
      if (size > MAX_FILE) throw new Error(`${name} is larger than 20 MB`)
      await fs.promises.mkdir(this.dir, { recursive: true })
      const to = await fs.promises.open(this._path(id) + PART, 'w', 0o600)
      try {
        const buf = b4a.alloc(CHUNK)
        for (let i = 0; i < countOf(size); i++) {
          let plain = buf.subarray(0, Math.min(CHUNK, size - i * CHUNK))
          if (chunks) {
            const { value } = await chunks.next()
            if (!value || value.byteLength !== plain.byteLength) throw new Error(`${name} is damaged`)
            plain = value
          } else if (!(await fill(from, plain, i * CHUNK))) throw new Error(`${name} changed while it was being read`)
          await put(to, box.sealChunk(plain, key, i), i * SEALED)
        }
      } finally {
        await to.close()
      }
      await this._change(async () => {
        await fs.promises.rename(this._path(id) + PART, this._path(id))
        this.chunks.set(id, true)
        this._new.add(id)
      })
      return { id, name, type: String(type || 'application/octet-stream').slice(0, 100), size, key: b4a.toString(key, 'hex') }
    } catch (err) {
      await fs.promises.rm(this._path(id) + PART, { force: true })
      throw err
    } finally {
      if (from) await from.close()
    }
  }

  // The encrypted chunk of a complete file, or null.
  async chunk(id, index) {
    if (!this.has(id)) return null
    const handle = await fs.promises.open(this._path(id), 'r')
    try {
      const { size } = await handle.stat()
      const at = index * SEALED
      if (at >= size) return null
      const buf = b4a.alloc(Math.min(SEALED, size - at))
      return (await fill(handle, buf, at)) ? buf : null
    } finally {
      await handle.close()
    }
  }

  // Adds the next chunk of a file that arrives. Resolves with whether it was a good one. `isWanted`
  // is asked at the last moment, because the message can be deleted meanwhile.
  put(file, index, sealed, isWanted) {
    return this._change(async () => {
      const { id, size, key } = file
      const count = countOf(size)
      if (!isWanted() || (this.chunks.get(id) || 0) !== index || index >= count) return false
      const last = index === count - 1
      if (sealed.byteLength !== (last ? sealedSize(size) - index * SEALED : SEALED)) return false
      try {
        box.openChunk(sealed, b4a.from(key, 'hex'), index)
      } catch {
        return false
      }
      await fs.promises.mkdir(this.dir, { recursive: true })
      const part = this._path(id) + PART
      const handle = await fs.promises.open(part, index ? 'r+' : 'w', 0o600)
      try {
        await put(handle, sealed, index * SEALED)
      } finally {
        await handle.close()
      }
      if (last) await fs.promises.rename(part, this._path(id))
      this.chunks.set(id, last || index + 1)
      return true
    })
  }

  // The next chunk that is missing.
  next(id) {
    return this.chunks.get(id) || 0
  }

  // Whether the disk has room for a file that arrives.
  async fits(size) {
    await fs.promises.mkdir(this.dir, { recursive: true })
    const disk = await fs.promises.statfs(this.dir)
    return Number(disk.bavail) * Number(disk.bsize) - size > this.spare
  }

  // A message has these files now, or it could not be sent.
  settle(files) {
    for (const { id } of files) this._new.delete(id)
  }

  // Erases every file that no message has any more. `isUsed` tells which ones do.
  sweep(isUsed) {
    return this._change(async () => {
      for (const id of [...this.chunks.keys()]) {
        if (this._new.has(id) || isUsed(id)) continue
        this.chunks.delete(id)
        await fs.promises.rm(this._path(id), { force: true })
        await fs.promises.rm(this._path(id) + PART, { force: true })
      }
    })
  }

  // ---- For the person ----

  async *read({ id, size, key }) {
    let left = size
    for (let i = 0; i < countOf(size); i++) {
      const sealed = await this.chunk(id, i)
      if (sealed === null) throw new Error('That file is no longer there')
      const plain = box.openChunk(sealed, b4a.from(key, 'hex'), i)
      left -= plain.byteLength
      yield plain
    }
    if (left !== 0) throw new Error('This file is damaged')
  }
}

async function fill(handle, buf, at) {
  let filled = 0
  while (filled < buf.byteLength) {
    const { bytesRead } = await handle.read(buf, filled, buf.byteLength - filled, at + filled)
    if (bytesRead === 0) return false
    filled += bytesRead
  }
  return true
}

async function put(handle, buf, at) {
  let done = 0
  while (done < buf.byteLength) {
    const { bytesWritten } = await handle.write(buf, done, buf.byteLength - done, at + done)
    done += bytesWritten
  }
}

function noop() {}
