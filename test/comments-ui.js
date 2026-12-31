// The comments on channel posts in the real app: folded below their post, one level deep, also with very
// many of them, with replies by older versions, and in a narrow window that is used by touch.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { randomId } = require('../lib/crypto')
const { inviteFrom, person, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-comments-'))
const MANY = 400

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  let app = null
  let ana = null
  try {
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const dialog = page.locator('dialog')
    const list = page.locator('.messages')
    const post = (text) => page.locator('.message.post', { hasText: text })
    const comment = (text) => page.locator('.comments .message', { has: page.getByText(text, { exact: true }) })
    const comments = page.locator('.comments')
    const toggle = (text) => post(text).locator('.comments-link')
    const topOf = (row) => row.evaluate((el) => el.getBoundingClientRect().top)
    const isInView = (row) =>
      row.evaluate((el) => {
        const [box, view] = [el, el.closest('.messages')].map((e) => e.getBoundingClientRect())
        return box.top >= view.top - 1 && box.bottom <= view.bottom + 1
      })

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await button('Add to Channels').click()
    await page.getByRole('menuitem', { name: 'New channel' }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('Announcements')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.locator('.room-title h1', { hasText: 'Announcements' }).waitFor()
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Neighbors')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')
    await button('Close invite codes').click()
    const channel = (await ana.state()).rooms[0].id

    const write = async (text) => {
      await page.locator('.message-view > .composer textarea').fill(text)
      await page.keyboard.press('Enter')
      await post(text).waitFor()
    }
    await write('The street party is on Saturday')
    await write('The water is off on Monday')
    const idOf = (text) => until(async () => ((await ana.messages({ room: channel })).messages.find((m) => m.text === text) || {}).id, text)
    const party = await idOf('The street party is on Saturday')
    const water = await idOf('The water is off on Monday')

    // Nothing is open at first. With nothing to read, one can write at once.
    assert.equal(await comments.count(), 0)
    assert.equal(await toggle('street party').textContent(), 'Comment')
    assert.equal(await toggle('street party').getAttribute('aria-expanded'), 'false')
    await toggle('street party').click()
    await page.getByText('No comments yet.').waitFor()
    const box = comments.locator('textarea')
    await until(() => box.evaluate((el) => el === document.activeElement), 'the field has the focus')
    await page.keyboard.type('I bring the grill')
    await page.keyboard.press('Enter')
    await comment('I bring the grill').waitFor()
    assert.equal(await toggle('street party').textContent(), '1 comment')
    assert.equal(await toggle('street party').getAttribute('aria-expanded'), 'true')
    // It is between its post and the next one.
    assert.ok((await topOf(post('street party'))) < (await topOf(comment('I bring the grill'))))
    assert.ok((await topOf(comment('I bring the grill'))) < (await topOf(post('water is off'))))

    // People comment on the post, not on a comment.
    const grill = await until(async () => (await ana.messages({ room: channel, parent: party })).messages[0])
    await assert.rejects(ana.send({ room: channel, parent: party, reply: grill.id, text: 'Me too' }), /not reply to a comment/)
    assert.equal(await comment('I bring the grill').getByRole('button', { name: 'Reply' }).count(), 0)
    await comment('I bring the grill').hover()
    await comment('I bring the grill').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: 'Reply' }).count(), 0)
    await page.keyboard.press('Escape')
    // A reply from an older version still shows what it answers.
    await ana._appendSealed({ t: 'message', id: randomId(), room: channel, parent: party, reply: grill.id, ts: Date.now() }, { text: 'And I the sausages', files: [] })
    await comment('And I the sausages').locator('.quote', { hasText: 'I bring the grill' }).waitFor()
    await shot('1-open')

    // What is being written survives a new post and folding, and the field keeps the focus.
    await box.click()
    await page.keyboard.type('Who has')
    await ana.send({ room: channel, parent: party, text: 'What about chairs?' })
    await comment('What about chairs?').waitFor()
    await page.keyboard.type(' chairs?')
    assert.equal(await box.inputValue(), 'Who has chairs?')
    await toggle('street party').click()
    await comments.waitFor({ state: 'detached' })
    assert.equal(await toggle('street party').getAttribute('aria-expanded'), 'false')
    assert.ok(await toggle('street party').evaluate((el) => el === document.activeElement), 'the button keeps the focus')
    await toggle('street party').click()
    await comment('What about chairs?').waitFor()
    await until(async () => (await box.inputValue()) === 'Who has chairs?', 'the draft is back')
    await box.fill('')
    await toggle('street party').click()

    // Very many comments: the newest come first, and the others on request, without anything jumping.
    for (let i = 1; i <= MANY; i++) await ana.send({ room: channel, parent: water, text: 'Comment ' + i })
    await until(async () => (await toggle('water is off').textContent()) === `${MANY} comments`, 'all comments arrive')
    const before = Date.now()
    await toggle('water is off').click()
    await comment('Comment ' + MANY).waitFor()
    console.log(`${MANY} comments opened in ${Date.now() - before} ms`)
    assert.equal(await comments.locator('.message').count(), 20)
    assert.ok(await isInView(toggle('water is off')), 'the button stays in view')
    await shot('2-many')
    const older = button('Show older comments')
    await older.scrollIntoViewIfNeeded()
    const first = comment(`Comment ${MANY - 19}`)
    const at = await topOf(first)
    await older.click()
    await comment(`Comment ${MANY - 99}`).waitFor()
    assert.ok(Math.abs((await topOf(first)) - at) < 2, 'what was in view stays')
    await button('Hide comments').click()
    await comments.waitFor({ state: 'detached' })
    assert.ok(await isInView(toggle('water is off')))

    // A search result leads to a comment, also an old one, although the comments are folded.
    const search = page.getByPlaceholder(/Search/)
    await search.fill('sausages')
    await page.locator('.sidebar .row', { hasText: 'sausages' }).click()
    await page.locator('.comments .message.flash', { hasText: 'sausages' }).waitFor()
    assert.ok(await isInView(comment('And I the sausages')))
    await comment('And I the sausages').locator('.quote').click()
    await page.locator('.comments .own.flash', { hasText: 'I bring the grill' }).waitFor()
    const reveal = Date.now()
    await search.fill('Comment 151')
    await page.locator('.sidebar .row', { hasText: 'Comment 151' }).click()
    await page.locator('.comments .message.flash', { hasText: 'Comment 151' }).waitFor()
    console.log(`An older comment found in ${Date.now() - reveal} ms`)
    assert.ok(await isInView(comment('Comment 151')))
    await search.fill('')

    // Another room and back: everything is folded again.
    await button('Add to Rooms').click()
    await page.getByRole('menuitem', { name: 'New room' }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('General')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()
    assert.equal(await comments.count(), 0)
    await page.locator('.row', { hasText: 'Announcements' }).click()
    await post('street party').waitFor()
    assert.equal(await comments.count(), 0)

    // As narrow as on a phone, by touch.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 844, deviceScaleFactor: 2, mobile: false })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await until(() => page.evaluate(() => matchMedia('(hover: none)').matches), 'nothing hovers')
    assert.ok((await list.evaluate((el) => el.clientWidth)) < 420)
    const tap = async (target) => {
      await target.scrollIntoViewIfNeeded()
      const { x, y, width, height } = await target.boundingBox()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    assert.ok((await toggle('street party').boundingBox()).height >= 42)
    await tap(toggle('street party'))
    await comment('And I the sausages').waitFor()
    assert.ok(await box.evaluate((el) => el !== document.activeElement), 'no keyboard covers the comments')
    const outside = await list.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      return [...el.querySelectorAll('.comments, .comments *')]
        .filter((e) => !e.closest('.unseen, svg, .message-tools') && e.offsetParent)
        .filter((e) => e.getBoundingClientRect().left < left || e.getBoundingClientRect().right > right)
        .map((e) => e.className || e.tagName)
    })
    assert.deepEqual(outside, [])
    const tools = comment('And I the sausages').locator('.message-tools')
    await tap(comment('And I the sausages').locator('.text'))
    await until(() => tools.evaluate((el) => getComputedStyle(el).opacity === '1'), 'a tap shows the tools')
    await tap(tools.getByRole('button', { name: 'React' }))
    await tap(page.getByRole('menuitem', { name: '👍' }))
    await comment('And I the sausages').locator('.reaction.mine').waitFor()
    await shot('3-narrow')
    await tap(toggle('street party'))
    await comments.waitFor({ state: 'detached' })
    await cdp.send('Emulation.clearDeviceMetricsOverride')
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })

    // Turned off: what is there can still be read. The post takes them with it.
    await toggle('street party').click()
    const { id, name, about } = (await ana.state()).rooms.find((r) => r.id === channel)
    await page.evaluate(([args, community]) => window.bridge.call('editRoom', args, community), [{ id, name, about, comments: false }, await page.evaluate(() => localStorage.getItem('community'))])
    await comments.getByText('Comments are turned off in this channel.').waitFor()
    await comment('And I the sausages').waitFor()
    await post('street party').hover()
    await post('street party').getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Remove This Post' }).click()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await comments.waitFor({ state: 'detached' })

    assert.deepEqual(problems, [])
    console.log('Comments fold under their post.')
  } catch (err) {
    if (app && shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {})
    throw err
  } finally {
    if (ana) await ana.close()
    if (app) await app.close()
    await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
