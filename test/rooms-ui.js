// The banner, profile cards, and the lists of what was shared in a room, in the real app.
// Screenshots go to the folder given as the first argument.
const { _electron } = require('playwright-core')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { inviteFrom, person, until, addRoom } = require('./helpers')

const shots = process.argv[2]
const root = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-rooms-'))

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
    let page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const item = (name) => page.getByRole('menuitem', { name, exact: true })
    const dialog = page.locator('dialog')

    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Dana Fox')
    await start.getByRole('button', { name: 'Create community' }).click()
    await addRoom(page, 'General')
    await addRoom(page, 'Announcements', 'channel')

    // The banner.
    await page.locator('.community-name').click()
    await item('Community settings').click()
    const drawing = await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 1600 })
      const pen = canvas.getContext('2d')
      // Noise is the hardest thing to make small.
      const noise = pen.createImageData(1600, 1600)
      for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 256
      pen.putImageData(noise, 0, 0)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const chooser = page.waitForEvent('filechooser')
    await button('Add banner').click()
    await (await chooser).setFiles({ name: 'street.png', mimeType: 'image/png', buffer: Buffer.from(drawing, 'base64') })
    await dialog.getByAltText('Preview').waitFor()
    await dialog.getByRole('button', { name: 'Save' }).click()
    const banner = page.locator('.sidebar .banner img')
    await banner.waitFor()
    assert.equal(await banner.evaluate((img) => img.decode().then(() => [img.naturalWidth, img.naturalHeight].join())), '960,456')
    await shot('1-banner')

    // The theme. The arrow keys only move, and a choice is for everybody.
    const themes = page.getByRole('radiogroup', { name: 'Theme' })
    const theme = (name) => themes.getByRole('radio', { name, exact: true })
    const shown = () => page.evaluate(() => document.documentElement.dataset.theme)
    const kept = () => page.evaluate(async () => (await window.bridge.call('state', {})).result.communities[0].theme)
    await themes.waitFor() // once the community has the rules for it
    assert.deepEqual(await themes.getByRole('radio').allTextContents(), ['DawleyDefault', 'Harbor', 'Pine', 'Clay', 'Iris', 'Lagoon', 'Marigold', 'Plum', 'Sky'])
    assert.equal(await kept(), null)
    assert.equal(await themes.getByRole('radio', { checked: true }).getAttribute('id'), 'theme-dawley', 'the default')
    await theme('Pine').click()
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'pine')
    await themes.getByRole('radio', { name: 'Pine', checked: true }).waitFor()
    assert.equal(await page.evaluate(() => document.activeElement.id), 'theme-pine')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'theme-iris')
    assert.equal(await kept(), 'pine')
    await page.keyboard.press('Space')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'iris')
    await themes.getByRole('radio', { name: 'Iris', checked: true }).waitFor()
    await shot('1-theme')
    // Dawley's own pages don't have it.
    await page.locator('.rail').getByRole('button', { name: 'Home' }).click()
    await page.locator('.home-body').waitFor()
    assert.equal(await shown(), undefined)
    await page.locator('.rail').getByRole('button', { name: 'Maple Street' }).click()
    await page.locator('.community-name').click()
    await item('Community settings').click()
    assert.equal(await shown(), 'iris')

    // What was shared in a room.
    await page.locator('.members-button').click()
    const code = await inviteFrom(app, page, 'Website')
    ana = await person(path.join(dir, 'ana'), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    await ana.open()
    await ana.join({ invite: code, name: 'Ana Ruiz' })
    await until(async () => (await ana.state()).status === 'ready' && !(await ana.state()).locked, 'Ana joins')
    const room = (await ana.state()).rooms.find((r) => r.name === 'General').id
    const files = [['flyer.png', 'image/png'], ['agenda.pdf', 'application/pdf']].map(([name, type]) => {
      fs.writeFileSync(path.join(dir, name), Buffer.from(drawing.slice(0, 40000), 'base64'))
      return { path: path.join(dir, name), name, type }
    })
    const png = await page.evaluate(() => Object.assign(document.createElement('canvas'), { width: 300, height: 200 }).toDataURL('image/png').split(',')[1])
    fs.writeFileSync(files[0].path, Buffer.from(png, 'base64'))
    await ana.send({ room, text: 'Flyer and agenda, more on https://example.org/meeting.', files })
    for (let i = 0; i < 25; i++) await ana.send({ room, text: `Message ${i}\nwith\nfour\nlines` })

    await page.locator('.row', { hasText: 'General' }).click()
    await page.locator('.text', { hasText: 'Message 24' }).waitFor()
    await button('About General').click()
    await page.getByRole('heading', { name: 'About this room' }).waitFor()
    const thumb = page.getByRole('button', { name: /^flyer\.png, from Ana Ruiz/ })
    await thumb.locator('img').waitFor() // the message list loaded it
    await shot('2-pictures')
    await thumb.click()
    await page.locator('dialog.viewer').getByRole('button', { name: 'Show the message' }).click()
    await page.locator('.message.flash', { hasText: 'Flyer and agenda' }).waitFor()
    await button('Files').click()
    await page.getByTitle('Save agenda.pdf (').waitFor()
    assert.equal(await page.locator('.shared').count(), 1)
    await shot('3-files')
    await button('Links').click()
    assert.equal(await page.locator('.shared a').getAttribute('href'), 'https://example.org/meeting')
    await shot('4-links')
    await page.locator('.row', { hasText: 'Announcements' }).click()
    await page.getByText('No links here yet.').waitFor()
    await page.getByRole('heading', { name: 'About this channel' }).waitFor()

    // Profile cards.
    await ana.setProfile({ name: 'Ana Ruiz', ts: (await ana._self()).profile.ts + 1, bio: 'I fix bikes. See https://example.org/bikes', bioTime: Date.now() })
    await page.locator('.row', { hasText: 'General' }).click()
    await button('Close').click()
    await page.locator('.byline .name', { hasText: 'Ana Ruiz' }).first().click()
    const card = page.locator('.person')
    await card.getByText('I fix bikes.').waitFor()
    assert.equal(await card.locator('.role').textContent(), 'Member')
    assert.equal(await card.getByRole('link').getAttribute('href'), 'https://example.org/bikes')
    await shot('5-card')
    const theirs = card.locator('.theirs')
    await theirs.getByRole('button', { name: 'Files' }).click()
    await theirs.getByText('agenda.pdf').waitFor()
    await theirs.getByRole('button', { name: 'Links' }).click()
    await theirs.getByRole('link').first().waitFor()
    assert.ok((await theirs.getByRole('link').evaluateAll((all) => all.map((a) => a.href))).includes('https://example.org/meeting'))
    await theirs.getByRole('button', { name: 'Pictures' }).click()
    await theirs.locator('.thumb').click()
    await page.locator('dialog.viewer').getByRole('button', { name: 'Show the message' }).click()
    await page.locator('.messages .text', { hasText: 'Flyer and agenda' }).waitFor()
    await button('Manage Ana Ruiz').click()
    await item('Remove their text').click()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await card.getByText('I fix bikes.').waitFor({ state: 'detached' })
    // Dana runs the community, so the two can't block each other.
    await card.getByRole('button', { name: 'Message' }).waitFor()
    assert.equal(await card.getByRole('button', { name: 'Block' }).count(), 0)

    // From the members and back, and the person's own.
    await page.locator('.members-button').click()
    await page.locator('.members .name', { hasText: 'Dana Fox' }).click()
    await button('Edit about you').click()
    const words = card.getByLabel('About you', { exact: true })
    await words.fill('I run this place.')
    await page.keyboard.press('Escape')
    await card.getByText('Add a few words about you').waitFor()
    await button('Edit about you').click()
    await words.fill('I run this')
    // What arrives meanwhile does not take the text away.
    await ana.send({ room, text: 'Meanwhile' })
    await page.locator('.text', { hasText: 'Meanwhile' }).waitFor()
    await card.getByText('No pictures here yet.').waitFor()
    await words.pressSequentially(' place.')
    await page.keyboard.press('Shift+Enter')
    await words.pressSequentially('Ask me anything.')
    await shot('7-editing')
    await page.keyboard.press('Enter')
    await card.locator('p.bio', { hasText: /I run this place\.\s*Ask me anything\./ }).waitFor()
    await button('Edit about you').click()
    await words.fill('I run this place.')
    await button('Save').click()
    await card.locator('p.bio', { hasText: /^I run this place\.$/ }).waitFor()
    await button('Edit your name').click()
    await card.getByLabel('Your name', { exact: true }).fill('Dana Foxe')
    await page.keyboard.press('Enter')
    await card.getByRole('heading', { name: 'Dana Foxe' }).waitFor()
    await page.locator('.me', { hasText: 'Dana Foxe' }).waitFor()
    const pick = page.waitForEvent('filechooser')
    await button('Add your picture').click()
    await (await pick).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await dialog.getByRole('button', { name: 'Save' }).click()
    await card.locator('.own-picture img').waitFor()
    await button('Change your picture').click()
    await item('Remove picture').click()
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await button('Add your picture').waitFor()
    await card.locator('.own-picture .avatar', { hasText: 'DF' }).waitFor()
    await page.locator('.me .avatar', { hasText: 'DF' }).waitFor()
    await shot('8-own-card')
    await until(async () => (await ana.state()).members.some((m) => m.bio === 'I run this place.'), 'Ana sees it')
    await button('Back').click()
    await page.getByRole('heading', { name: 'Members', exact: true }).first().waitFor()

    // In a private conversation.
    await page.locator('.members .name', { hasText: 'Ana Ruiz' }).click()
    await card.getByRole('button', { name: 'Message' }).click()
    await page.locator('.chat-panel', { hasText: 'Your first message is a request' }).waitFor()
    await button('About Ana Ruiz').click()
    await card.getByRole('button', { name: 'Maple Street' }).waitFor()
    assert.equal(await card.getByRole('button', { name: 'Message' }).count(), 0, 'it is open already')
    await shot('6-card-private')
    await card.getByRole('button', { name: 'Maple Street' }).click()
    await page.locator('.community-name').waitFor()

    // Light and dark. The choice is still there after a restart.
    const ground = (isDark) => page.waitForFunction((isDark) => {
      const canvas = document.createElement('canvas').getContext('2d')
      canvas.fillStyle = getComputedStyle(document.body).backgroundColor
      canvas.fillRect(0, 0, 1, 1)
      return canvas.getImageData(0, 0, 1, 1).data[0] < 128 === isDark
    }, isDark)
    const [light, dark] = [false, true]
    await page.emulateMedia({ colorScheme: null })
    await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
    await ground(light)
    await button('Switch to dark mode').click()
    await ground(dark)
    await button('Switch to light mode').waitFor()
    await shot('9-dark')
    await app.close()
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: null })
    page = await app.firstWindow()
    await ground(dark)
    await button('Switch to light mode').click()
    await ground(light)
    await page.locator('.me').click()
    await page.locator('#look-system').click()
    await until(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource === 'system'), 'the computer decides again')

    assert.deepEqual(problems, [])
    console.log('The banner, lists and profile cards work.')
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
