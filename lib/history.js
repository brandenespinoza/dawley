const b4a = require('b4a')
const Autobase = require('autobase')
const ApplyState = require('autobase/lib/apply-state')
const { BOOT_RECORD_VERSION } = require('autobase/lib/caps')

// Autobase, with three fixes for closing at a bad moment. This uses its internals, so package.json has one exact version.
// Look at this file again before changing that.
//
// For every change, Autobase saves the history, and a list of what is in the part of it that can still get
// a new order. On a device that has written something it saved the history first and the list a moment
// later. When the app closed in between, the list missed the end of the history. After the next start, some
// messages then came in another place than on all other devices, or were missing. Now both are saved at once.
//
// When another device starts to settle the order, the history moves to another core, and that part has to be
// put in order again. Autobase noted that only after the first save. When the app closed in between, this
// device never settled anything again, and its order could differ. Now the first save says so already.
//
// After such a move, and closing before that part was in order again, Autobase looked at the newest history
// to see whether it had to move once more. If yet another device was about to take over, it tried to move to
// the core where it already was, and waited for itself for ever, at every start. What was saved has always
// moved already, and the next move comes when the history says so.

const { _flush, catchup, shouldMigrate } = ApplyState.prototype

ApplyState.prototype.shouldMigrate = async function () {
  return this.fastForwarding ? shouldMigrate.call(this) : false
}

ApplyState.prototype._flush = async function (localNodes) {
  const { localState } = this
  const moving = !b4a.equals(this.key, this.system.core.key)
  const { setBootRecord } = localState
  localState.setBootRecord = (record) =>
    setBootRecord.call(localState, { ...record, indexersUpdated: record.indexersUpdated || moving })
  try {
    localState.setBootRecord({
      version: BOOT_RECORD_VERSION,
      key: this.key,
      systemLength: this.systemView.indexedLength,
      indexersUpdated: false,
      fastForwarding: false,
      recoveries: this.base.recoveries
    })
    await localState.flush() // only adds to what the next line saves
    return await _flush.call(this, localNodes)
  } finally {
    delete localState.setBootRecord
  }
}

// Repairs what a version without the first fix left behind, by taking back what the list does not have. It
// is then added again.
ApplyState.prototype.catchup = async function (linearizer) {
  if (!this.opened) await this.ready()
  if (this.system.heads.length && !this.indexersUpdated) {
    const updates = await this.localState.listUpdates()
    const listed = updates.length ? updates[updates.length - 1].systemLength : this.indexedLength
    if (listed < this.system.core.length) await this.truncate(listed)
  }
  return catchup.call(this, linearizer)
}

module.exports = Autobase
