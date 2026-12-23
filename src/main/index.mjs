import {defaultSettingsSelection, normalizeWorkspace, resolveQwenConfig} from '../agent/model-config.mjs'
import {validateSettings,writeSettings} from './settings.mjs'
import { app, shell, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, powerMonitor, safeStorage, screen, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { createWindowsInputDriver } from '../native/windows-input.mjs'
import { windowsApps } from '../native/windows-apps.mjs'
import { browsers, createLauncher } from './launcher.mjs'
import {locateText} from '../native/text-location.mjs'
import { locateRail } from '../native/track-vision.mjs'
import { isTrack, UiaBridge, tabClosePoint } from '../native/uia.mjs'
import { TaskManager,eventLog } from '../agent/task-manager.mjs'
import { SpeechCheck } from '../provider-broker/speech-check.mjs'
import {sampleDelay,staleTarget} from '../agent/work-state.mjs'
import {createPlanner} from '../provider-broker/planner.mjs'
import { QwenTurn } from '../provider-broker/qwen.mjs'
import {routeClick,verifyIcon,detectIcon} from '../native/icon-vision.mjs'
import { eligible, stable, localEffect } from '../native/control-vision.mjs'
import { capturePrimary, perform, pointOnDisplay } from './desktop.mjs'

let panel, overlay, driver, launchApp, grounder, keyPath, turn, controller, hideTimer
const manager=new TaskManager()
import {dialogueLog} from '../agent/dialogue-log.mjs'
let journal
let log=()=>{}, turnId=0
function updateTaskPanel() {
  send(panel,'task-state',{running:!!turn && turn.phase!=='ready' && turn.phase!=='closed',saved:!!manager.current})
}
let windowInfo
let latestFrame = null
let frameStreamId = 0
let lastPrepareAt = 0
let hasKey = false
let expanded = false
let quitting = false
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
  send(panel, 'panel', { open, saved: hasKey, recording:journal.enabled, ...panelSettings() })
}

function display(data, ms = 0) {
  if (!alive(overlay) || quitting) return
  clearTimeout(hideTimer)
  if (!data) { overlay.hide(); return }
  if (!overlay.isVisible()) overlay.showInactive()
  send(overlay, 'display', data)
  if (ms) hideTimer = setTimeout(() => display(null), ms)
}
async function captureScreen() {
  if (!driver) throw Error('没有可用的桌面驱动')
  const frame = await capturePrimary(screen, desktopCapturer, driver)
  if (activeKey && (!latestFrame || frame.time >= latestFrame.time)) latestFrame = frame
  return frame
}
function stopFrameStream() {
  ++frameStreamId
}
function startFrameStream(connection) {
  const id = ++frameStreamId
  // A frame from the previous action is usually still current; send it
  // immediately so even a very short utterance has visual context.
  if (latestFrame && Date.now() - latestFrame.time < 2500 &&
      driver?.foreground?.() === latestFrame.foreground) {
    if(!connection.working && !connection.finished)connection.image(latestFrame)
  }
  let previous=null
  const loop = async () => {
    while (id === frameStreamId && turn === connection && connection.phase !== 'closed') {
      const started = performance.now()
      let frame = null
      try { frame = await captureScreen() } catch {}
      if (id !== frameStreamId || turn !== connection || connection.phase === 'closed') return
      const observing=connection.finished || connection.working
      if(frame){
        if(observing)connection.liveFrame=frame
        else connection.image(frame)
      }
      const interval=frame?Math.max(observing?0:1000,sampleDelay(previous,frame,connection.phase)):1000
      previous=frame
      const wait = Math.max(0, interval - (performance.now() - started))
      if (wait) await new Promise(resolve => setTimeout(resolve, wait))
    }
  }
  loop().catch(() => {})
}
function prepareFromTranscript(text) {
  if (!grounder || !driver || !text) return
  const now = performance.now()
  if (now - lastPrepareAt < 500) return
  lastPrepareAt = now
  try {
    const hwnd = driver.foreground()
    if (hwnd) grounder.prefetch(hwnd).catch(() => {})
  } catch {}
}
// The microphone belongs to the conversation, not to a single utterance.
let activeKey = ''
let audioCheck=null
function endConnection(reason='interrupt') {
  audioCheck?.close()
  audioCheck=null
  if(turn) log('detach',{phase:turn.phase,reason,step:turn.steps})
  stopFrameStream()
  controller?.abort()
  controller = null
  const old = turn
  turn = null
  old?.end()
}
function showResult(message) {
  display(message ? { text: message, final: true } : null, Math.min(20000, 4500 + (message?.length ?? 0) * 160))
}
function cancel(message = '已停止',reason='manual') {
  const active = Boolean(activeKey)
  log('cancel',{reason})
  activeKey = ''
  latestFrame = null
  endConnection('cancel')
  manager.clear()
  updateTaskPanel()
  if (globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape')
  send(panel, 'idle')
  showResult(active ? message : null)
}

function beginUtterance(saved=null) {
  if (!activeKey || quitting) return
  audioCheck=null
  if (!saved && turn?.working) {
    const owner=turn
    const check=new SpeechCheck({endpoint:owner.endpoint,key:activeKey,goal:owner.goal,
      // Stop words are expected at the start of an interruption. Checking only
      // the first ~1.6s keeps long background chatter from freezing the task.
      context:owner.speechContext?.()||owner.goal,
      troubled:owner.speechTroubled?.()===true,
      maxBlocks:16,log:(event,data)=>owner.log(event,data)})
    audioCheck=check
    owner.checkSpeech(check)
    return
  }
  display(null)
  send(overlay, 'display', { reset: true })
  // An interrupted operation must never execute late actions in a new turn.
  log('utterance',{phase:turn?.phase,reason:saved?'resume_button':'voice'})
  if (turn && (turn.phase !== 'ready' || saved)) {
    log('interrupt',{phase:turn.phase,step:turn.steps})
    endConnection()
  }
  controller = new AbortController()
  lastPrepareAt = 0
  if (turn) {
    turn.resume()
    log('new_speech',{turn:turnId})
    startFrameStream(turn)
    updateTaskPanel()
    return
  }
  const id=++turnId
  const modelConfig = qwenConfig()
  const plannerModel=process.env.SKYDIVE_PLANNER || readSetting('planner.model') || 'deepseek-v4.1-flash'
  const connection = new QwenTurn(activeKey, {
    revise:saved=>{
      if(!turn && activeKey && !quitting && manager.current===saved)beginUtterance(saved)
    },
    planner:createPlanner(activeKey,{workspaceId:normalizeWorkspace(process.env.SKYDIVE_QWEN_WORKSPACE_ID)||normalizeWorkspace(readSetting('qwen.workspace')),model:plannerModel}),
    log:(event,data)=>log(event,{...data,turn:id}),
    dialogue:row=>{
      if(journal.append({...row,turn:id})===false)log('dialogue_error',{turn:id})
    },
    notice:showResult,
    isBrowser:frame=>{
      try{
        windowInfo??=windowsApps()
        const win=windowInfo.current()
        return win.handle===frame.foreground && browsers.test(win.exe)
      }catch{return false}
    },
    capture: captureScreen,
    report: result => {
      // Keep only local counters and fixed categories. No contents or credentials.
      try {
        const file=path.join(app.getPath('userData'),'task-status.json')
        fs.writeFileSync(file,JSON.stringify({...result,time:new Date().toISOString()}))
      } catch {}
    },
    launch: (name, frame) => launchApp(name, controller.signal, frame),
    locateText,
    tabPoint:async (action,frame)=>tabClosePoint(await grounder.tabs(frame),action,frame,screen),
    tabGone:async (frame,prior)=>{
      const snap=await grounder.tabs(frame)
      if(!snap?.ok || snap.truncated)return false
      const tabs=snap.nodes.filter(n=>n.type==='TabItem' && n.enabled && n.tabOwner)
      return tabs.length===prior.count-1 && !tabs.some(n=>n.name===prior.title)
    },
    localEffect,
    ground: async (action, frame) => {
      if (!grounder) return action
      try {
        return await routeClick(action,frame,(a,f)=>grounder.groundClick(a,f,screen),
          (event,data)=>connection.log(event,data))
      } catch {return {blocked:true,reason:'本地定位中断，请重新核对目标。'}}
    },
    act: (action, frame, via, proposal) => perform(action, frame, {
      via, proposal, interrupted:()=> !!connection.pendingControl,
      beforeClick:async()=>{
        if(!connection.holding)return
        if(!await connection.waitForSpeech(connection.speechWait.click)||connection.pendingControl)throw Error('Speech interruption')
        // A long speech check can leave the original hover stale. Never use it blindly.
        if(staleTarget(frame,connection.liveFrame,action))throw Error('Uncertain target')
      },
      trace: data => {
        try {fs.writeFileSync(path.join(app.getPath('userData'),'last-click.json'), JSON.stringify(data))} catch {}
      },
      refine: async point => {
        if(via==='cv'||via==='icon'){
          const event=via==='icon'?'icon_check':'cv_check'
          try {
            const current=await captureScreen()
            const check=await grounder.groundClick(action,current,screen,true)
            if(!check.blocked && eligible(action,check.via) && (via==='icon'?
              verifyIcon(frame,current,proposal,action):await stable(frame,current,proposal))){
              connection.log(event,{reason:'stable'})
              return point
            }
          } catch {}
          connection.log(event,{reason:'uncertain'})
          return null
        }
        if(via==='tab-close'){
          const fresh=tabClosePoint(await grounder.tabs(frame),action,frame,screen)
          if(!fresh.action || fresh.title!==proposal.tabTitle || fresh.count!==proposal.tabCount)return null
          const next=pointOnDisplay(frame.bounds,fresh.action.x,fresh.action.y)
          if(Math.hypot(next.x-point.x,next.y-point.y)>4)return null
          // An X alone never identifies a tab. UIA must already confirm title,
          // ownership and position. A clear conflicting symbol vetoes the click.
          const current=await captureScreen()
          if(current.foreground!==frame.foreground||current.id!==frame.id)return null
          const icon=detectIcon(current,fresh.action,'cross')
          connection.log('icon_check',{kind:'cross',reason:icon.status})
          return ['ambiguous','conflict'].includes(icon.status)?null:next
        }
        if (via !== 'slider' && !isTrack(action) && !['label','unique-label','nearby'].includes(via)) return point
        const fresh = await grounder.groundClick(action,frame,screen,true)
        if (fresh.blocked || !fresh.action) return null
        if (fresh.via === 'slider' || ['label','nearby'].includes(fresh.via)) {
          if ((via === 'slider') !== (fresh.via === 'slider') && via !== 'track-visual') return null
          const next = pointOnDisplay(frame.bounds,fresh.action.x,fresh.action.y)
          return Math.hypot(next.x-point.x,next.y-point.y)<=5 ? next : null
        }
        if (via==='slider' || !isTrack(action) || !/进度|时间轴|seek|timeline/i.test(action.target??'')) return null
        const next = await locateRail(desktopCapturer,frame,point)
        if (!next) return null
        const check = await grounder.groundClick({...action,y:(next.y-frame.bounds.y)*1000/(frame.bounds.height-1)},frame,screen,true)
        return check.via==='track-visual' ? next : null
      }, driver, screen, panel, overlay, signal: controller.signal,
      pointer: point => display({ point }) }),
    transcript: heard => display({ heard }),
    prepare: prepareFromTranscript,
    caption: text => display({ text }),
    committed: () => {
      startFrameStream(connection)
      send(panel, 'processing')
    },
    complete: message => {
      if (connection !== turn) return
      stopFrameStream()
      controller = null
      send(panel, 'listening')
      updateTaskPanel()
      showResult(message)
    },
    stop: (message, wasReady) => {
      if (connection !== turn) return
      stopFrameStream()
      controller?.abort()
      controller = turn = null
      updateTaskPanel()
      if (!wasReady) {
        send(panel, 'listening')
        showResult(message)
      }
    }
  }, undefined, {...modelConfig,manager,localEndpoint:true})
  turn = connection
  updateTaskPanel()
  if(saved) {
    connection.restore(saved)
    startFrameStream(connection)
    send(panel,'processing')
    display({text:'正在核对原窗口和任务进度…'})
  } else startFrameStream(connection)
}

function registerActions() {
  ipcMain.on('close', event => { if (trusted(event)) app.quit() })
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
      latestFrame = null
      captureScreen().catch(() => {})
      globalShortcut.register('Escape', () => cancel('已停止','escape'))
      return true
    } catch {
      cancel('桌面控制启动失败，请重新打开 Skydive Self')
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
    } else if(command==='pause' && turn && turn.phase!=='ready'){
      log('pause_button',{step:turn.steps,phase:turn.phase})
      endConnection('pause_button')
      send(panel,'listening')
      updateTaskPanel()
      showResult(manager.current?'已暂停。'+manager.describe():'已停止，未获取完整任务。')
    } else if(command==='resume' && (!turn || turn.phase==='ready')){
      const reason=manager.resumeBlock()
      if(reason) { updateTaskPanel(); return showResult(reason) }
      try { beginUtterance(manager.current) } catch { endConnection(); showResult('恢复失败，请核对网络。') }
    }
  })
  ipcMain.on('begin', event => {
    if (trusted(event)) {
      try { beginUtterance() } catch { cancel('暂时无法开启千问对话') }
    }
  })
  ipcMain.on('pcm', (event, data) => {
    if (trusted(event) && turn && data instanceof Uint8Array && data.byteLength === 3200) {
      try { (audioCheck ?? turn).audio(Buffer.from(data)) } catch { cancel() }
    }
  })
  ipcMain.on('finish', event => {
    if (!trusted(event) || !activeKey) return
    if(audioCheck){audioCheck.finish();audioCheck=null;return}
    stopFrameStream()
    if (turn) { log('speech_end',{phase:turn.phase}); turn.finish() }
    else send(panel, 'listening')
  })
  ipcMain.on('stop', (event, reason) => {
    if (!trusted(event)) return
    cancel(reason === 'mic' ? '无法使用麦克风，请检查 Windows 麦克风权限和输入设备' : '已停止',reason==='mic'?'device':'mic_button')
  })
}

function makeWindow(isPanel) {
  const win = new BrowserWindow({
    title: isPanel ? 'Skydive Self' : 'Skydive 字幕', show: false, width: 390, height: 440,
    frame: false, transparent: true, hasShadow: false, resizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: !isPanel, alwaysOnTop: true,
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      devTools: false, additionalArguments: isPanel ? [] : ['--skydive-overlay'] }
  })
  win.setMenu(null)
  win.setContentProtection(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => { if (!quitting) app.quit() })
  return win
}

async function launch() {
  const run=Date.now()
  journal=dialogueLog(app.getPath('userData'),run)
  log=eventLog(app.getPath('userData'),run)
  log('startup',{reason:'goals_v1'})
  keyPath = path.join(app.getPath('userData'), 'qwen.key')
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(Boolean(activeKey && alive(panel) && wc === panel.webContents && permission === 'media'
      && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))
  })
  panel = makeWindow(true)
  overlay = makeWindow(false)
  panel.on('closed', () => { if (!quitting) app.quit() })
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

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!quitting && alive(panel) && !panel.webContents.isLoading()) {
      if (panel.isMinimized()) panel.restore()
      layout(expanded, true)
    }
  })
  app.on('before-quit', () => {
    quitting = true
    clearTimeout(hideTimer)
    activeKey = ''
    endConnection('quit')
    manager.clear()
    log('quit')
    grounder?.close()
    globalShortcut.unregisterAll()
  })
  app.whenReady().then(launch).catch(error => {
    console.error('Skydive startup failed', error)
    app.quit()
  })
}
