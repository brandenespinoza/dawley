// Erases what a community no longer uses from its stored history: the text of messages that expired or
// were deleted, and older versions of everything. Each device does this for itself.
//
// The history is stored twice: in the database that all devices build, and in the log of each device that
// wrote something. Hypercore can't take blocks out, but it can erase what is in them. The fingerprints
// of all blocks stay, see `erase`.
//
// Only what is final is erased, so nothing that can still get another order, see history.js. A block that
// the database did not use at some final state is never used again. Someone who is just joining, or comes
// back, may still be fetching an earlier state. So this notes the state, and erases what that one did not
// use after a while.

const b4a = require('b4a')
const View = require('./view')

const PRUNE_AFTER = 24 * 60 * 60 * 1000
// Blocks at the end of each log that stay, for people who were away and missed only these. If more is
// missing, Autobase takes over the newest state instead.
const KEEP_LAST = 32

const hex = (buf) => b4a.toString(buf, 'hex')

// The state that is final now: { view: { key, length }, logs: { key: length } }, or null.
async function finalState(base) {
  const { system } = base
  const view = viewOf(base)
  if (!system || !view || !system.core.signedLength || !view.signedLength) return null
  const length = view.signedLength
  const final = await system.checkout(system.core.signedLength)
  try {
    const logs = {}
    for await (const { key, value } of final.list()) logs[hex(key)] = value.length
    return { view: { key: hex(view.key), length }, logs }
  } finally {
    await final.close()
  }
}

// `base.view.core` is only a session of this one. Erasing there frees nothing.
function viewOf(base) {
  const found = base._viewStore.getViews().find(({ name }) => name === 'view')
  return (found && found.core) || null
}

// The blocks that the database uses at `length`. It gets those that are not here yet.
async function usedBlocks(view, length) {
  const used = new Set([0, length - 1])
  const batch = view.checkout(length).batch({ update: false })
  const walk = async (node) => {
    used.add(node.block.seq)
    for (const { seq } of node.keys) used.add(seq)
    for (let i = 0; i < node.children.length; i++) {
      await walk(await node.getChildNode(i))
      node.children[i].value = null // or all of it would be in memory at once
    }
  }
  try {
    const root = await batch.getRoot(false)
    if (root) await walk(root)
  } finally {
    await batch.close()
  }
  return used
}

// Like `core.clear`, but that deletes the fingerprints too where nothing is left beside them. They are
// needed to bring an older copy up to date: whoever has a copy that ends there would wait forever.
async function erase(core, start, end) {
  if (start >= end) return
  const { state } = core
  const keeping = new Proxy(state, {
    get(target, name) {
      if (name !== 'createWriteBatch') return target[name]
      return () => {
        const tx = target.createWriteBatch()
        tx.deleteTreeNode = tx.deleteTreeNodeRange = () => {}
        return tx
      }
    }
  })
  await state.clear.call(keeping, start, end)
}

async function eraseUnused(view, core, length) {
  const used = await usedBlocks(view, length)
  let start = -1
  for (let i = 0; i <= length; i++) {
    const isUsed = i === length || used.has(i)
    if (!isUsed && start === -1) start = i
    if (!isUsed || start === -1) continue
    await erase(core, start, i)
    start = -1
  }
}

// Erases what was no longer used at `state`, which finalState gave earlier.
async function prune(base, state) {
  const core = viewOf(base)
  if (!core) return false
  if (hex(core.key) === state.view.key) await eraseUnused(base.view, core, state.view.length)
  else await eraseOld(base, state.view.key)
  for (const [key, length] of Object.entries(state.logs)) await eraseLog(base, key, length - KEEP_LAST)
  return true
}

// The history moves to another core when another device starts to settle it. Somebody who joins begins
// with the first core, and goes from each to the next. So what an old one had at its end has to stay.
async function eraseOld(base, key) {
  const core = base.store.get({ key: b4a.from(key, 'hex'), active: false })
  try {
    await core.ready()
    await core.setEncryption(base.encryption.getViewEncryption('view'))
    if (core.length) await eraseUnused(new View(core), core, core.length)
  } finally {
    await core.close()
  }
}

// The first block stays, somebody who joins starts with that of the owner.
async function eraseLog(base, key, end) {
  if (end <= 1) return
  const core = base.store.get({ key: b4a.from(key, 'hex'), active: false })
  try {
    await core.ready()
    await erase(core, 1, Math.min(end, core.length))
  } finally {
    await core.close()
  }
}

module.exports = { PRUNE_AFTER, finalState, prune, viewOf }
