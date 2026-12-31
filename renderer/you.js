// The panel about this person: their card, and the settings that belong to them and not to a community. It
// opens from the button with their name, which is at the same place on every screen.

import { h, icon, iconButton, dialog, field, toast } from './dom.js'
import { blockPerson, chooseWriters, getHelp } from './chats.js'

const LOOKS = { system: 'Automatic', light: 'Light', dark: 'Dark' }

// `app` takes requests, `drawPerson` draws the card, `face` a picture, and `refresh` everything. `look` gets
// and sets light or dark. `linkCodes` makes the codes that let in a new device, once there is a community.
export function createYou({ app, attempt, appName, drawPerson, face, refresh, look, linkCodes }) {
  let client = null
  let page = null // or 'devices' or 'blocked', in place of the card

  const go = (next, focus) => {
    page = next
    return refresh().then(() => {
      const button = document.getElementById(focus)
      if (button) button.focus()
    })
  }

  async function draw(box, next, close) {
    client = next
    if (!page) return drawPerson(box, { key: client.self.key, name: client.self.name, settings: settings() }, close)
    const { title, shown, body } = PAGES[page]()
    const drawn = JSON.stringify([page, shown])
    const old = box.querySelector('.you-page')
    if (old && old.dataset.drawn === drawn) return
    const focused = old && old.contains(document.activeElement) && document.activeElement.id
    const from = page
    box.replaceChildren(
      h('header', { class: 'side-header' }, iconButton('back', 'Back', () => go(null, 'you-' + from), { id: 'you-back' }), h('h2', {}, title), iconButton('close', 'Close', close)),
      h('div', { class: 'you-page', 'data-drawn': drawn }, body())
    )
    // A page that was just opened starts at the way back.
    const focus = document.getElementById(old ? focused : 'you-back')
    if (focus) focus.focus()
  }

  // ---- The settings below the card ----

  // Leads to more. What is set now stands below its name.
  const row = (id, title, now, run) =>
    h('li', {}, h('button', { type: 'button', class: 'setting', id: 'you-' + id, onclick: run }, h('span', { class: 'member-text' }, h('strong', {}, title), now && h('small', {}, now)), icon('next')))

  function settings() {
    const { takes, requests, blocked, devices, previews, unsavedPhrase } = client
    const now = look.get()
    const people = !takes ? 'Nobody' : requests ? 'Anyone' : 'Only people you already write to'
    const el = h(
      'ul',
      { class: 'settings' },
      unsavedPhrase && row('phrase', 'Save your recovery phrase', 'Your only way back if you lose this device', savePhrase),
      row('devices', 'Your devices', String(devices.length), () => go('devices')),
      row('writers', 'Who can message you privately', people, () => attempt(chooseWriters(app, client).then(refresh))),
      row('blocked', 'Blocked people', blocked.length ? String(blocked.length) : 'Nobody', () => go('blocked')),
      h(
        'li',
        {},
        h(
          'label',
          {},
          h('strong', {}, 'Link previews'),
          h('input', {
            type: 'checkbox',
            role: 'switch',
            class: 'switch',
            id: 'you-previews',
            checked: previews,
            onclick(event) {
              // It moves once the change is made.
              event.preventDefault()
              attempt(setPreviews(!previews).then(refresh))
            }
          })
        )
      ),
      h(
        'li',
        {},
        h('strong', { id: 'you-look' }, 'Appearance'),
        h(
          'div',
          { class: 'tabs', role: 'group', 'aria-labelledby': 'you-look' },
          Object.entries(LOOKS).map(([value, label]) => h('button', { type: 'button', id: 'look-' + value, 'aria-pressed': String(value === now), onclick: () => look.set(value) }, label))
        )
      )
    )
    return { drawn: [now, takes, requests, blocked.length, devices.length, previews, unsavedPhrase], el }
  }

  const setPreviews = (on) =>
    on
      ? dialog({
          title: 'Turn on link previews?',
          body: [h('p', {}, 'This computer opens links you write to make a preview, so those websites see your internet address.')],
          action: 'Turn on',
          submit: () => app.setPreviews({ on })
        })
      : app.setPreviews({ on })

  // ---- Pages of their own ----

  const PAGES = {
    devices: () => ({ title: 'Your devices', shown: [client.devices, client.exposed, !!linkCodes()], body: devicesPage }),
    blocked: () => ({ title: 'Blocked people', shown: client.blocked, body: blockedPage })
  }

  const devicesPage = () => [
    linkCodes() && h('button', { type: 'button', class: 'button wide', id: 'you-link', onclick: linkDevice }, 'Link a device'),
    h(
      'ul',
      { class: 'members' },
      client.devices.map((d) =>
        h(
          'li',
          {},
          icon('device'),
          h('span', { class: 'member-text' }, h('strong', {}, d.name), h('small', {}, (d.current ? 'This device · added ' : 'Added ') + new Date(d.added).toLocaleDateString([], { dateStyle: 'medium' }))),
          client.devices.length > 1 && h('button', { type: 'button', class: 'button quiet small', 'aria-label': 'Sign out ' + d.name, onclick: () => signOut(d) }, 'Sign out')
        )
      )
    ),
    client.exposed > 0 &&
      h(
        'div',
        { class: 'exposed' },
        h('strong', {}, client.exposed === 1 ? 'Was the device you signed out lost or stolen?' : `Were any of the ${client.exposed} devices you signed out lost or stolen?`),
        h('p', {}, 'Whoever has it can still join communities as you.'),
        h('button', { type: 'button', class: 'button quiet small', onclick: blockDevices }, 'Block with recovery phrase')
      )
  ]

  // Nothing else shows these people any more.
  const blockedPage = () =>
    client.blocked.length === 0
      ? [h('p', { class: 'note' }, 'Nobody is blocked.')]
      : [
          h(
            'ul',
            { class: 'members' },
            client.blocked.map((p) =>
              h('li', {}, h('span', { class: 'member-text' }, h('strong', {}, p.name)), h('button', { type: 'button', class: 'button quiet small', 'aria-label': 'Unblock ' + p.name, onclick: () => attempt(blockPerson(app, p, false).then(refresh)) }, 'Unblock'))
            )
          ),
          h('button', { type: 'button', class: 'button quiet wide', onclick: getHelp }, 'Get outside help')
        ]

  // ---- Devices and the recovery phrase ----

  const blockDevices = async () => {
    const done = await dialog({
      title: 'Block signed-out devices',
      body: [
        h('p', {}, 'Every device you signed out so far can no longer act as you. The phrase is not kept here.'),
        field('Recovery phrase', { name: 'phrase', required: true, multiline: true, rows: 3, autocomplete: 'off', spellcheck: false })
      ],
      action: 'Block',
      submit: (data) => app.block({ phrase: data.get('phrase') }).then(() => true)
    })
    if (done) toast('Your signed-out devices are blocked')
    await refresh()
  }

  const signOut = (d) =>
    dialog({
      title: d.current ? 'Sign out this device?' : `Sign out ${d.name}?`,
      body: d.current ? [h('p', {}, 'This erases all your communities from this device.')] : [h('p', {}, 'Messages already on it stay there. Lost or stolen? Have your recovery phrase ready.')],
      action: 'Sign out',
      danger: true,
      submit: () => app.signOut({ install: d.install })
    })

  async function linkDevice() {
    const codes = linkCodes()
    const code = codes && (await attempt(codes.create()))
    if (!code) return
    const before = client.devices.length
    const copy = h('button', { type: 'button', class: 'button', onclick: async () => {
      const copied = await attempt(window.bridge.copy(code).then(({ error }) => { if (error !== undefined) throw new Error(error); return true }))
      if (copied) copy.textContent = 'Copied'
    } }, 'Copy code')
    const closed = dialog({
      title: 'Link a device',
      body: [
        h('p', {}, `In ${appName} on the other device, choose Link this device and paste this code. Keep this window open.`),
        h('p', {}, 'Don’t share it: whoever uses it can act as you.'),
        h('textarea', { class: 'code', 'aria-label': 'Code', readOnly: true, rows: 4, value: code, onfocus: (e) => e.target.select() }),
        copy
      ]
    })
    const el = document.querySelector('dialog:last-of-type')
    const timer = setInterval(() => {
      if (client.devices.length <= before) return
      el.close()
      toast('Your new device is linked. Keep the app open until it has all your communities')
    }, 300)
    await closed
    clearInterval(timer)
    await attempt(codes.cancel())
  }

  // Shows the phrase, checks that the person has it, and only then erases it from this device.
  async function savePhrase() {
    const result = await attempt(app.recoveryPhrase())
    if (!result) return
    const words = result.phrase.split(' ')
    const written = await dialog({
      title: 'Your recovery phrase',
      body: [
        h('p', {}, 'Write these down in order. They’re the only way back if you lose your devices, and whoever has them can act as you.'),
        h('ol', { class: 'phrase' }, words.map((w) => h('li', {}, w)))
      ],
      action: 'I wrote them down',
      submit: () => true
    })
    if (!written) return
    const first = Math.floor(Math.random() * 6)
    const asked = [first, first + 1 + Math.floor(Math.random() * 6)]
    const saved = await dialog({
      title: 'Check your phrase',
      body: [
        h('p', {}, 'After this, the phrase is erased from this device and can’t be shown again.'),
        ...asked.map((i) => field(`Word ${i + 1}`, { name: 'word' + i, required: true, autocomplete: 'off', spellcheck: false }))
      ],
      action: 'Finish',
      submit(data) {
        if (asked.some((i) => data.get('word' + i).trim().toLowerCase() !== words[i])) {
          throw new Error('Those words do not match. Check what you wrote down')
        }
        return app.confirmPhrase().then(() => true)
      }
    })
    if (saved) toast('Your recovery phrase is saved')
    await refresh()
  }

  return {
    draw,
    savePhrase,
    reset: () => (page = null),
    // What the button that opens the panel shows. In a community it also has the role there.
    face: ({ name, key }, note = 'Profile and settings') => [face(name, key), h('span', { class: 'me-text' }, h('strong', {}, name), h('small', {}, note))]
  }
}
