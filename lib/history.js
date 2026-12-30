const Autobase = require('autobase')
const ApplyState = require('autobase/lib/apply-state')
const { BOOT_RECORD_VERSION } = require('autobase/lib/caps')

// Autobase, with a fix for how it saves. This uses its internals, so package.json has one exact version.
// Look at this file again before changing that.
//
// For every change, Autobase saves the history, and a list of what is in the part of it that can still get
// a new order. On a device that has written something it saved the history first and the list a moment
// later. When the app closed in between, the list missed the end of the history. After the next start, some
// messages then came in another place than on all other devices, for good. Now both are saved at once.

const { _flush, catchup } = ApplyState.prototype

ApplyState.prototype._flush = async function (localNodes) {
  this.localState.setBootRecord({
    version: BOOT_RECORD_VERSION,
    key: this.key,
    systemLength: this.systemView.indexedLength,
    indexersUpdated: false,
    fastForwarding: false,
    recoveries: this.base.recoveries
  })
  await this.localState.flush() // only adds to what the next line of _flush saves
  return _flush.call(this, localNodes)
}

// Repairs what a version without this fix left behind, by taking back what the list does not have. It is
// then added again.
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
