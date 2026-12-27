const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('aavant', {
  call: (method, args) => ipcRenderer.invoke('call', method, args),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  saveFile: (args) => ipcRenderer.invoke('save-file', args),
  // A dropped or pasted file: its path if it is on disk, otherwise a temporary copy.
  fileInfo: async (file) => {
    const path = webUtils.getPathForFile(file)
    if (path) return ipcRenderer.invoke('dropped-file', path, file.type)
    return ipcRenderer.invoke('temp-file', file.name, file.type, await file.arrayBuffer())
  },
  copy: (text) => ipcRenderer.invoke('copy', text),
  setBadge: (count) => ipcRenderer.send('badge', count),
  onEvent: (listener) => ipcRenderer.on('event', (_, message) => listener(message))
})
