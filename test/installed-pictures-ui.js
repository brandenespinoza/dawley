// Checks pictures in a built app: two people with real windows, restarts, a second community, and
// optionally data from an older version.
// Usage: node test/installed-pictures-ui.js <path to the app's executable>
//   [--old <executable of an older version>] [--public] [--heic <file>] [--shots <folder>]
const path = require('path'),
  fs = require('fs'),
  os = require('os'),
  assert = require('assert')
const NEW = path.resolve(process.argv[2])
const opt = (n) => {
  const i = process.argv.indexOf(n)
  return i < 0 ? null : process.argv[i + 1]
}
const { _electron } = require('playwright-core')
const PHOTO = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCADIASwDASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAQDBf/EABcQAQADAAAAAAAAAAAAAAAAAAACAzP/xAAXAQEBAQEAAAAAAAAAAAAAAAAABQYE/8QAGhEBAAIDAQAAAAAAAAAAAAAAAAEFM3HB0f/aAAwDAQACEQMRAD8A54DjaQAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKquyklXq3DO+Qi2GWNegCkngAAAAAAAAAAAAAAALgGPaoAAAAAAAAAAAAAAABndlJKC9W4Z3yEWwyxr0AUk8AAAAAAAAAAAAAAAB//Z',
  'base64'
) // upright: red above, blue below; stored on its side
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pictures-installed-'))
const shots = opt('--shots'),
  OLD = opt('--old'),
  HEIC = opt('--heic')
if (shots) fs.mkdirSync(shots, { recursive: true })
const t0 = Date.now(),
  step = (s) => console.log('ok', s, ((Date.now() - t0) / 1000).toFixed(1) + 's')
const apps = {},
  problems = []
;(async () => {
  const testnet = process.argv.includes('--public') ? null : await require('hyperdht/testnet')(4)
  const launch = async (n, exe = NEW) => {
    const args = ['--storage', path.join(dir, n)]
    if (testnet)
      args.push('--bootstrap', testnet.bootstrap.map((b) => b.host + ':' + b.port).join(','))
    if (process.getuid && process.getuid() === 0) args.push('--no-sandbox')
    const a = await _electron.launch({ executablePath: exe, args })
    apps[n] = a
    await a.evaluate(({ clipboard }) => {
      clipboard.writeText = (t) => {
        globalThis.copied = t
      }
    })
    const v = await a.evaluate(({ app }) => app.getVersion())
    const p = await a.firstWindow()
    p.setDefaultTimeout(60000)
    p.on('pageerror', (e) => problems.push(n + ': ' + e.message))
    p.on('console', (m) => m.type() === 'error' && problems.push(n + ': ' + m.text()))
    console.log(n, 'opened', v)
    return p
  }
  const close = async (n) => {
    await apps[n].close()
    delete apps[n]
  }
  const button = (p, n) => p.getByRole('button', { name: n, exact: true }),
    item = (p, n) =>
      p.getByRole('menuitem', typeof n === 'string' ? { name: n, exact: true } : { name: n }),
    dialog = (p) => p.locator('dialog')
  const choose = async (p, press, file) => {
    const c = p.waitForEvent('filechooser')
    await press()
    await (await c).setFiles(file)
  }
  const upright = async (p, loc, what) => {
    const img = loc.first()
    await img.waitFor()
    const c = await img.evaluate(async (i) => {
      await i.decode()
      const k = document.createElement('canvas')
      k.width = k.height = 100
      const x = k.getContext('2d')
      x.drawImage(i, 0, 0, 100, 100)
      return [[...x.getImageData(50, 15, 1, 1).data], [...x.getImageData(50, 85, 1, 1).data]]
    })
    assert(
      c[0][0] > 150 && c[0][2] < 100 && c[1][2] > 150 && c[1][0] < 100,
      what + ' not upright ' + JSON.stringify(c)
    )
  }
  const shot = (p, n) => shots && p.screenshot({ path: path.join(shots, n + '.png') })
  const photo = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: PHOTO }
  const say = async (p, t) => {
    await p.locator('.conversation textarea').first().fill(t)
    await p.keyboard.press('Enter')
  }
  // What is typed while the dialog is still open goes nowhere.
  const save = async (p) => {
    await dialog(p).getByRole('button', { name: 'Save' }).click()
    await dialog(p).waitFor({ state: 'detached' })
  }
  const create = async (p, name, who) => {
    const f = p.locator('form', { hasText: 'Create community' })
    await f.getByLabel('Community name').fill(name)
    const w = f.getByLabel('Your name')
    if (await w.count()) await w.fill(who)
    await f.getByRole('button', { name: 'Create community' }).click()
  }
  const room = async (p) => {
    // Up to 0.4.1, there was a button for each.
    const [direct, add] = [button(p, 'New room'), button(p, 'Add to Rooms')]
    await direct.or(add).waitFor()
    if (await direct.count()) await direct.click()
    else {
      await add.click()
      await item(p, 'New room').click()
    }
    await dialog(p).getByLabel('Name', { exact: true }).fill('General')
    await dialog(p).getByRole('button', { name: 'Create' }).click()
    await dialog(p).waitFor({ state: 'detached' })
    await p.locator('.room-title h1', { hasText: 'General' }).waitFor()
  }
  const icon = (p) => p.locator('.rail .tile .avatar:not(.mailbox)')
  try {
    let o = await launch('owner', OLD ? path.resolve(OLD) : NEW)
    await create(o, 'Maple Street', 'Dana Fox')
    await room(o)
    await say(o, 'Hello from before')
    await o.getByText('Hello from before').first().waitFor()
    if (OLD) {
      await close('owner')
      o = await launch('owner')
      await o.locator('.row', { hasText: 'General' }).click()
      await o.getByText('Hello from before').first().waitFor()
      step('community from the old version opens')
    }
    const settings = async () => {
      await o.locator('.community-name').click()
      await item(o, 'Community settings').click()
    }
    await settings()
    await choose(o, () => button(o, 'Add community icon').click(), {
      name: 'x.png',
      mimeType: 'image/png',
      buffer: Buffer.from('nope')
    })
    await o.locator('#toast.visible', { hasText: 'can’t be used' }).waitFor()
    step('a file that is no picture gives a message')
    if (HEIC) {
      await o.locator('#toast.visible').waitFor({ state: 'detached' })
      await choose(o, () => button(o, 'Add community icon').click(), HEIC)
      const r = await Promise.race([
        o
          .locator('#toast.visible', { hasText: 'can’t be used' })
          .waitFor()
          .then(() => 'message'),
        dialog(o)
          .getByAltText('Preview')
          .waitFor()
          .then(() => 'accepted')
      ])
      console.log('HEIC:', r)
      if (r === 'accepted') await dialog(o).getByRole('button', { name: 'Cancel' }).click()
    }
    await choose(o, () => button(o, 'Add community icon').click(), photo)
    await upright(o, dialog(o).getByAltText('Preview'), 'preview')
    await shot(o, '1-preview')
    await save(o)
    await upright(o, icon(o).locator('img'), 'icon')
    step('icon, upright')
    await o.locator('.me').click()
    await choose(o, () => button(o, 'Add your picture').click(), photo)
    await save(o)
    await upright(o, o.locator('.me .avatar img'), 'own')
    step('own picture')
    await o.locator('.members-button').click()
    await button(o, 'Invite people').click()
    await button(o, 'New invite code').click()
    await dialog(o).getByLabel('Label').fill('Web')
    await dialog(o).getByRole('button', { name: 'Create code' }).click()
    await button(o, 'Copy Web').click()
    let code
    while (!(code = await apps.owner.evaluate(() => globalThis.copied))) await o.waitForTimeout(50)
    let a = await launch('ana')
    await a.getByLabel('Invite code').fill(code)
    await a.locator('form').first().getByLabel('Your name').fill('Ana Ruiz')
    await button(a, 'Join').click()
    await a.locator('.row', { hasText: 'General' }).click()
    await upright(a, icon(a).locator('img'), 'icon for Ana')
    await upright(a, a.locator('.message .avatar img'), 'Dana for Ana')
    step('the second person sees both')
    await a.locator('.me').click()
    await choose(a, () => button(a, 'Add your picture').click(), photo)
    await save(a)
    await say(a, 'Hi Dana')
    const fromAna = o.locator('.message', { hasText: 'Hi Dana' }).locator('.avatar')
    await o.locator('.row', { hasText: 'General' }).click()
    await upright(o, fromAna.locator('img'), 'Ana for Dana')
    await shot(o, '2-both')
    step('the owner sees hers')
    await close('ana')
    await close('owner')
    o = await launch('owner')
    a = await launch('ana')
    for (const p of [o, a]) {
      await p.locator('.row', { hasText: 'General' }).click()
      await upright(p, icon(p).locator('img'), 'icon after restart')
      await p.getByText('Hi Dana').first().waitFor()
    }
    await upright(
      o,
      o.locator('.message', { hasText: 'Hi Dana' }).locator('.avatar img'),
      'after restart'
    )
    await upright(
      a,
      a.locator('.message', { hasText: 'Hello from before' }).locator('.avatar img'),
      'after restart'
    )
    step('both still there after restarting both')
    await say(a, 'Back again')
    await o.getByText('Back again').first().waitFor()
    await o.locator('.members-button').click()
    await button(o, 'Manage Ana Ruiz').click()
    await item(o, 'Remove their picture').click()
    await dialog(o).getByRole('button', { name: 'Remove' }).click()
    await o.locator('.message', { hasText: 'Back again' }).locator('.avatar', { hasText: 'AR' }).waitFor()
    await a.locator('.me .avatar', { hasText: 'AR' }).waitFor()
    step('removed for everyone')
    await a.locator('.me').click()
    // It is still hers, only not shown in this community.
    await button(a, 'Change your picture').click()
    await choose(a, () => item(a, 'Choose another picture').click(), photo)
    await save(a)
    await o.locator('.message', { hasText: 'Back again' }).locator('.avatar img').first().waitFor()
    step('she chose another one')
    await settings()
    await button(o, 'Change community icon').click()
    await item(o, 'Remove picture').click()
    await dialog(o).getByRole('button', { name: 'Remove' }).click()
    await a.locator('.rail .tile .avatar:not(.mailbox)', { hasText: 'MS' }).waitFor()
    step('icon removed for both')
    await button(o, 'Add a community').click()
    await create(o, 'Second Place', '')
    await room(o)
    await say(o, 'In another community')
    await upright(o, o.locator('.me .avatar img'), 'second community')
    await shot(o, '3-second')
    step('own picture in a second community')
    const real = problems.filter((p) => !/createImageBitmap|decoded/.test(p))
    assert.deepEqual(real, [])
    console.log('ALL PASSED')
  } catch (e) {
    console.error('problems', problems)
    for (const [n, x] of Object.entries(apps))
      if (shots)
        await (
          await x.firstWindow()
        )
          .screenshot({ path: path.join(shots, 'failure-' + n + '.png') })
          .catch(() => {})
    throw e
  } finally {
    for (const x of Object.values(apps)) await x.close().catch(() => {})
    if (testnet) await testnet.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
