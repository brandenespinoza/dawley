// Polls: the form that makes one, and how one looks in a conversation.
import { h, icon, iconButton, rich, dialog, field, when, time } from './dom.js'
import { shrinkPhoto } from './photos.js'

const MAX_OPTIONS = 12
const MINUTE = 60 * 1000
const LIMITS = [
  ['', 'No time limit'],
  [10 * MINUTE, '10 minutes'],
  [60 * MINUTE, '1 hour'],
  [8 * 60 * MINUTE, '8 hours'],
  [24 * 60 * MINUTE, '1 day'],
  [3 * 24 * 60 * MINUTE, '3 days'],
  [7 * 24 * 60 * MINUTE, '1 week'],
  ['custom', 'Choose a date and time']
]

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

// What the date input needs: local time, without a time zone.
function localTime(ts) {
  const d = new Date(ts)
  return new Date(ts - d.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16)
}

// ---- Making a poll ----

// Asks for a new poll and passes it to `create`. Resolves with null when the person cancels.
export function newPoll({ isPicture, create }) {
  const problem = h('p', { class: 'form-error', role: 'alert' })
  const rows = h('div', { class: 'poll-options-edit' })
  let options = []
  let preparing = 0 // photos that are being made smaller

  async function choose(check, wait) {
    problem.textContent = ''
    const { result, error } = await window.bridge.pickFiles()
    if (error !== undefined) problem.textContent = error
    if (error !== undefined || !result.length) return null
    preparing++
    wait()
    const file = await shrinkPhoto(result[0])
    preparing--
    if (!check || isPicture(file)) return file
    problem.textContent = 'Choose a picture'
    return null
  }

  // A button that holds one file: click to choose, click again to take it away.
  function filePicker(label, { pictures = false } = {}) {
    const el = h('button', { type: 'button', class: 'poll-file' })
    const picker = { el, file: null }
    const draw = () => {
      const name = picker.file ? `Remove ${picker.file.name}` : label
      el.replaceChildren(icon(picker.file ? 'close' : 'clip'), h('span', {}, picker.file ? picker.file.name : label))
      el.title = name
      el.setAttribute('aria-label', name)
    }
    const wait = () => {
      el.disabled = true
      el.querySelector('span').textContent = 'Preparing…'
    }
    el.addEventListener('click', async () => {
      picker.file = picker.file ? null : await choose(pictures, wait)
      el.disabled = false
      draw()
    })
    draw()
    return picker
  }

  function addOption(focus = true) {
    if (options.length >= MAX_OPTIONS) return
    const picker = filePicker('Picture', { pictures: true })
    const correct = h('input', { type: 'checkbox', class: 'poll-correct', title: 'Correct answer', 'aria-label': 'Correct answer', onchange: () => {
      // With a single answer, marking one unmarks the other.
      if (correct.checked && !multiple.checked) for (const o of options) if (o.correct !== correct) o.correct.checked = false
    } })
    const input = h('input', {
      type: 'text',
      maxLength: 100,
      placeholder: 'Option',
      onkeydown(e) {
        if (e.key !== 'Enter' || e.isComposing) return
        e.preventDefault()
        const next = options[options.indexOf(option) + 1]
        if (next) next.input.focus()
        else addOption()
      }
    })
    const option = { input, picker, correct }
    option.el = h('div', { class: 'poll-option-edit' }, correct, input, picker.el, iconButton('close', 'Remove this option', () => {
      options = options.filter((o) => o !== option)
      drawOptions()
    }))
    options.push(option)
    drawOptions()
    if (focus) input.focus()
  }

  function drawOptions() {
    rows.replaceChildren(...options.map((o) => o.el))
    options.forEach((o, i) => o.input.setAttribute('aria-label', `Option ${i + 1}`))
    more.disabled = options.length >= MAX_OPTIONS
    more.textContent = more.disabled ? `Up to ${MAX_OPTIONS} options` : 'Add an option'
  }

  const check = (label, { checked = false, onchange } = {}) => {
    const input = h('input', { type: 'checkbox', checked, onchange })
    input.row = h('label', { class: 'check' }, input, h('span', {}, label))
    return input
  }

  // Some settings rule others out.
  function settle() {
    addable.disabled = quiz.checked
    if (addable.disabled) addable.checked = false
    addable.row.classList.toggle('off', addable.disabled)
    rows.classList.toggle('quiz', quiz.checked)
    explanationPart.hidden = !quiz.checked
    if (!multiple.checked) {
      const marked = options.filter((o) => o.correct.checked)
      for (const o of marked.slice(1)) o.correct.checked = false
    }
    until.hidden = limit.value !== 'custom'
  }

  const more = h('button', { type: 'button', class: 'button quiet', onclick: () => addOption() })
  const media = filePicker('Attach a picture or file')
  const explanationMedia = filePicker('Attach a picture or file')
  const multiple = check('Allow multiple answers', { onchange: settle })
  const addable = check('Let others add options')
  const revote = check('Allow people to change their vote', { checked: true })
  const shuffle = check('Shuffle options for each person')
  const quiz = check('Quiz: mark correct answers', {
    onchange: () => {
      revote.checked = !quiz.checked
      settle()
    }
  })
  const hide = check('Hide results until the poll ends')
  const limit = h('select', { onchange: settle }, LIMITS.map(([value, label]) => h('option', { value }, label)))
  const now = Date.now()
  const until = h('input', { type: 'datetime-local', 'aria-label': 'End date and time', value: localTime(now + 24 * 60 * MINUTE), min: localTime(now), max: localTime(now + 31 * 24 * 60 * MINUTE) })
  const explanationPart = h(
    'div',
    { class: 'poll-part' },
    field('Explanation, shown after answering (optional)', { name: 'explanation', type: 'text', maxLength: 200 }),
    explanationMedia.el
  )

  addOption(false)
  addOption(false)
  settle()

  return dialog({
    title: 'New poll',
    body: [
      field('Question', { name: 'question', type: 'text', required: true, maxLength: 300 }),
      field('Description (optional)', { name: 'description', multiline: true, rows: 2, maxLength: 1024 }),
      media.el,
      h('div', { class: 'poll-part' }, h('strong', { class: 'poll-label' }, 'Options'), rows, more),
      h(
        'div',
        { class: 'poll-part' },
        h('strong', { class: 'poll-label' }, 'Settings'),
        addable.row,
        multiple.row,
        revote.row,
        shuffle.row,
        quiz.row
      ),
      explanationPart,
      h('label', { class: 'field' }, h('span', {}, 'Time limit'), limit),
      until,
      hide.row,
      problem
    ],
    action: 'Create poll',
    submit(data) {
      if (preparing) throw new Error('A picture is still being prepared. Try again in a moment')
      problem.textContent = ''
      let closes
      if (limit.value === 'custom') closes = new Date(until.value).getTime()
      else if (limit.value) closes = Date.now() + Number(limit.value)
      return create({
        question: data.get('question'),
        description: data.get('description'),
        file: media.file,
        options: options.map((o) => ({ text: o.input.value, file: o.picker.file, correct: quiz.checked && o.correct.checked })),
        multiple: multiple.checked,
        open: addable.checked,
        revote: revote.checked,
        shuffle: shuffle.checked,
        quiz: quiz.checked,
        explanation: quiz.checked ? data.get('explanation') : '',
        explanationFile: quiz.checked ? explanationMedia.file : null,
        hide: hide.checked,
        closes
      })
    }
  })
}

// ---- A poll in a conversation ----

const ticked = new Map() // poll id -> the options ticked, but not voted for yet
const peeking = new Set() // own polls whose results are shown before voting

const kindOf = (poll) => (poll.quiz ? 'Quiz' : 'Poll')

const isToday = (ts) => new Date(ts).toDateString() === new Date().toDateString()
const stamp = (ts) => (isToday(ts) ? time(ts) : `${when(ts)}, ${time(ts)}`)

// `redraw` draws this message again. `attachment` shows one of its files.
export function pollCard(m, { api, attempt, attachment, face, redraw }) {
  const poll = m.poll
  const peek = peeking.has(m.id)
  const voting = poll.canVote && !poll.voted && !peek
  const ticks = ticked.get(m.id) || new Set()
  if (!voting) ticked.delete(m.id)

  async function vote(choices) {
    if (await attempt(api.vote({ id: m.id, choices }).then(() => true))) {
      ticked.delete(m.id)
      peeking.delete(m.id)
      redraw()
    }
  }

  const submit = h('button', { type: 'button', class: 'button', disabled: ticks.size === 0, onclick: () => vote([...ticks]) }, 'Vote')
  const share = (o) => (poll.voters ? Math.round((o.votes / poll.voters) * 100) : 0)

  function choice(o) {
    if (!poll.multiple) {
      return h('button', { type: 'button', class: 'poll-choice', onclick: () => vote([o.id]) }, h('span', { class: 'poll-mark' }), h('span', { class: 'poll-text' }, o.text))
    }
    const box = h('input', {
      type: 'checkbox',
      checked: ticks.has(o.id),
      onchange: () => {
        if (box.checked) ticks.add(o.id)
        else ticks.delete(o.id)
        ticked.set(m.id, ticks)
        submit.disabled = ticks.size === 0
      }
    })
    return h('label', { class: 'poll-choice' }, box, h('span', { class: 'poll-text' }, o.text))
  }

  function outcome(o) {
    const wrong = poll.quiz && o.chosen && o.correct === false
    const mark = o.correct ? 'Correct answer' : wrong ? 'Wrong answer' : o.chosen ? 'Your vote' : ''
    const bar = h('span', { class: 'poll-bar' }, h('span', {}))
    bar.firstChild.style.width = poll.results ? share(o) + '%' : '0'
    return h(
      'div',
      { class: 'poll-result' + (o.correct ? ' correct' : wrong ? ' wrong' : '') },
      h('span', { class: 'poll-share' }, poll.results ? share(o) + '%' : ''),
      h(
        'span',
        { class: 'poll-text' },
        o.text,
        mark && h('span', { class: 'poll-chosen', title: mark, role: 'img', 'aria-label': mark }, icon(wrong ? 'close' : 'check')),
        poll.quiz && o.chosen && h('small', {}, ' Your answer')
      ),
      poll.results && h('small', { class: 'poll-count' }, String(o.votes)),
      poll.results && bar
    )
  }

  const notes = [poll.voters === 0 ? 'No votes yet' : plural(poll.voters, 'vote')]
  if (poll.closed) notes.push('Final results')
  else if (poll.closes) notes.push(`Ends ${isToday(poll.closes) ? 'at ' : ''}${stamp(poll.closes)}`)
  if (!poll.closed && poll.hide) notes.push('Results are shown when it ends')
  if (voting) notes.push('Everyone can see who voted for what')
  if (voting && poll.multiple) notes.push('Choose one or more')

  const link = (label, onclick) => h('button', { type: 'button', class: 'poll-link', onclick }, label)
  return h(
    'section',
    { class: 'poll', 'aria-label': `${kindOf(poll)}: ${poll.question}` },
    h('small', {}, kindOf(poll)),
    h('strong', { class: 'poll-question' }, poll.question),
    m.text && h('div', { class: 'text' }, rich(m.text)),
    poll.file !== null && attachment(poll.file),
    h(
      'div',
      { class: 'poll-options' },
      poll.options.map((o) =>
        h(
          'div',
          { class: 'poll-option' },
          o.file !== null && h('div', { class: 'poll-picture' }, attachment(o.file)),
          h('div', { class: 'poll-option-main' }, voting ? choice(o) : outcome(o), o.addedBy && h('small', {}, `Added by ${o.addedBy}`)),
          o.canDelete && iconButton('close', `Remove ${o.text}`, () => attempt(api.deleteOption({ id: m.id, option: o.id })))
        )
      )
    ),
    poll.explanation || poll.explanationFile !== null
      ? h('div', { class: 'poll-explanation' }, poll.explanation && h('p', {}, poll.explanation), poll.explanationFile !== null && attachment(poll.explanationFile))
      : null,
    h('small', {}, notes.join(' · ')),
    h(
      'div',
      { class: 'poll-actions' },
      voting && poll.multiple && submit,
      poll.canVote && poll.voted && link('Retract vote', () => vote([])),
      m.own && poll.canVote && !poll.voted && link(peek ? 'Back to voting' : 'View results', () => (peek ? peeking.delete(m.id) : peeking.add(m.id), redraw())),
      poll.results && poll.voters > 0 && link('Show votes', () => showVotes(m, api, attempt, face)),
      poll.canAdd && link('Add an option', () => addOption(m, api))
    )
  )
}

const addOption = (m, api) =>
  dialog({
    title: 'Add an option',
    body: [h('p', {}, m.poll.question), field('Option', { name: 'text', type: 'text', required: true, maxLength: 100 })],
    action: 'Add',
    submit: (data) => api.addOption({ id: m.id, text: data.get('text') })
  })

async function showVotes(m, api, attempt, face) {
  const options = await attempt(api.pollVoters({ id: m.id }))
  if (!options) return
  dialog({
    title: m.poll.question,
    body: options.map((o) =>
      h(
        'section',
        { class: 'poll-votes' },
        h('strong', {}, o.text),
        h('small', {}, plural(o.voters.length + o.hidden + o.erased, 'vote')),
        h('ul', {}, o.voters.map((v) => h('li', {}, face(v.name, v.key), h('span', {}, v.name), h('small', {}, stamp(v.ts))))),
        o.hidden > 0 && h('small', {}, `${plural(o.hidden, 'vote')} by people hidden from you`),
        o.erased > 0 && h('small', {}, `${plural(o.erased, 'vote')} by people who left and erased their content`)
      )
    )
  })
}

export const endPoll = (m, api) =>
  dialog({
    title: 'End this poll?',
    body: [h('p', {}, 'Nobody can vote any more, and everyone sees the results. This cannot be undone.')],
    action: 'End poll',
    submit: () => api.closePoll({ id: m.id })
  })
