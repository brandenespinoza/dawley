// Changing a single text where it is shown, and the panel about oneself, in the real app.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom, person, until } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-editing-'))

async function main() {
  const testnet = await createTestnet(4)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const problems = []
  let app = null
  let ana = null
  try {
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'dark' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const item = (name) => page.getByRole('menuitem', { name, exact: true })
    const field = (name) => page.getByRole('textbox', { name, exact: true })
    const dialog = page.locator('dialog')
    const press = (key) => page.keyboard.press(key)
    const type = (text) => page.keyboard.type(text)
    const add = async (where, what, name) => {
      await button('Add to ' + where).click()
      await item('New ' + what).click()
      await dialog.getByLabel('Name', { exact: true }).fill(name)
      return () => dialog.getByRole('button', { name: 'Create' }).click().then(() => dialog.waitFor({ state: 'detached' }))
    }

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await (await add('Rooms', 'room', 'General'))()
    await (await add('Rooms', 'section', 'The building'))()
    const create = await add('The building', 'channel', 'News')
    await dialog.getByLabel('Let members comment on posts').uncheck()
    await create()
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Website')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')
    const roomOf = async (name) => (await ana.state()).rooms.find((r) => r.name === name)
    const general = (await roomOf('General')).id
    await page.locator('.row', { hasText: 'General' }).click()
    await page.locator('.room-title h1', { hasText: 'General' }).waitFor()

    // Something arrives in the middle of every text: what was typed stays, and so does the cursor.
    let count = 0
    const meanwhile = async (box, first, rest) => {
      await press('ControlOrMeta+A')
      await type(first)
      const text = 'Meanwhile ' + ++count
      // A new code, member name and message redraw the lists around the field.
      await page.evaluate((label) => window.bridge.call('createInvite', { label }, localStorage.getItem('community')), 'Code ' + count)
      await ana.send({ room: general, text })
      await page.locator('.message .text', { hasText: text }).waitFor()
      await page.locator(`.row[title*="${text}"]`).waitFor()
      await type(rest)
      assert.equal(await box.inputValue(), first + rest, 'the text is still there')
      assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'and so is the cursor')
    }

    await button('Edit label of Website').click()
    await meanwhile(field('Label of Website'), 'Our web', 'site')
    await page.locator('.side', { hasText: 'Code 1' }).waitFor()
    await shot('1-label')
    await button('Save').click()
    await button('Edit label of Our website').waitFor()
    await button('Copy Code 1').waitFor()

    await button('Manage The building').click()
    await item('Rename section').click()
    await meanwhile(field('Name of the section'), 'The ', 'house')
    await shot('2-section')
    await press('Enter')
    await page.locator('.section-title', { hasText: 'The house' }).waitFor()

    await button('About General').click()
    await button('Edit name').click()
    await meanwhile(field('Name'), 'Every', 'body')
    await press('Enter')
    await page.locator('.room-title h1', { hasText: 'Everybody' }).waitFor()
    await page.getByText('Add a description').waitFor()
    await button('Edit description').click()
    await meanwhile(field('Description'), 'Talk about', ' anything.')
    await press('Shift+Enter')
    await type('Be kind.')
    await shot('3-description')
    await press('Enter')
    await page.locator('.side .description p', { hasText: /anything\.\s*Be kind\./ }).waitFor()

    // In another room, it is about that one.
    await button('Edit name').click()
    await type('Nothing of this')
    await page.locator('.row', { hasText: 'News' }).click()
    await page.getByRole('heading', { name: 'News', level: 3 }).waitFor()
    assert.equal(await page.locator('.editing').count(), 0)

    // A channel without comments keeps it that way when it gets another name.
    await button('Edit name').click()
    await press('ControlOrMeta+A')
    await type('Announcements')
    await press('Enter')
    await until(() => roomOf('Announcements'), 'the new name arrives')
    const channel = await roomOf('Announcements')
    assert.equal(channel.comments, false, 'comments stay off')
    assert.ok(channel.section, 'it stays in its section')
    await button('Manage Announcements').click()
    await item('Channel settings').click()
    assert.equal(await dialog.getByRole('textbox').count(), 0, 'name and description are not here')
    assert.equal(await dialog.getByLabel('Let members comment on posts').isChecked(), false)
    await dialog.getByRole('button', { name: 'Save' }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('heading', { name: 'Announcements', level: 3 }).count(), 1)

    await page.locator('.row', { hasText: 'Everybody' }).click()
    await page.locator('.community-name').click()
    await item('Community settings').click()
    await button('Edit community name').click()
    await meanwhile(field('Community name'), 'Oak', ' Street')
    // What can't be saved stays in the field.
    await press('ControlOrMeta+A')
    await type('   ')
    await press('Enter')
    await page.locator('#toast.visible').waitFor()
    assert.equal(await field('Community name').inputValue(), '   ')
    // The count only shows near the limit.
    const counted = page.locator('.editing small')
    assert.equal(await counted.textContent(), '')
    await field('Community name').fill('x'.repeat(60))
    assert.equal(await counted.textContent(), '60 of 64')
    await shot('4-count')
    await press('Escape')
    await page.locator('.settings', { hasText: 'Maple Street' }).waitFor()

    // The panel about oneself, with the keyboard only.
    await page.locator('.me').focus()
    await press('Enter')
    await button('Edit your name').focus()
    await press('Enter')
    await meanwhile(field('Your name'), 'Dana', ' Foxe')
    await press('Tab')
    assert.equal(await button('Cancel').evaluate((el) => el === document.activeElement), true)
    await press('Tab')
    await press('Enter')
    await page.locator('.me', { hasText: 'Dana Foxe' }).waitFor()
    await until(() => button('Edit your name').evaluate((el) => el === document.activeElement), 'the focus is on the pencil again')
    await button('Edit about you').focus()
    await press('Enter')
    await meanwhile(field('About you'), 'I water ', 'the plants.')
    await press('Enter')
    await page.locator('p.bio', { hasText: 'I water the plants.' }).waitFor()

    // It is the same on every screen, except for the role in this community.
    const settings = () => page.locator('.settings').innerText()
    const card = () => page.locator('.person h3, .person p.bio').allInnerTexts()
    const here = [await settings(), await card()]
    await button('Home').click()
    await page.locator('.me').click()
    await page.locator('#you-devices').waitFor()
    assert.deepEqual([await settings(), await card()], here, 'at Home')
    await page.locator('.rail').getByRole('button', { name: /^Messages/ }).click()
    if (!(await page.locator('#you-devices').isVisible())) await page.locator('.me').click()
    await page.locator('#you-devices').waitFor()
    assert.deepEqual([await settings(), await card()], here, 'beside private messages')
    await button('Edit your name').click()
    await shot('5-you')

    // A finger needs more room than a pointer.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await until(() => page.evaluate(() => matchMedia('(hover: none)').matches), 'nothing hovers')
    for (const el of await page.locator('.editable .icon-button').all()) {
      const { width, height } = await el.boundingBox()
      assert.ok(width >= 42 && height >= 42, `${width} x ${height}`)
    }
    await shot('6-touch')

    assert.deepEqual(problems, [])
    console.log('ok: texts can be changed where they are')
  } finally {
    if (app) await app.close().catch(() => {})
    if (ana) await ana.close()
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
