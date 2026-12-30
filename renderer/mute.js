// Muting: which places stay quiet, how much is new in them, and the menu to choose it. A muted place
// sends no notifications, and its count of new messages is gray. lib/chats.js knows what is muted.

import { h, icon, iconButton, menu, time } from './dom.js'

const HOUR = 60 * 60 * 1000

// Whether a room is quiet, by itself or with its whole community.
export const isQuiet = (c, room) => !!(c.mute || room.mute)

const count = (places, quiet) => places.filter((p) => quiet(p)).reduce((n, p) => n + p.unread, 0)
const split = (places, quiet) => ({ loud: count(places, (p) => !quiet(p)), quiet: count(places, quiet) })

// How many messages are new: `loud` where nothing is muted, and `quiet` where it is.
export const newInRooms = (c) => split(c.rooms || [], (room) => isQuiet(c, room))
export const newInChats = (chats) => split(chats, (chat) => !!chat.mute)

const endOf = (until) => {
  const today = new Date(until).toDateString() === new Date().toDateString()
  return today ? time(until) : new Date(until).toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' })
}
const muteLabel = (name, { until }) => `${name} is muted` + (until === null ? '' : ` until ${endOf(until)}`)

// Shows in a list that a place is muted, if it is.
export const muteMark = (name, mute) => (mute ? h('span', { class: 'muted', role: 'img', title: muteLabel(name, mute), 'aria-label': 'Muted' }, icon('bell-off')) : '')

// What a menu offers for one place. `set` takes { on, until }.
export const muteItems = (mute, set, what = '') =>
  mute
    ? [{ label: 'Unmute' + what, run: () => set({ on: false }) }]
    : [
        { label: `Mute${what} for 1 hour`, run: () => set({ on: true, until: Date.now() + HOUR }) },
        { label: `Mute${what} for 1 day`, run: () => set({ on: true, until: Date.now() + 24 * HOUR }) },
        { label: `Mute${what} until I unmute it`, run: () => set({ on: true }) }
      ]

// The bell above a conversation. `items` makes its menu.
export const muteButton = (name, mute, items) =>
  iconButton(mute ? 'bell-off' : 'bell', mute ? muteLabel(name, mute) : 'Mute ' + name, (e) => menu(e, items()))
