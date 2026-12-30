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
  const ways = {
    jxa: () => copyFiles(app, files),
    jxaOne: () => copyFiles(app, files.slice(0, 1)),
    finder: () => run('osascript', ['-e', `tell application "Finder" to set the clipboard to (POSIX file "${files[0]}")`]),
    plain: () => run('osascript', ['-e', `set the clipboard to (POSIX file "${files[0]}")`])
  }
  for (const [name, copy] of Object.entries(ways)) {
    console.log('==', name, String(await copy()))
    console.log(run('osascript', ['-e', 'clipboard info']))
    console.log('types', run('osascript', ['-l', 'JavaScript', '-e', "ObjC.import('AppKit'); JSON.stringify(ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types))"]))
    console.log('electron', JSON.stringify(await app.evaluate(async ({ clipboard }) => (await clipboard.read()).map((i) => i.types)).catch((e) => e.message)))
    for (const how of ['webContents', 'key', 'focused']) {
      await page.evaluate(() => { window.seen = []; const i = document.querySelector('input'); i && i.focus() })
      if (how === 'key') await page.keyboard.press('ControlOrMeta+v')
      else await app.evaluate(({ BrowserWindow, app }, f) => { const w = BrowserWindow.getAllWindows()[0]; if (f) { app.focus({ steal: true }); w.focus() } w.webContents.paste() }, how === 'focused')
      await page.waitForTimeout(700)
      console.log(how, JSON.stringify(await state()), JSON.stringify(await page.evaluate(() => window.seen)))
    }
  }
  await app.close()
})().catch((e) => { console.error(e); process.exit(1) })
