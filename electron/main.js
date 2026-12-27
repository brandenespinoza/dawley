const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, shell } = require('electron')
const { parseArgs } = require('util')
const fs = require('fs')
const path = require('path')
const FramedStream = require('framed-stream')
const PearRuntime = require('pear-runtime')
const { createAvailable, BACKGROUND } = require('./available')
const { Updates } = require('./updates')

// The only place that has the app's name. Nothing that is stored or sent depends on it.
const { productName: APP_NAME, version, updates: source } = require('../package.json')

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', zip: 'application/zip'
}

const { values: flags } = parseArgs({
  args: process.argv.slice(app.isPackaged ? 1 : 2),
  options: { storage: { type: 'string' }, bootstrap: { type: 'string' }, 'tried-update': { type: 'string' } },
  strict: false
})

app.setName(APP_NAME)
// This stays the same if the app gets another name, so that nobody loses their data.
app.setPath('userData', path.join(app.getPath('appData'), 'p2p-community'))
// A separate storage folder makes a separate person, so two copies can run side by side.
if (typeof flags.storage === 'string') app.setPath('userData', path.resolve(flags.storage))

let win = null
let worker = null
let available = null
let hidden = false // started without a window, and nobody asked for one yet
let workerExit = null
let nextId = 1
let quitting = false
let updates = null
let restart = false // whether to start again after quitting
let background = false // and whether to do that without a window
let shuttingDown = false // the computer is, so there is no time to install anything
const pending = new Map()
const allowedFiles = new Set() // files the person picked, dropped or pasted themselves

if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(start)

function start() {
  available = createAvailable({ login: typeof flags.storage !== 'string', onOpen: showWindow })
  hidden = available.startsHidden()
  startWorker()
  startUpdates()
  if (!hidden) createWindow()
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
function installedApp() {
  if (!app.isPackaged || process.platform !== 'darwin') return null
  const file = path.join(process.resourcesPath, '..', '..')
  if (file.startsWith('/Volumes/') || file.includes('/AppTranslocation/')) return null
  return file
}

function startUpdates() {
  const file = installedApp()
  if (!file || !source.key) return
  updates = new Updates({
    ...source,
    version,
    app: file,
    dir: path.join(app.getPath('userData'), 'app-update'),
    fetch: (...args) => net.fetch(...args)
  })
  updates.on('ready', (version) => {
    emit({ event: 'app-update', version })
    updateUnattended()
  })
  updates.on('error', (err) => console.error('Update:', err.message))
  updates.start()
}

// Without a window nobody would restart the app for an update, so it does that by itself. It tries
// each version once, because an update that can't be installed would restart the app forever.
function updateUnattended() {
  if (win || quitting || !available.isOn() || !updates || !updates.ready) return
  if (updates.ready === flags['tried-update']) return
  restart = true
  background = true
  app.quit()
}

// What to start again with: the same as now, except for whether there is a window.
function restartArgs(tried) {
  const args = process.argv.slice(1).filter((a) => a !== BACKGROUND && !a.startsWith('--tried-update='))
  return background ? [...args, BACKGROUND, '--tried-update=' + tried] : args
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
    if (message.event === 'available') return onAvailable(message.on)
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
    if (!win) return void setTimeout(reviveWorker, 10000)
    emit({ event: 'fatal', message: `The chat backend stopped (code ${code}). Restart ${APP_NAME}.` })
  })
}

// Nobody would notice that the backend stopped while there is no window.
function reviveWorker() {
  if (!quitting && !worker && !win && available.isOn()) startWorker()
}

function onAvailable(on) {
  available.set(on)
  // It opened at login, but no longer has a reason to stay out of sight.
  if (hidden && !on) showWindow()
  updateUnattended()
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
  // Too late for this run, so the next one opens with a window.
  if (quitting) return void (background = false)
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.focus()
}

function createWindow() {
  hidden = false
  if (!worker) startWorker()
  win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141917' : '#f3f6f4',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--app-name=' + APP_NAME],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  })
  win.on('closed', () => {
    win = null
    reviveWorker()
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

// The files that a request would send to other members.
function filesIn(method, args) {
  if (method === 'send') return args.files || []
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
  if (method === 'saveFile') throw new Error('Unknown request')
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

function describeFile(file, type) {
  const stat = fs.statSync(file)
  if (!stat.isFile()) throw new Error('Folders cannot be attached')
  allowedFiles.add(file)
  type = type || TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream'
  return { path: file, name: path.basename(file), type, size: stat.size }
}

handle('save-file', async ({ community, id, index, name }) => {
  // The name was chosen by another member, so keep only its last part.
  const safe = path.basename(String(name).replace(/[\\/:*?"<>|\0]/g, '_')).replace(/^\.+/, '')
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('downloads'), safe || 'file')
  })
  if (canceled) return false
  await call('saveFile', { id, index, to: filePath }, community)
  return true
})

handle('temp-file', async (name, type, data) => {
  const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'attachment-'))
  const file = path.join(dir, path.basename(name) || 'pasted')
  await fs.promises.writeFile(file, Buffer.from(data))
  allowedFiles.add(file)
  return { path: file, name: path.basename(file), type, size: data.byteLength }
})

handle('copy', (text) => clipboard.writeText(String(text)))
handle('available-status', () => available.status())
handle('app-update', () => updates && updates.ready)
handle('restart', () => {
  restart = true
  app.quit()
})
ipcMain.on('badge', (_, count) => app.setBadgeCount(Number(count) || 0))

app.on('second-instance', () => app.isReady() && showWindow())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !available.isOn()) app.quit()
  else updateUnattended()
})
app.on('before-quit', () => {
  quitting = true
  if (worker) worker.end()
})
app.on('will-quit', async (event) => {
  if (!updates || !updates.ready || shuttingDown) return
  event.preventDefault()
  // The next start needs what the chat backend holds open, and nothing may run from the old files
  // once they are gone.
  if (worker) await Promise.race([workerExit, new Promise((resolve) => setTimeout(resolve, 10000))])
  const version = updates.ready
  await updates.install().catch((err) => console.error('The update was not installed:', err.message))
  if (restart) app.relaunch({ args: restartArgs(version) })
  app.exit()
})
