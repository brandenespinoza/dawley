const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, shell } = require('electron')
const { parseArgs } = require('util')
const childProcess = require('child_process')
const fs = require('fs')
const path = require('path')
const FramedStream = require('framed-stream')
// Windows would open a black window for a program like the chat backend. PearRuntime can't pass this on.
const { spawn } = childProcess
childProcess.spawn = (file, args, options) => spawn(file, args, { windowsHide: true, ...options })
const PearRuntime = require('pear-runtime')
const { Updates } = require('./updates')

// The only place that has the app's name. Nothing that is stored or sent depends on it.
const { productName: APP_NAME, version, updates: source } = require('../package.json')

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', hif: 'image/heif',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm', mp3: 'audio/mpeg',
  m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', weba: 'audio/webm', zip: 'application/zip'
}

const { values: flags } = parseArgs({
  args: process.argv.slice(app.isPackaged ? 1 : 2),
  options: { storage: { type: 'string' }, bootstrap: { type: 'string' } },
  strict: false
})

app.setName(APP_NAME)
// Ties notifications and the taskbar to the shortcut that the installer makes. It is the `appId` in
// electron-builder.yml, and must never change.
if (process.platform === 'win32') app.setAppUserModelId('app.p2p-community.desktop')
// This stays the same if the app gets another name, so that nobody loses their data. Not in the folder
// that Windows can copy to other computers at work, because two copies of a person's data break it.
const dataHome = (process.platform === 'win32' && process.env.LOCALAPPDATA) || app.getPath('appData')
app.setPath('userData', path.join(dataHome, 'p2p-community'))
// A separate storage folder makes a separate person, so two copies can run side by side.
if (typeof flags.storage === 'string') app.setPath('userData', path.resolve(flags.storage))

let win = null
let worker = null
let workerExit = null
let nextId = 1
let quitting = false
let updates = null
let restart = false // whether to start again after quitting
let shuttingDown = false // the computer is, so there is no time to install anything
const pending = new Map()
const allowedFiles = new Set() // files the person picked, dropped or pasted themselves
const temporary = new Map() // copies that this app made of some of them -> their folders

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(start)

function start() {
  dropLoginItem()
  startWorker()
  startUpdates()
  startTheme()
  createWindow()
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' }
    ])
  )
  app.on('activate', showWindow)
  powerMonitor.on('shutdown', () => (shuttingDown = true))
}

// Only an installed copy updates itself, so not one that runs from source, straight from the disk
// image, or from the temporary place where macOS puts an app that was not moved out of Downloads.
// On Windows an installed copy has its uninstaller beside it.
function installedApp() {
  if (!app.isPackaged) return null
  if (process.platform === 'win32') {
    const dir = path.dirname(process.execPath)
    return fs.readdirSync(dir).some((name) => /^Uninstall .*\.exe$/i.test(name)) ? dir : null
  }
  if (process.platform !== 'darwin') return null
  const file = path.join(process.resourcesPath, '..', '..')
  if (file.startsWith('/Volumes/') || file.includes('/AppTranslocation/')) return null
  return file
}

// Version 0.1.3 could make the app open at login, with a setting that is gone. This undoes that once,
// so that someone who adds the app to their login items by hand can keep it there.
function dropLoginItem() {
  if (process.platform !== 'darwin' || !installedApp() || typeof flags.storage === 'string') return
  const done = path.join(app.getPath('userData'), 'login-item-dropped')
  if (fs.existsSync(done)) return
  try {
    if (app.getLoginItemSettings().openAtLogin) app.setLoginItemSettings({ openAtLogin: false })
    fs.writeFileSync(done, '')
  } catch (err) {
    console.error('Login item:', err.message)
  }
}

// 'light' or 'dark' once the person chose one, and the computer's own until then. It is kept here
// and not with the page, so that the window opens in the right color.
const themeFile = () => path.join(app.getPath('userData'), 'theme')
const windowColor = () => (nativeTheme.shouldUseDarkColors ? '#1e1b18' : '#ffffff')

function startTheme() {
  let chosen = ''
  try {
    chosen = fs.readFileSync(themeFile(), 'utf8').trim()
  } catch {} // nobody chose yet
  if (['light', 'dark'].includes(chosen)) nativeTheme.themeSource = chosen
  nativeTheme.on('updated', () => win && !win.isDestroyed() && win.setBackgroundColor(windowColor()))
}

function startUpdates() {
  const file = installedApp()
  if (!file || !source.key) return
  updates = new Updates({
    ...source,
    version,
    app: file,
    platform: process.platform === 'win32' ? 'windows' : 'mac',
    dir: path.join(app.getPath('userData'), 'app-update'),
    fetch: (...args) => net.fetch(...args)
  })
  updates.on('ready', (version) => emit({ event: 'app-update', version }))
  updates.on('error', (err) => console.error('Update:', err.message))
  updates.start()
}

function startWorker() {
  const args = [path.join(app.getPath('userData'), 'data')]
  if (typeof flags.bootstrap === 'string') args.push(flags.bootstrap)
  const child = PearRuntime.run(require.resolve('../workers/main.js'), args)
  child.stderr.on('data', (data) => console.error(data.toString().trimEnd()))
  child.stdout.on('data', (data) => console.log(data.toString().trimEnd()))
  worker = new FramedStream(child)
  worker.on('error', (err) => console.error('Chat backend pipe:', err.message))
  worker.on('data', (data) => {
    const message = JSON.parse(data.toString())
    if (message.event) return emit(message)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error !== undefined) request.reject(new Error(message.error))
    else request.resolve(message.result)
  })
  workerExit = new Promise((resolve) => child.once('exit', resolve))
  child.once('exit', (code) => {
    worker = null
    for (const { reject } of pending.values()) reject(new Error('The chat backend stopped'))
    pending.clear()
    if (quitting) return
    emit({ event: 'fatal', message: `The chat backend stopped (code ${code}). Restart ${APP_NAME}.` })
  })
}

function call(method, args, community) {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error(`The chat backend is not running. Restart ${APP_NAME}.`))
    const id = nextId++
    pending.set(id, { resolve, reject })
    worker.write(JSON.stringify({ id, method, args, community }))
  })
}

function emit(message) {
  if (win && !win.isDestroyed()) win.webContents.send('event', message)
}

function showWindow() {
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.focus()
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    title: APP_NAME,
    autoHideMenuBar: true, // the Alt key shows it, and Macs have it at the top of the screen
    backgroundColor: windowColor(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--app-name=' + APP_NAME],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  })
  win.on('closed', () => (win = null))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

// The files that a request would send to other members.
function filesIn(method, args) {
  if (['send', 'chatSend', 'forward'].includes(method)) return args.files || []
  if (method !== 'createPoll') return []
  return [args.file, args.explanationFile, ...(args.options || []).map((o) => o.file)].filter(Boolean)
}

// Errors are returned, not thrown, because Electron adds its own wording to thrown ones.
const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_, ...args) => {
    try {
      return { result: await fn(...args) }
    } catch (err) {
      return { error: err.message }
    }
  })

handle('call', (method, args, community) => {
  if (method === 'saveFile' || method === 'chatSaveFile') throw new Error('Unknown request')
  for (const file of filesIn(method, args)) {
    if (!allowedFiles.has(file.path)) throw new Error('Choose that file again')
  }
  return call(method, args, community)
})

handle('pick-files', async () => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections']
  })
  return filePaths.map((file) => describeFile(file))
})

handle('dropped-file', (file, type) => describeFile(file, type))

// What the person is about to send, for making a photo smaller, a still picture
// of a video, or reading the title of a sound. A photo can be larger than what is sent in the end.
handle('read-file', async (file) => {
  if (!allowedFiles.has(file)) throw new Error('Choose that file again')
  if ((await fs.promises.stat(file)).size > 100 * 1024 * 1024) throw new Error('That file is larger than 100 MB')
  return fs.promises.readFile(file)
})

function describeFile(file, type) {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error('Folders cannot be attached')
  allowedFiles.add(file)
  type = type || TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream'
  return { path: file, name: path.basename(file), type, size: stat.size }
}

handle('save-file', async ({ community, chat, id, index, name }) => {
  // The name was chosen by another member, so keep only its last part.
  const safe = path.basename(String(name).replace(/[\\/:*?"<>|\0]/g, '_')).replace(/^\.+/, '')
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('downloads'), safe || 'file')
  })
  if (canceled) return false
  if (chat) await call('chatSaveFile', { key: chat, id, index, to: filePath })
  else await call('saveFile', { id, index, to: filePath }, community)
  return true
})

handle('temp-file', async (name, type, data) => {
  const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'attachment-'))
  const file = path.join(dir, path.basename(name) || 'pasted')
  temporary.set(file, dir)
  await fs.promises.writeFile(file, Buffer.from(data))
  allowedFiles.add(file)
  return { path: file, name: path.basename(file), type, size: data.byteLength }
})

handle('forget-file', async (file) => {
  const dir = temporary.get(file)
  if (!dir) return
  temporary.delete(file)
  allowedFiles.delete(file)
  await fs.promises.rm(dir, { recursive: true, force: true })
})

handle('copy', (text) => clipboard.writeText(String(text)))
handle('theme', () => nativeTheme.themeSource)
handle('set-theme', (theme) => {
  if (!['system', 'light', 'dark'].includes(theme)) throw new Error('Unknown theme')
  fs.writeFileSync(themeFile(), theme)
  nativeTheme.themeSource = theme
})
handle('app-update', () => updates && updates.ready)
handle('restart', () => {
  restart = true
  app.quit()
})
ipcMain.on('badge', (_, count) => setBadge(Number(count) || 0))

function setBadge(count) {
  if (process.platform !== 'win32') return app.setBadgeCount(count)
  // Windows has no numbers on the taskbar, only a small picture over the icon.
  if (win && !win.isDestroyed()) win.setOverlayIcon(count ? dot() : null, count ? `${count} unread` : '')
}

// A red dot.
function dot(size = 32) {
  const pixels = Buffer.alloc(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const away = Math.hypot((i % size) - size / 2 + 0.5, Math.floor(i / size) - size / 2 + 0.5)
    const alpha = Math.min(1, Math.max(0, size / 2 - away))
    pixels.set([0x4f, 0x24, 0xe0, 0xff].map((c) => Math.round(c * alpha)), i * 4) // blue, green, red
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

app.on('second-instance', () => app.isReady() && !quitting && showWindow())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => {
  quitting = true
  if (worker) worker.end()
})
app.on('quit', () => {
  for (const dir of temporary.values()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {} // something still has it open
  }
})
app.on('will-quit', async (event) => {
  if (!updates || !updates.ready || shuttingDown) return
  event.preventDefault()
  // The next start needs what the chat backend holds open, and nothing may run from the old files
  // once they are gone.
  if (worker) await Promise.race([workerExit, new Promise((resolve) => setTimeout(resolve, 10000))])
  const opensAgain = await updates.install({ restart }).catch((err) => {
    console.error('The update was not installed:', err.message)
  })
  if (restart && !opensAgain) app.relaunch()
  app.exit()
})
