// Checks in the real app that it keeps copies of files, so that somebody gets one after its sender
// went offline, and the settings for that. Also starts the app as version 0.1.3 did at login.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-available-'))

async function main() {
  const testnet = await createTestnet(4)
  const problems = []
  const peers = new Set()
  let app = null
  const open = async (name) => {
    const p = await person(path.join(dir, name), { bootstrap: testnet.bootstrap, maintainDelay: 300 })
    peers.add(p)
    await p.open()
    return p
  }
  const stop = (p) => (peers.delete(p), p.close())
  const ready = (p) => until(async () => (await p.state()).status === 'ready' && !(await p.state()).locked, 'ready')
  const launch = async (...more) => {
    const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
    const args = [root, '--storage', path.join(dir, 'owner'), '--bootstrap', bootstrap, ...more]
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    app = await _electron.launch({ executablePath: require('electron'), args, colorScheme: 'light' })
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => problems.push(err.message))
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()))
    return page
  }
  const settings = async (page) => {
    await page.locator('.community-name').click()
    await page.getByRole('menuitem', { name: 'Support this community' }).click()
    return page.getByRole('switch', { name: 'Keep copies of files' })
  }

  try {
    let page = await launch()
    const shot = (name) => shots && page.screenshot({ path: path.join(shots, name + '.png') })
    const start = page.locator('form', { hasText: 'Create community' })
    await start.getByLabel('Community name').fill('Maple Street')
    await start.getByLabel('Your name').fill('Branden')
    await start.getByRole('button', { name: 'Create community' }).click()
    await page.getByRole('button', { name: /member/ }).click()
    const invite = await inviteFrom(app, page, 'Neighbors')
    await page.getByRole('button', { name: 'New room' }).click()
    await page.locator('dialog').getByLabel('Name').fill('General')
    await page.locator('dialog').getByRole('button', { name: 'Create' }).click()
    const ana = await open('ana')
    await ana.join({ invite, name: 'Ana' })
    await ready(ana)

    let toggle = await settings(page)
    assert.equal(await toggle.isChecked(), true, 'it is on at first')
    await toggle.click()
    await shot('1-turn-off')
    await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await toggle.isChecked(), true, 'nothing changed')
    await toggle.click()
    await page.locator('dialog').getByRole('button', { name: 'Stop and erase' }).click()
    await page.locator('#copies-on:not(:checked)').waitFor()
    await toggle.click()
    await shot('1-turn-on')
    await page.locator('dialog').getByRole('button', { name: 'Keep copies' }).click()
    await page.locator('#copies-on:checked').waitFor()
    const slider = page.getByRole('slider', { name: 'Space for files' })
    assert.equal(await slider.getAttribute('aria-valuetext'), '5 GB')
    await slider.press('End')
    await page.locator('#copies-value', { hasText: 'Unlimited' }).waitFor()
    await slider.press('Home')
    await page.locator('#copies-value', { hasText: '1 GB' }).waitFor()
    await page.locator('#copies-max[aria-valuetext="1 GB"]').waitFor()

    const room = (await until(async () => (await ana.state()).rooms.find((r) => r.name === 'General'), 'the room')).id
    const file = path.join(dir, 'plan.pdf')
    fs.writeFileSync(file, 'the plan')
    const id = await ana.send({ room, text: 'the plan', files: [{ path: file, name: 'plan.pdf', type: 'application/pdf' }] })
    await page.getByRole('button', { name: /plan.pdf/ }).waitFor()
    await page.getByRole('img', { name: 'My files: 0 B, Files from others: 64 KB, Free: 1 GB' }).waitFor()
    await shot('2-on')
    // Moving the slider only shows what would happen.
    const look = await page.evaluate(() => {
      const slider = document.querySelector('#copies-max')
      slider.value = slider.max
      slider.dispatchEvent(new Event('input'))
      return [document.querySelector('#copies-value').textContent, document.querySelector('.copies').dataset.sliding]
    })
    assert.deepEqual(look, ['Unlimited', 'yes'])
    await shot('3-moving')
    await slider.press('Home')
    await page.locator('.copies:not([data-sliding]) #copies-value', { hasText: '1 GB' }).waitFor()
    await stop(ana)
    const ben = await open('ben')
    await ben.join({ invite, name: 'Ben' })
    await ready(ben)
    const out = path.join(dir, 'out.pdf')
    await until(() => ben.saveFile({ id, index: 0, to: out }).then(() => true), 'Ben gets the file')
    assert.equal(fs.readFileSync(out, 'utf8'), 'the plan')

    // Version 0.1.3 started without a window at login and after updates. This one always has one.
    await app.close()
    page = await launch('--background', '--tried-update=0.1.4')
    toggle = await settings(page)
    assert.equal(await toggle.isChecked(), true, 'it stays on')
    assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), '1 GB')
    await toggle.click()
    await page.locator('dialog').getByRole('button', { name: 'Stop and erase' }).click()
    await page.locator('#copies-on:not(:checked)').waitFor()
    assert.deepEqual(problems, [])
    console.log('ok')
  } finally {
    if (app) await app.close().catch(() => {})
    for (const p of peers) await p.close()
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
