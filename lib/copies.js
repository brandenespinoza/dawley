// The files of one community on this device: how much space they may take, and copies of those that
// the person did not open, so that other members can get them while the sender is offline.
//
// The newest files that fit are kept. Opening an old file makes it count as new. The person's own files
// count too, but are never dropped once they are here, because no one else may have them.

const fs = require('fs')
const path = require('path')
const { readJson, writeJson } = require('./account')
const { CHUNK } = require('./pictures')

const GB = 1024 * 1024 * 1024
const DEFAULT_MAX = 5 * GB
const MIN_MAX = GB
const RATE = 500 * 1024 // bytes a second for copies, of all communities together
const AT_ONCE = 4 // files to download at the same time
const SPARE = 2 * GB // of the disk is left free by copies, whatever the limit
const STALL = 20 * 1000 // give the turn to another file if nothing arrived for this long
const RETRY = 5 * 60 * 1000 // and try that one again after this long
const IN_USE = 60 * 60 * 1000 // what was opened within this time stays, even if there is no space

module.exports = class Copies {
  // `list` gives all files as { id, mine, own, core, ranges: [{ start, end }], stills, size, ts }: `own` were
  // sent from this device, and `mine` by this person. `stills` are ranges with the pictures of videos.
  // They are so small that they stay when the files go, and do not count. `settings` has { on, max, seen }, and `changed` is called when what `state` gives is different.
  constructor(dir, { list, settings, changed, fail, options = {} }) {
    this.dir = dir
    this.file = path.join(dir, 'copies.json')
    this.list = list
    this.settings = settings
    this.changed = changed
    this.fail = fail
    this.options = { stall: STALL, retry: RETRY, spare: SPARE, rate: RATE, ...options }
    this.copied = new Set() // messages whose files the person did not open themselves
    this.opened = new Map() // message -> when the person last opened its files
    this.done = new Set() // messages whose files are here
    this.clean = new Set() // and those of which nothing is
    this.used = 0
    this.mine = 0 // of that, the person's own
    this.room = 0 // that copies could still take on the disk
    this.queue = []
    this.active = new Map() // message -> what tells its download to stop
    this.gone = new Set() // messages that were deleted or expired
    this.stalled = new Map() // message -> when to try again
    this.full = false
    this.diskFull = false
    this.closed = false
    this._running = null
    this._again = false
    this._timer = null
    this._workers = new Set()
    this._saving = Promise.resolve()
  }

  async open() {
    const { copied = [], opened = {} } = (await readJson(this.file)) || {}
    this.copied = new Set(copied)
    this.opened = new Map(Object.entries(opened))
  }

  async close() {
    this.closed = true
    clearTimeout(this._timer)
    this._stop()
    await this._running
    await Promise.all(this._workers)
    await this._saving
  }

  state() {
    const { on, max, seen } = this.settings()
    const { used, mine, room, full } = this
    return { on, max, used, mine, room, full, diskFull: on && this.diskFull, alert: full && seen !== max }
  }

  // The person opens this message's files. They stay when the copies go.
  use(id) {
    this.opened.set(id, Date.now())
    this.copied.delete(id)
    this.clean.delete(id)
    this._save()
  }

  // This message was deleted or expired, and its files are about to be erased. Nothing of them may
  // arrive after that.
  forget(id) {
    this.gone.add(id)
    this._cancel(id)
  }

  // The files of this message may arrive again, see Community.hide.
  allow(id) {
    this.gone.delete(id)
  }

  // Looks again at what to keep. Runs one at a time.
  update() {
    if (this.closed) return this._running
    this._again = true
    if (this._running) return this._running
    this._running = this._loop()
      .catch((err) => this.closed || this.fail(err))
      .finally(() => (this._running = null))
    return this._running
  }

  async _loop() {
    while (this._again && !this.closed) {
      this._again = false
      await this._plan()
    }
  }

  async _plan() {
    const { on, max } = this.settings()
    const before = JSON.stringify(this.state())
    const now = Date.now()
    const files = await this.list()
    const age = (file) => Math.max(file.ts, this.opened.get(file.id) || 0)
    files.sort((a, b) => b.mine - a.mine || age(b) - age(a) || (a.id < b.id ? -1 : 1))

    const keep = new Set()
    const drop = []
    const done = new Set()
    const queue = []
    let total = 0
    let used = 0
    let mine = 0
    let full = false
    for (const file of files) {
      if (this.closed) return
      const { id, size } = file
      const inUse = this.opened.get(id) > now - IN_USE
      const complete = file.own || this.done.has(id) || (await this._has(file, true))
      const own = file.mine && complete
      const wanted = own || on || !this.copied.has(id)
      if (!complete && !on) {
        // Only what a download that was cut short left behind.
        if (!inUse && !this.active.has(id) && (await this._has(file, false))) drop.push(file)
        continue
      }
      if (wanted && !own && !inUse && max !== null && total + size > max) full = true
      // Nothing older is kept once something did not fit.
      if (!wanted || (full && !own && !inUse)) {
        drop.push(file)
        continue
      }
      total += size
      keep.add(id)
      if (complete) {
        done.add(id)
        used += size
        if (own) mine += size
      } else if (!inUse && !this.active.has(id) && !(this.stalled.get(id) > now)) queue.push(file)
    }

    for (const file of drop) {
      const mine = this.copied.delete(file.id)
      this._cancel(file.id)
      if (mine || this.done.has(file.id) || (await this._has(file, false))) await this._clear(file)
      this.opened.delete(file.id)
    }
    // The rest was deleted for everyone, which also erases its files.
    for (const id of this.copied) if (!keep.has(id)) this.copied.delete(id)
    for (const id of this.opened.keys()) if (!keep.has(id)) this.opened.delete(id)
    for (const id of [...this.active.keys()]) if (!keep.has(id)) this._cancel(id)
    Object.assign(this, { done, used, mine, full, queue })
    await this._look()
    if (!on) this.diskFull = false
    await this._save()
    if (JSON.stringify(this.state()) !== before) this.changed()
    while (this._workers.size < Math.min(AT_ONCE, queue.length)) this._work()
  }

  _work() {
    const worker = (async () => {
      while (!this.closed && this.queue.length) {
        await this._look()
        if (this.diskFull) {
          this.queue = []
          this._later()
          break
        }
        const file = this.queue.shift()
        if (file) await this._fetch(file)
      }
    })()
      .catch((err) => this.closed || this.fail(err))
      .finally(() => this._workers.delete(worker))
    this._workers.add(worker)
  }

  // One chunk after another, no faster than the rate, so that it stays in the background.
  async _fetch(file) {
    const { id, mine, core, ranges, stills = [], size } = file
    if (this.active.has(id) || this.gone.has(id) || !this.settings().on) return
    const run = { stopped: false }
    run.stop = new Promise((resolve) => (run.end = resolve))
    this.active.set(id, run)
    this.copied.add(id)
    this.clean.delete(id)
    await this._save()
    let complete = true
    for (const { start, end } of [...stills, ...ranges]) {
      for (let i = start; i < end && complete; i++) {
        if (run.stopped) return
        if (await core.has(i)) continue
        await Promise.race([turn(this.options.rate), run.stop])
        if (run.stopped) return
        const got = core.get(i, { timeout: this.options.stall }).then(() => true, () => false)
        // One that is on its way when its file is dropped goes too.
        got.then((ok) => ok && run.dropped && core.clear(i).catch(noop))
        complete = (await Promise.race([got, run.stop])) === true
      }
    }
    if (run.stopped) return
    this.active.delete(id)
    if (complete) {
      this.stalled.delete(id)
      if (!this.done.has(id)) {
        this.used += size
        if (mine) this.mine += size
      }
      this.done.add(id)
      this.changed()
    } else {
      this.stalled.set(id, Date.now() + this.options.retry)
      this._later()
    }
  }

  // Somebody connected, who may have what nobody had before.
  hurry() {
    this.stalled.clear()
  }

  _later() {
    if (this._timer || this.closed) return
    this._timer = setTimeout(() => {
      this._timer = null
      this.update()
    }, this.options.retry)
  }

  _cancel(id, dropped = true) {
    const run = this.active.get(id)
    if (!run) return
    this.active.delete(id)
    Object.assign(run, { stopped: true, dropped })
    run.end()
  }

  _stop() {
    this.queue = []
    for (const id of [...this.active.keys()]) this._cancel(id, false)
  }

  // Whether all of a file is here, or at least some of it.
  async _has({ id, core, ranges }, all) {
    if (this.clean.has(id)) return false
    for (const { start, end } of ranges) {
      if (all) {
        if (!(await core.has(start, end))) return false
      } else for (let i = start; i < end; i++) if (await core.has(i)) return true
    }
    if (!all) this.clean.add(id)
    return all
  }

  async _clear({ id, core, ranges }) {
    for (const { start, end } of ranges) await core.clear(start, end)
    this.clean.add(id)
  }

  // How much the disk has left. Rounded, so that not every little change on it counts.
  async _look() {
    const disk = await fs.promises.statfs(this.dir)
    const left = Number(disk.bavail) * Number(disk.bsize) - this.options.spare
    const full = left < 0
    this.room = Math.max(0, Math.floor(left / GB)) * GB
    if (full === this.diskFull) return
    this.diskFull = full
    this.changed()
  }

  _save() {
    const run = this._saving.then(() =>
      writeJson(this.file, { copied: [...this.copied], opened: Object.fromEntries(this.opened) })
    )
    this._saving = run.catch(noop)
    return run
  }
}

// Resolves when the next chunk may be downloaded. All communities wait in the same line.
let free = 0
function turn(rate) {
  const now = Date.now()
  const at = Math.max(now, free)
  free = at + (CHUNK / rate) * 1000
  return new Promise((resolve) => setTimeout(resolve, at - now))
}

// null is no limit.
function checkMax(max) {
  if (max === null || (Number.isSafeInteger(max) && max >= MIN_MAX)) return max
  throw new Error('Choose at least 1 GB')
}

function noop() {}

Object.assign(module.exports, { checkMax, DEFAULT_MAX, GB })
