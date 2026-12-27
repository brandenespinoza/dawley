// Lets this computer keep communities available while nobody is looking at the app. An admin turns
// that on for a community in its settings, and the backend says whether any community has it on.
//
// While it is on, the app opens at login without a window, keeps running after its window is closed,
// and keeps the computer awake while it is plugged in.
const { app, Menu, nativeImage, powerMonitor, powerSaveBlocker, Tray } = require('electron')
const path = require('path')

const BACKGROUND = '--background' // starts the app without a window

// `login` is whether this copy of the app may add itself to what opens at login. A copy that runs
// from source or with its own storage may not: it would come back every day after a short test. Nor
// may one that was not moved to Applications, because it will not be there next time.
function createAvailable({ login, onOpen }) {
  let on = null // not known until the backend has opened the communities
  let blocker = null
  let tray = null

  const installed = app.isPackaged && !/^\/Volumes\/|\/AppTranslocation\//.test(process.execPath)
  const canLogin = login && installed && ['darwin', 'win32'].includes(process.platform)
  const loginOptions = process.platform === 'win32' ? { args: [BACKGROUND] } : {}
  const loginSettings = () => app.getLoginItemSettings(loginOptions)

  function set(value) {
    if (on === value) return
    on = value
    keepAwake()
    showTray()
    if (canLogin) openAtLogin()
  }

  // Someone who turned the app off in macOS's own settings meant it, so that stays.
  function openAtLogin() {
    const { openAtLogin, status } = loginSettings()
    if (openAtLogin === on || (on && status === 'requires-approval')) return
    app.setLoginItemSettings({ ...loginOptions, openAtLogin: on })
  }

  // On battery the computer may sleep as usual.
  function keepAwake() {
    const awake = on === true && !powerMonitor.isOnBatteryPower()
    if (awake && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
    if (!awake && blocker !== null) {
      powerSaveBlocker.stop(blocker)
      blocker = null
    }
  }

  // Without a window, macOS still has the Dock. Elsewhere there has to be another way back in.
  function showTray() {
    if (process.platform === 'darwin') return
    if (on && tray === null) {
      const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'))
      tray = new Tray(icon.resize({ width: 24, height: 24 }))
      tray.setToolTip(app.getName())
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Open ' + app.getName(), click: onOpen },
          { label: 'Quit', click: () => app.quit() }
        ])
      )
      tray.on('click', onOpen)
    }
    if (!on && tray !== null) {
      tray.destroy()
      tray = null
    }
  }

  powerMonitor.on('on-ac', keepAwake)
  powerMonitor.on('on-battery', keepAwake)

  return {
    set,
    isOn: () => on === true,
    startsHidden: () =>
      process.argv.includes(BACKGROUND) ||
      (canLogin && process.platform === 'darwin' && loginSettings().wasOpenedAtLogin),
    status: () => ({
      awake: blocker !== null,
      login: canLogin && loginSettings().openAtLogin,
      loginBlocked: on === true && canLogin && loginSettings().status === 'requires-approval'
    })
  }
}

module.exports = { createAvailable, BACKGROUND }
