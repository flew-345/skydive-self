import {defaultSettingsSelection, normalizeWorkspace, resolveQwenConfig} from '../agent/model-config.mjs'
import {validateSettings,writeSettings} from './settings.mjs'
import { app, shell, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, nativeImage, powerMonitor, safeStorage, screen, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { createWindowsInputDriver } from '../native/windows-input.mjs'
import { windowsApps } from '../native/windows-apps.mjs'
import { browsers, createLauncher } from './launcher.mjs'
import { UiaBridge } from '../native/uia.mjs'
import {AgentRuntime} from './agent-runtime.mjs'
import { dialogueLog } from '../agent/dialogue-log.mjs'
import { eventLog } from '../agent/event-log.mjs'
import { SpeechInput } from './speech-input.mjs'
import {VisionFeed} from './vision-feed.mjs'
import {historyEvidence} from './history-evidence.mjs'
import {VisualTimeline} from './visual-timeline.mjs'
import { DesktopTurn } from '../turn/desktop-turn.mjs'
import { desktopHooks } from './desktop-hooks.mjs'
import { desktopCapture } from './desktop-capture.mjs'
import { bindPanelExit, installExit } from './app-exit.mjs'

let panel, overlay, driver, launchApp, grounder, keyPath, controller, hideTimer
const agent=new AgentRuntime({
  enabled:()=>!!activeKey && !quitting,
  open:openExecution,
  onFailure:()=>{
    stopFrameStream()
    controller?.abort()
    controller=null
    send(panel,'listening')
    updateTaskPanel()
    showResult('连接暂不可用，已保留任务和纠正。')
  }
})
const manager=agent.manager
let journal
let log=(_event,_data=undefined)=>{}, turnId=0
function updateTaskPanel() {
  send(panel,'task-state',{running:!!agent.connection && agent.connection.phase!=='ready' && agent.connection.phase!=='closed',saved:!!manager.current})
}
let windowInfo
const accelerated=process.platform==='win32' && process.arch==='x64' && !process.argv.includes('--capture-electron')
const capture=desktopCapture({screen,capturer:desktopCapturer,nativeImage,
  driver:{foreground:()=>driver.foreground()},enabled:accelerated})
const evidenceEnabled=!process.argv.includes('--classic-history')
const timeline=accelerated&&!process.argv.includes('--no-timeline')?
  new VisualTimeline({transitions:evidenceEnabled,notify:!process.argv.includes('--visual-shadow'),
    centers:process.argv.includes('--center-shadow'),weak:!process.argv.includes('--stable-events-only')}):undefined
const feed=new VisionFeed(capture,{memory:{packed:accelerated},timeline,
  evidence:evidenceEnabled&&timeline?.notify?historyEvidence.bind(null,nativeImage):undefined,
  adaptive:!!timeline&&!process.argv.includes('--classic-sampling')})
let hasKey = false
let expanded = false
let quitting = false
let exitShortcut=false
const alive = win => win && !win.isDestroyed() && !win.webContents.isDestroyed()
const trusted = event => alive(panel) && event.sender === panel.webContents
function send(win, channel, data) {
  if (alive(win) && !quitting) win.webContents.send(channel, data)
}

async function readKey() {
  try { return (await safeStorage.decryptStringAsync(fs.readFileSync(keyPath))).result }
  catch { return '' }
}
function readSetting(name) {
  try { return fs.readFileSync(path.join(app.getPath('userData'), name), 'utf8').trim() } catch { return '' }
}
function modelSettings(){
  return {storedModel:readSetting('qwen.model'),storedWorkspace:readSetting('qwen.workspace'),
    envModel:process.env.SKYDIVE_QWEN_MODEL,envWorkspace:process.env.SKYDIVE_QWEN_WORKSPACE_ID}
}
function qwenConfig(){
  return resolveQwenConfig(modelSettings())
}
function panelSettings(){
  const cfg=modelSettings()
  return {model:defaultSettingsSelection({...cfg,hasKey}),workspace:normalizeWorkspace(cfg.storedWorkspace),
    override:!!(cfg.envModel?.trim()||normalizeWorkspace(cfg.envWorkspace)),effective:resolveQwenConfig(cfg).model}
}

function layout(open, reset = false) {
  const area = screen.getPrimaryDisplay().workArea
  const width = open ? 390 : 356
  const height = open ? 440 : 66
  const rect = panel.getBounds()
  const right = reset ? area.x + area.width - 20 : rect.x + rect.width
  const bottom = reset ? area.y + area.height - 18 : rect.y + rect.height
  const x = Math.max(area.x, Math.min(area.x + area.width, right) - width)
  const y = Math.max(area.y, Math.min(area.y + area.height, bottom) - height)
  // On Windows WS_EX_NOACTIVATE alone doesn't release an already active HWND.
  if (expanded && !open) panel.hide()
  expanded = open
  panel.setFocusable(open)
  panel.setBounds({ x, y, width, height })
  if (open) { panel.show(); panel.focus() }
  else panel.showInactive()
  send(panel, 'panel', { open, saved: hasKey, recording:journal.enabled, exitShortcut, ...panelSettings() })
}

function display(data, ms = 0) {
  if (!alive(overlay) || quitting) return
  clearTimeout(hideTimer)
  if (!data) { overlay.hide(); return }
  if (!overlay.isVisible()) {
    overlay.showInactive()
    if(alive(panel)&&panel.isVisible())panel.moveTop()
  }
  send(overlay, 'display', data)
  if (ms) hideTimer = setTimeout(() => display(null), ms)
}
function stopFrameStream(){
  feed.stop()
}

// The microphone belongs to the conversation, not to a single utterance.
let activeKey = ''
const speech = new SpeechInput((event,data)=>log(event,data))
function detachTurn(reason) {
  const old=agent.detach()
  if(!old)return
  log('detach',{phase:old.phase,reason,step:old.steps})
  old.end(undefined,false,reason)
}
function endConnection(reason='interrupt') {
  speech.close()
  stopFrameStream()
  controller?.abort()
  controller = null
  detachTurn(reason)
}
function showResult(message) {
  display(message ? { text: message, final: true } : null, Math.min(20000, 4500 + (message?.length ?? 0) * 160))
}
function cancel(message = '已停止',reason='manual') {
  const active = Boolean(activeKey)
  log('cancel',{reason})
  activeKey = ''
  endConnection(reason)
  manager.clear()
  updateTaskPanel()
  if (globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape')
  send(panel, 'idle')
  showResult(active ? message : null)
}

function beginUtterance(at) {
  if (!activeKey || quitting) return
  const markers=speech.begin(agent.connection,activeKey,at,feed.memory.generation)
  if(!markers)return
  display(null)
  send(overlay, 'display', { reset: true })
  // An interrupted operation must never execute late actions in a new turn.
  log('utterance',{phase:agent.connection?.phase,reason:'voice'})
  if (agent.connection && agent.connection.phase !== 'ready') {
    log('interrupt',{phase:agent.connection.phase,step:agent.connection.steps})
    endConnection()
  }
  if (agent.connection) {
    controller = new AbortController()
    agent.connection.resume()
    log('new_speech',{turn:turnId})
    feed.startSpeech(agent.connection,markers)
    updateTaskPanel()
    return
  }
  openExecution(null,undefined,undefined,markers)
}

function openExecution(saved=null,voice,original,markers){
  controller=new AbortController()
  const id=++turnId
  const modelConfig = qwenConfig()
  const signal=()=>connection===agent.connection && controller ? controller.signal : AbortSignal.abort()
  const connection = new DesktopTurn(activeKey, {
    ...desktopHooks({
      owner:()=>connection, feed, timeline, nativeImage, screen, grounder:()=>grounder,
      autoContext:!process.argv.includes('--no-auto-context'),
      runtime:()=>({driver,screen,panel,overlay,signal:signal()}),
      log:(event,data)=>log(event,{...data,turn:id}),
      pointer:point=>display({point}),
      recordClick:data=>fs.writeFileSync(path.join(app.getPath('userData'),'last-click.json'),JSON.stringify(data))
    }),
    revise:agent.continue,
    voiceContext:{key:activeKey},
    windowState:handle=>driver?.windowState?.(handle),
    dialogue:row=>{
      if(journal.append({...row,turn:id})===false)log('dialogue_error',{turn:id})
    },
    notice:message=>{if(activeKey && (agent.connection===connection || (!agent.connection && turnId===id)))showResult(message)},
    isBrowser:frame=>{
      try{
        windowInfo??=windowsApps()
        const win=windowInfo.current()
        return win.handle===frame.foreground && browsers.test(win.exe)
      }catch{return false}
    },
    report: result => {
      // Keep only local counters and fixed categories. No contents or credentials.
      try {
        const file=path.join(app.getPath('userData'),'task-status.json')
        fs.writeFileSync(file,JSON.stringify({...result,time:new Date().toISOString()}))
      } catch {}
    },
    launch: (name, frame, interrupted) => launchApp(name,signal(),frame,interrupted),
    transcript: heard => display({heard}),
    caption: text => display({ text }),
    committed: () => {
      send(panel, 'processing')
    },
    complete: message => {
      if (connection !== agent.connection) return
      stopFrameStream()
      controller = null
      send(panel, 'listening')
      updateTaskPanel()
      showResult(message)
    },
    stop: (message, wasReady, handoff) => {
      if (connection !== agent.connection) return
      stopFrameStream()
      controller?.abort()
      controller=null
      agent.detach()
      if(handoff)return
      updateTaskPanel()
      if (!wasReady) {
        send(panel, 'listening')
        showResult(message)
      }
    }
  }, undefined, {...modelConfig,manager,localEndpoint:true})
  agent.attach(connection,saved,voice,original)
  updateTaskPanel()
  feed.startSpeech(connection,markers)
  if(saved) {
    send(panel,'processing')
    display({text:saved.status==='running'?'已更新要求，正在核对画面…':'正在核对原窗口和任务进度…'})
  }
}

function registerActions() {
  exitShortcut=bindPanelExit({panel,ipcMain,globalShortcut,trusted,request:requestExit,log})
  ipcMain.on('settings', (event, open) => {
    if (trusted(event) && !activeKey) layout(Boolean(open) || !hasKey)
  })
  let saving=false
  ipcMain.handle('save', async (event, input) => {
    if (!trusted(event) || activeKey || !expanded || saving) return {error:'invalid'}
    const settings=validateSettings(input,hasKey)
    if(settings.error)return settings
    saving=true
    try {
      let encrypted
      if(settings.key){
        if(!await safeStorage.isAsyncEncryptionAvailable())throw Error()
        encrypted=await safeStorage.encryptStringAsync(settings.key)
        if(!encrypted?.length)throw Error()
      }
      if(quitting || !trusted(event) || !expanded || activeKey)return {error:'invalid'}
      writeSettings(app.getPath('userData'),settings,encrypted)
      hasKey=true
      layout(false)
      return {ok:true}
    }catch{return {error:'storage'}}
    finally{saving=false}
  })
  ipcMain.handle('start', async event => {
    if (!trusted(event) || expanded || activeKey) return false
    const key = await readKey()
    if (quitting || !trusted(event) || expanded || activeKey) return false
    if (!key) { hasKey = false; layout(true); return false }
    display(null)
    try {
      activeKey = key
      log('mic_start',{reason:'unified'})
      if (!driver) driver = createWindowsInputDriver(screen)
      if (!launchApp) launchApp = createLauncher(app)
      if (!grounder) {
        grounder = new UiaBridge({
          scriptPath: app.isPackaged && app.getAppPath().endsWith('.asar')
            ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'native', 'uia-helper.ps1')
            : path.join(import.meta.dirname, '..', 'native', 'uia-helper.ps1'),
        })
        grounder.warm()
      }
      globalShortcut.register('Escape', () => cancel('已停止','escape'))
      return true
    } catch {
      cancel('桌面控制启动失败，请重新打开 skydive-self deepseek版')
      return false
    }
  })
  ipcMain.handle('dialogue-setting',(event,value)=>{
    if(!trusted(event)||!expanded||activeKey)return false
    return journal.set(value)
  })
  ipcMain.on('dialogue-show',event=>{
    if(!trusted(event)||!expanded||activeKey)return
    if(fs.existsSync(journal.file))shell.showItemInFolder(journal.file)
    else shell.openPath(app.getPath('userData')).catch(()=>{})
  })
  ipcMain.on('logs',event=>{
    if(trusted(event) && expanded && !activeKey) shell.showItemInFolder(path.join(app.getPath('userData'),'task-events.jsonl'))
  })
  ipcMain.on('task-control',(event,command)=>{
    if (!trusted(event) || !activeKey || quitting) return
    if(command==='status') {
      log('status_button')
      showResult(manager.describe())
      updateTaskPanel()
    } else if(command==='pause' && agent.connection && agent.connection.phase!=='ready'){
      log('pause_button',{step:agent.connection.steps,phase:agent.connection.phase})
      endConnection('pause_button')
      send(panel,'listening')
      updateTaskPanel()
      showResult(manager.current?'已暂停。'+manager.describe():'已停止，未获取完整任务。')
    } else if(command==='resume' && (!agent.connection || agent.connection.phase==='ready')){
      const reason=manager.resumeBlock()
      if(reason) { updateTaskPanel(); return showResult(reason) }
      const job=manager.current
      if(agent.connection)endConnection('resume_button')
      agent.continue(job,job.task.epoch)
    }
  })
  ipcMain.on('begin', (event,at) => {
    if (trusted(event)) {
      try { beginUtterance(at) } catch { cancel('暂时无法开启千问对话') }
    }
  })
  ipcMain.on('pcm', (event, data) => {
    if (trusted(event) && agent.connection && data instanceof Uint8Array && data.byteLength === 3200) {
      try { speech.audio(agent.connection,data) } catch { cancel() }
    }
  })
  ipcMain.on('finish', event => {
    if (!trusted(event) || !activeKey) return
    if (!speech.finish(agent.connection)) send(panel, 'listening')
  })
  ipcMain.on('stop', (event, reason) => {
    if (!trusted(event)) return
    cancel(reason === 'mic' ? '无法使用麦克风，请检查 Windows 麦克风权限和输入设备' : '已停止',reason==='mic'?'device':'mic_button')
  })
}

function makeWindow(isPanel) {
  const win = new BrowserWindow({
    title: isPanel ? 'skydive-self deepseek版' : 'skydive-self deepseek版 字幕', show: false, width: 390, height: 440,
    frame: false, transparent: true, hasShadow: false, resizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: !isPanel, alwaysOnTop: true,
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      devTools: false, additionalArguments: isPanel ? [] : ['--skydive-overlay'] }
  })
  win.setMenu(null)
  // Screen sharing is opt-in for this launch, for both the panel and captions.
  win.setContentProtection(!process.argv.includes('--share-screen'))
  win.setAlwaysOnTop(true, 'screen-saver')
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => requestExit('renderer_gone'))
  if(isPanel){
    win.on('unresponsive',()=>log('panel_unresponsive'))
    win.on('responsive',()=>log('panel_responsive'))
  }
  return win
}

async function launch() {
  const run=Date.now()
  journal=dialogueLog(app.getPath('userData'),run)
  log=eventLog(app.getPath('userData'),run)
  log('startup',{reason:'semantic_tasks',strategy:'deepseek_desktop',version:607651,auto:!!feed.evidence&&!process.argv.includes('--no-auto-context')})
  keyPath = path.join(app.getPath('userData'), 'qwen.key')
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(Boolean(activeKey && alive(panel) && wc === panel.webContents && permission === 'media'
      && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))
  })
  panel = makeWindow(true)
  overlay = makeWindow(false)
  panel.on('closed', () => requestExit('panel_closed'))
  overlay.setBounds(screen.getPrimaryDisplay().bounds)
  overlay.setIgnoreMouseEvents(true)
  registerActions()
  for (const event of ['lock-screen', 'suspend']) powerMonitor.on(event, () => { if (activeKey) cancel('已停止','power') })
  await Promise.all([panel.loadFile(path.join(import.meta.dirname, '../ui/index.html')),
    overlay.loadFile(path.join(import.meta.dirname, '../overlay/index.html'))])
  hasKey = Boolean(await readKey())
  if (quitting) return
  layout(!hasKey, true)
  const reset = () => {
    if (quitting || !alive(panel) || !alive(overlay)) return
    cancel('已停止','display')
    overlay.setBounds(screen.getPrimaryDisplay().bounds)
    layout(expanded, true)
  }
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, reset)
}

const requestExit=installExit({app,log:(...args)=>log(...args),cleanup:{
  stop:()=>{
    quitting=true
    activeKey=''
    clearTimeout(hideTimer)
    // Stop any in-flight input (including releasing a held button) before
    // closing audio or waiting for windows. No model response is required.
    controller?.abort()
    controller=null
  },
  speech:()=>speech.close(),
  capture:stopFrameStream,
  turn:()=>detachTurn('quit'),
  task:()=>manager.clear(),
  uia:()=>grounder?.close(),
  shortcuts:()=>globalShortcut.unregisterAll()
}})

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!quitting && alive(panel) && !panel.webContents.isLoading()) {
      if (panel.isMinimized()) panel.restore()
      layout(expanded, true)
    }
  })
  app.whenReady().then(launch).catch(error => {
    console.error('Skydive startup failed', error)
    requestExit('launch_error')
  })
}
