const { contextBridge, ipcRenderer } = require('electron')
const on = name => fn => { ipcRenderer.on(name, (_event, value) => fn(value)) }
if (process.argv.includes('--skydive-overlay')) {
  contextBridge.exposeInMainWorld('onDisplay', on('display'))
} else {
  contextBridge.exposeInMainWorld('sky', {
    close: () => ipcRenderer.send('close'),
    closeRegion: box => ipcRenderer.send('close-region',box),
    settings: open => ipcRenderer.send('settings', open),
    save: settings => ipcRenderer.invoke('save', settings),
    start: () => ipcRenderer.invoke('start'),
    recordDialogue:value=>ipcRenderer.invoke('dialogue-setting',value),
    viewDialogue:()=>ipcRenderer.send('dialogue-show'),
    logs:()=>ipcRenderer.send('logs'),
    onTask: on('task-state'),
    control: command=>ipcRenderer.send('task-control',command),
    begin: at => ipcRenderer.send('begin',at),
    onReady: on('listening'),
    onProcessing: on('processing'),
    pcm: bytes => ipcRenderer.send('pcm', bytes),
    finish: () => ipcRenderer.send('finish'),
    stop: reason => ipcRenderer.send('stop', reason),
    onIdle: on('idle'), onPanel: on('panel')
  })
}
