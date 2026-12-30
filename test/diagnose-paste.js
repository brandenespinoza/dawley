const { _electron } = require('playwright-core')
const { execFileSync } = require('child_process')
const fs = require('fs'), os = require('os'), path = require('path')
const { copyFiles } = require('./helpers')
const run = (...a) => { try { return String(execFileSync(...a)).trim() } catch (e) { return 'failed: ' + e.stderr } }
;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-'))
  const files = ['a b.txt', 'c.png'].map((n) => (fs.writeFileSync(path.join(dir, n), 'x'), path.join(dir, n)))
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--storage', path.join(dir, 's')] })
  const page = await app.firstWindow()
  await page.waitForTimeout(4000)
  await page.evaluate(() => {
    window.seen = []
    document.addEventListener('paste', (e) => { e.preventDefault(); window.seen.push({ types: [...e.clipboardData.types], items: [...e.clipboardData.items].map((i) => [i.kind, i.type]), files: [...e.clipboardData.files].map((f) => [f.name, f.size, window.bridge ? 'bridge' : '']) }) }, true)
  })
  const state = () => page.evaluate(() => ({ focus: document.hasFocus(), active: document.activeElement.tagName }))
  const multi = `function run(files) {
    ObjC.import('AppKit')
    const board = $.NSPasteboard.generalPasteboard
    board.clearContents
    const list = $.NSMutableArray.alloc.init
    for (const file of files) list.addObject($.NSURL.fileURLWithPath(file))
    return String(board.writeObjects(list)) + list.count
  }`
  const legacy = `function run(files) {
    ObjC.import('AppKit')
    const board = $.NSPasteboard.generalPasteboard
    board.declareTypesOwner($(['NSFilenamesPboardType']), $())
    return String(board.setPropertyListForType($(files), 'NSFilenamesPboardType'))
  }`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  fs.writeFileSync(files[1], png)
  const ways = {
    jxa: () => copyFiles(app, files),
    png: () => copyFiles(app, [files[1]]),
    multi: () => run('osascript', ['-l', 'JavaScript', '-e', multi, ...files]),
    legacy: () => run('osascript', ['-l', 'JavaScript', '-e', legacy, ...files])
  }
  for (const [name, copy] of Object.entries(ways)) {
    console.log('==', name, String(await copy()))
    console.log('items', run('osascript', ['-l', 'JavaScript', '-e', "ObjC.import('AppKit'); const b = $.NSPasteboard.generalPasteboard; JSON.stringify([b.pasteboardItems.count, ObjC.deepUnwrap(b.propertyListForType('NSFilenamesPboardType')), ObjC.unwrap(b.pasteboardItems).map((i) => ObjC.unwrap(i.stringForType('public.file-url')))])"]))
    for (const how of ['webContents']) {
      await page.evaluate(() => { window.seen = []; const i = document.querySelector('input'); i && i.focus() })
      if (how === 'key') await page.keyboard.press('ControlOrMeta+v')
      else await app.evaluate(({ BrowserWindow, app }, f) => { const w = BrowserWindow.getAllWindows()[0]; if (f) { app.focus({ steal: true }); w.focus() } w.webContents.paste() }, how === 'focused')
      await page.waitForTimeout(700)
      console.log(how, JSON.stringify(await state()), JSON.stringify(await page.evaluate(() => window.seen)))
    }
  }
  await app.close()
})().catch((e) => { console.error(e); process.exit(1) })
