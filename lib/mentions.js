// Tags of people in messages. The text has "@" and the name, so that every version can show it. The
// body of the message says in addition who is meant, as { key, name }, once for each tag and in their
// order. Names can change, and two people can have the same one.

const { isKey, isObject } = require('./letters')

const MAX_TAGS = 50
const MAX_NAME = 64

// Finds the tags with these names. renderer/mentions.js does the same.
function patternOf(names) {
  const all = [...new Set(names)].sort((a, b) => b.length - a.length).map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  return new RegExp(`(?<![\\p{L}\\p{N}_])@(${all.join('|')})(?![\\p{L}\\p{N}_])`, 'gu')
}

// What to store with a text. `picked` are the people that its writer chose, as { key, name }. They may
// have deleted some again. Of several with the same name, the ones chosen last count.
function tagsIn(text, picked) {
  picked = readTags(picked)
  if (!picked.length) return []
  const found = [...text.matchAll(patternOf(picked.map((p) => p.name)))].map((m) => m[1])
  const out = []
  for (const [i, name] of found.entries()) {
    const keys = picked.filter((p) => p.name === name).map((p) => p.key)
    const left = found.slice(i).filter((n) => n === name).length
    out.push({ key: keys[Math.max(0, keys.length - left)], name })
  }
  return out.slice(0, MAX_TAGS)
}

// Another member's app wrote these, so nothing about them is certain.
function readTags(list) {
  if (!Array.isArray(list)) return []
  const ok = (t) => isObject(t) && isKey(t.key) && typeof t.name === 'string' && t.name.trim() !== '' && t.name.length <= MAX_NAME
  return list.slice(0, MAX_TAGS).filter(ok).map(({ key, name }) => ({ key, name }))
}

// Puts the names that people have now into a text. `nameOf` gives null for somebody who can't be shown.
// Gives { text, mentions }, with the tags that are really in the text.
async function renewTags(text, list, nameOf) {
  const tags = readTags(list)
  if (!tags.length) return { text, mentions: [] }
  const mentions = []
  let out = ''
  let at = 0
  for (const m of text.matchAll(patternOf(tags.map((t) => t.name)))) {
    const next = tags.findIndex((t) => t.name === m[1])
    if (next === -1) continue
    const [{ key }] = tags.splice(next, 1)
    const name = await nameOf(key)
    if (name === null) continue
    out += text.slice(at, m.index) + '@' + name
    at = m.index + m[0].length
    mentions.push({ key, name })
  }
  return { text: out + text.slice(at), mentions }
}

module.exports = { tagsIn, renewTags }
