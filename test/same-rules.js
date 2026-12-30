// Checks that the last published version reads history as this one does. Every test that uses `setup`
// does this with whatever its people wrote, forged operations included.
//
// If the two disagree about a single operation, a device with the old version goes out of step for good,
// also after its update. So a change to the rules needs a new LEVEL, and must have no effect before the
// community is at that level, see rules.js. That is why the history is read here as in a community that
// is still at the old level.
const path = require('path')
const rules = require('../lib/rules')
const released = require('./released')

const { apply } = rules
let histories = new Map() // device -> { key: of the community, entries: [{ after, nodes }] }

// Notes what each device applies. When the order of history changes, Autobase takes back the newest part
// and applies it again.
rules.apply = async (nodes, view, host, level) => {
  const before = view.core.length
  const device = host.base.local.key.toString('hex')
  if (!histories.has(device)) histories.set(device, { key: host.key, entries: [] })
  const history = histories.get(device)
  const { entries } = history
  while (entries.length && entries.at(-1).after > before) entries.pop()
  // A device can also skip a part, by taking over what others have settled.
  if (before > (entries.length ? entries.at(-1).after : 0)) history.partial = true
  const copy = nodes.filter((n) => n.value !== null).map((n) => ({ value: n.value, from: { key: n.from.key } }))
  await apply(nodes, view, host, level)
  entries.push({ after: view.core.length, nodes: copy })
}

// Compares the longest complete history of each community since the last call.
// `old` can be made up, as { version, rules }.
async function check(old) {
  const longest = new Map()
  for (const { key, partial, entries } of histories.values()) {
    if (partial) continue
    const nodes = entries.flatMap((e) => e.nodes)
    const id = key.toString('hex')
    if (!longest.has(id) || longest.get(id).nodes.length < nodes.length) longest.set(id, { key, nodes })
  }
  histories = new Map()
  if (longest.size) old = old || released()
  if (!old) return
  const theirs = old.rules || require(path.join(old.dir, 'lib', 'rules.js'))
  for (const { key, nodes } of longest.values()) await compare(key, nodes, theirs, old.version)
}

async function compare(key, nodes, theirs, version) {
  const sides = [reader(apply, key, theirs.LEVEL), reader(theirs.apply, key, theirs.LEVEL)]
  for (const node of nodes) {
    const op = rules.decode(node.value)
    if (op && op.t === 'level' && op.level > theirs.LEVEL) continue
    const [here, there] = await Promise.all(sides.map((read) => read(node)))
    if (here === there) continue
    throw new Error(
      `This version and ${version} read "${op && op.t}" differently, so devices would go out of step. ` +
      `See LEVEL in lib/rules.js.\n  here:   ${here}\n  ${version}: ${there}`
    )
  }
}

// Applies one operation at a time to a database in memory, and returns what each one changed.
function reader(apply, key, level) {
  const data = new Map()
  const indexers = new Set([key.toString('hex')])
  let changes
  const batch = {
    get: async (k) => (data.has(k) ? { key: k, value: JSON.parse(data.get(k)) } : null),
    put: async (k, value) => {
      data.set(k, JSON.stringify(value))
      changes[k] = data.get(k)
    },
    del: async (k) => {
      if (data.delete(k)) changes[k] = null
    },
    async *createReadStream({ gt, lt, reverse }) {
      const keys = [...data.keys()].filter((k) => k > gt && k < lt).sort()
      for (const k of reverse ? keys.reverse() : keys) yield { key: k, value: JSON.parse(data.get(k)) }
    },
    flush: async () => {}
  }
  const host = {
    key,
    interrupt: (reason) => { throw new Error(reason) },
    removeable: (writer) => indexers.size > 1 || !indexers.has(writer.toString('hex')),
    addWriter: async (writer, { indexer }) => {
      const id = writer.toString('hex')
      indexers[indexer ? 'add' : 'delete'](id)
      changes['writer ' + id] = indexer ? 'settles' : 'writes'
    },
    removeWriter: async (writer) => {
      const id = writer.toString('hex')
      indexers.delete(id)
      changes['writer ' + id] = null
    }
  }
  return async (node) => {
    changes = {}
    try {
      await apply([node], { batch: () => batch }, host, level)
    } catch (err) {
      changes.error = err.message
    }
    return JSON.stringify(Object.entries(changes).sort(([a], [b]) => (a < b ? -1 : 1)))
  }
}

module.exports = Object.assign(check, { apply })
