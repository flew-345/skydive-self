const { contextBridge, ipcRenderer } = require('electron')
const on = name => fn => { ipcRenderer.on(name, (_event, value) => fn(value)) }
if (process.argv.includes('--skydive-overlay')) {
  contextBridge.exposeInMainWorld('onDisplay', on('display'))
} else if (process.argv.includes('--skydive-checklist')) {
  contextBridge.exposeInMainWorld('onChecklist', on('checklist'))
} else {
  contextBridge.exposeInMainWorld('sky', {
    close: () => ipcRenderer.send('close'),
    settings: open => ipcRenderer.send('settings', open),
    save: settings => ipcRenderer.invoke('save', settings),
    start: () => ipcRenderer.invoke('start'),
    begin: () => ipcRenderer.send('begin'),
    onReady: on('listening'),
    onProcessing: on('processing'),
    pcm: bytes => ipcRenderer.send('pcm', bytes),
    finish: () => ipcRenderer.send('finish'),
    stop: reason => ipcRenderer.send('stop', reason),
    onIdle: on('idle'), onPanel: on('panel')
  })
}
