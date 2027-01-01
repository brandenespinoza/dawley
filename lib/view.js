const Hyperbee = require('hyperbee')

// The database that Autobase builds from everybody's logs.
//
// Autobase puts the history in a new order now and then, and sometimes moves it to another core. Blocks
// at the same place can then differ. Hyperbee clears the old ones from its cache, but not after a move,
// and a read that started before the change can put them back. This device then has a wrong history
// until it restarts. So the cache is cleared after a move, and such a read leaves the cache alone.
module.exports = class View extends Hyperbee {
  constructor(core) {
    super(core, { extension: false, keyEncoding: 'utf-8', valueEncoding: 'json' })
    this._changes = 0
    core.on('truncate', () => this._changes++)
    core.on('migrate', () => {
      this._changes++
      if (this._nodeCache) this._nodeCache.clear()
      if (this._keyCache) this._keyCache.clear()
    })
  }

  // While a list is read, Hyperbee loads more of the tree ahead, and goes on with that after the list has
  // ended. In a batch that also writes, a part that arrives late then replaces the one that was changed
  // meanwhile, and the change is lost for good. That happens when parts come from other people's computers,
  // so to somebody who has just joined. So nothing is loaded ahead here.
  batch(opts) {
    const batch = super.batch(opts)
    const { createRangeIterator } = batch
    batch.createRangeIterator = (...args) => {
      const list = createRangeIterator.apply(batch, args)
      list._preloadQuery = () => {}
      return list
    }
    return batch
  }

  // Hyperbee uses the cache only for a snapshot with the same fork as the core. That is not enough: while
  // a new order is being stored, a snapshot can have the new fork and still the old blocks.
  _makeSnapshot() {
    const snapshot = super._makeSnapshot()
    if (snapshot === this.core) return snapshot
    const made = this._changes
    Object.defineProperty(snapshot, 'fork', {
      get: () => (made === this._changes ? this.core.fork : -1)
    })
    return snapshot
  }

  // Hyperbee's own `get` can return an entry that was deleted. It stops at any part of the tree that was
  // stored together with that entry, and such a part can stay in use after the entry is gone. Going through
  // the entries in order never does that. So this looks for the first one from `key` on.
  //
  // What `batch` returns still has the flaw, and the rules read through that. Changing it there changes how
  // devices read history, in the rare case that it matters, so it takes a new LEVEL, see rules.js.
  get(key) {
    return this.peek({ gte: key, lte: key })
  }
}
