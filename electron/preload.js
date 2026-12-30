const { contextBridge, ipcRenderer, webUtils } = require('electron')

const NAME = '--app-name='

contextBridge.exposeInMainWorld('bridge', {
  appName: process.argv.find((arg) => arg.startsWith(NAME)).slice(NAME.length),
  call: (method, args, community) => ipcRenderer.invoke('call', method, args, community),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  // The bytes of a file that the person picked, dropped or pasted.
  readFile: (path) => ipcRenderer.invoke('read-file', path),
  // A new file to send, made from what the person chose.
  tempFile: (name, type, data) => ipcRenderer.invoke('temp-file', name, type, data),
  // Erases such a file, or a pasted one, once it is not needed. Others are left alone.
  forgetFile: (path) => ipcRenderer.invoke('forget-file', path),
  saveFile: (args) => ipcRenderer.invoke('save-file', args),
  // A dropped or pasted file: its path if it is on disk, otherwise a temporary copy.
  fileInfo: async (file) => {
    const path = webUtils.getPathForFile(file)
    if (path) return ipcRenderer.invoke('dropped-file', path, file.type)
    return ipcRenderer.invoke('temp-file', file.name, file.type, await file.arrayBuffer())
  },
  copy: (text) => ipcRenderer.invoke('copy', text),
  // 'light', 'dark', or 'system' for the computer's own.
  theme: () => ipcRenderer.invoke('theme'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  // The version that is downloaded and waits for a restart, or null.
  appUpdate: () => ipcRenderer.invoke('app-update'),
  restart: () => ipcRenderer.invoke('restart'),
  setBadge: (count) => ipcRenderer.send('badge', count),
  onEvent: (listener) => ipcRenderer.on('event', (_, message) => listener(message))
})
