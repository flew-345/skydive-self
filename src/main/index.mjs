import { app, BrowserWindow, nativeImage, desktopCapturer, globalShortcut, ipcMain, powerMonitor, safeStorage, screen, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { createWindowsInputDriver } from '../native/windows-input.mjs'
import { createLauncher } from './launcher.mjs'
import { UiaBridge } from '../native/uia.mjs'
import { QwenTurn } from '../provider-broker/qwen.mjs'
import { FrameSource } from '../native/frame-source.mjs'
import { makeFrame, VisualObserver, coords, covers } from './vision.mjs'
import { observationHooks } from './observation-tools.mjs'
import { perform } from './desktop.mjs'
import { TaskLedger } from '../agent/task-ledger.mjs'
import { TaskTelemetry } from '../agent/task-telemetry.mjs'
import { TaskDiagnostics } from '../agent/task-diagnostics.mjs'
import { MODEL_FLASH, defaultSettingsSelection, normalizeModel, normalizeWorkspace, resolveQwenConfig } from '../agent/model-config.mjs'

let panel, overlay, checklist, driver, launchApp, grounder, keyPath, turn, controller, hideTimer
let taskLedger, telemetry, diagnostics
let checklistPositioned = false
let overlayLayer, debugWindow
let previews=[]
const diagnostic=process.env.SKYDIVE_VISION_DEBUG==='1'
let lastPrepareAt = 0
let hasKey = false
let expanded = false
let quitting = false
// Capture protection hides the overlay and virtual cursor from screen sharing
// (including Tencent Meeting). Keep it opt-in for privacy-focused sessions.
const protectContent = process.env.SKYDIVE_CONTENT_PROTECTION === '1'
const alive = win => win && !win.isDestroyed() && !win.webContents.isDestroyed()
const trusted = event => alive(panel) && event.sender === panel.webContents
function send(win, channel, data) {
  if (alive(win) && !quitting) win.webContents.send(channel, data)
}
function showChecklist(snapshot) {
  if (!alive(checklist)) return
  if (quitting || !snapshot?.hasPlan) {
    if (!quitting) checklist.hide()
    return
  }
  send(checklist, 'checklist', snapshot)
  const area = screen.getPrimaryDisplay().workArea
  const width = 360
  const height = Math.min(430, 102 + Math.min(snapshot.steps.length, 8) * 36 + (snapshot.detail ? 24 : 0))
  if (!checklistPositioned) {
    checklist.setBounds({ x: area.x + area.width - width - 14, y: area.y + 14, width, height })
    checklistPositioned = true
  } else {
    const placed = checklist.getBounds()
    checklist.setBounds({ x: placed.x, y: placed.y, width, height })
  }
  if (!checklist.isVisible()) checklist.showInactive()
}

async function readKey() {
  try { return (await safeStorage.decryptStringAsync(fs.readFileSync(keyPath))).result }
  catch { return '' }
}
function readSetting(name) {
  try { return fs.readFileSync(path.join(app.getPath('userData'), name), 'utf8').trim() } catch { return '' }
}
function writeSetting(name, value) {
  const file = path.join(app.getPath('userData'), name)
  fs.writeFileSync(file + '.new', value, 'utf8')
  fs.renameSync(file + '.new', file)
}
function qwenConfig() {
  return resolveQwenConfig({
    storedModel: readSetting('qwen.model'),
    storedWorkspace: readSetting('qwen.workspace'),
    envModel: process.env.SKYDIVE_QWEN_MODEL,
    envWorkspace: process.env.SKYDIVE_QWEN_WORKSPACE_ID,
  })
}
function panelPayload(open) {
  const storedModel = readSetting('qwen.model')
  const storedWorkspace = readSetting('qwen.workspace')
  const effective = qwenConfig()
  return {
    open, saved: hasKey,
    model: defaultSettingsSelection({ storedModel, storedWorkspace, hasKey }),
    workspaceId: normalizeWorkspace(storedWorkspace),
    effectiveModel: effective.model,
    envOverride: Boolean((process.env.SKYDIVE_QWEN_MODEL ?? '').trim() || normalizeWorkspace(process.env.SKYDIVE_QWEN_WORKSPACE_ID)),
  }
}

function layout(open, reset = false) {
  const area = screen.getPrimaryDisplay().workArea
  const width = open ? 360 : 284
  const height = open ? 350 : 66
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
  send(panel, 'panel', panelPayload(open))
}

function display(data, ms = 0) {
  if (!alive(overlay) || quitting) return
  clearTimeout(hideTimer)
  if (!data) { overlayLayer=null; overlay.hide(); return }
  const b=overlay.getBounds()
  overlayLayer=data.point
    ? {kind:'cursor',x:b.x+data.point.x-5,y:b.y+data.point.y-5,width:38,height:41}
    : {kind:'subtitle',x:b.x+b.width/2-300,y:b.y+b.height*.72,width:600,height:b.height*.2}
  if (!overlay.isVisible()) overlay.showInactive()
  send(overlay, 'display', data)
  if (ms) hideTimer = setTimeout(() => display(null), ms)
}
function visibleLayers(){
  const layers=[]
  for(const [kind,win] of [['panel',panel],['checklist',checklist]])
    if(alive(win)&&win.isVisible())layers.push({kind,...win.getBounds()})
  if(!protectContent && overlayLayer && overlay.isVisible())layers.push(overlayLayer)
  return layers
}

function clearPreview(){
  previews=[]
  if(alive(debugWindow))debugWindow.destroy()
}
function viewPreview(){
  if(!diagnostic || controller || !previews.length || quitting)return
  if(alive(debugWindow)){debugWindow.focus();return}
  const win=debugWindow=new BrowserWindow({width:1040,height:730,title:'Skydive · 最近发送的画面',
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,partition:'sky-preview'}})
  win.setContentProtection(true)
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  const html='<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>body{background:#101725;color:white;font:15px system-ui}img{width:100%}</style><main></main>'
  win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(()=>{
    if(!alive(win)||controller)return
    const data=previews.map(({image,meta:m})=>[image,'#'+m.frame_id+' · '+m.kind+' · '+m.width+'×'+m.height+' · JPEG '+m.quality+' · '+m.bytes+' B · '+m.ageMs+' ms'])
    return win.webContents.executeJavaScript('for(const [src,label] of '+JSON.stringify(data)+'){const m=document.querySelector("main");m.append(label);const i=document.createElement("img");i.src="data:image/jpeg;base64,"+src;m.append(i)}')
  }).catch(()=>{})
}

function makeObserver(signal,trace) {
  const source=new FrameSource(nativeImage,async size=>{
    const id=screen.getPrimaryDisplay().id
    const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:size})
    const target=sources.find(s=>s.display_id===String(id)) ??
      (sources.length===1&&screen.getAllDisplays().length===1?sources[0]:null)
    if(!target?.thumbnail)throw Error('No primary frame')
    return target.thumbnail
  })
  signal.addEventListener('abort',()=>source.close(),{once:true})
  return new VisualObserver({signal,trace,onSpeech:f=>turn?.image(f),read:async()=>{
    for(let attempt=0;attempt<2;attempt++){
      const {id,bounds,scaleFactor}=screen.getPrimaryDisplay()
      const foreground=driver.foreground()
      const layers=visibleLayers()
      const {raw,backend}=await source.read({width:Math.round(bounds.width*scaleFactor),height:Math.round(bounds.height*scaleFactor)})
      signal.throwIfAborted()
      if(driver.foreground()===foreground)return makeFrame(raw,{id,bounds,scaleFactor,foreground,layers,backend})
    }
    throw Error('Focus changed')
  }})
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
function endConnection(code = 'USER_STOP') {
  controller?.abort()
  controller = null
  const old = turn
  turn = null
  old?.end(undefined, code)
}
function showResult(message) {
  display(message ? { text: message, final: true } : null, Math.min(20000, 4500 + (message?.length ?? 0) * 160))
}
function cancel(message = '已停止') {
  const active = Boolean(activeKey)
  activeKey = ''
  clearPreview()
  endConnection('USER_CANCEL')
  taskLedger?.reset()
  if (globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape')
  send(panel, 'idle')
  showResult(active ? message : null)
}

function beginUtterance() {
  if (!activeKey || quitting) return
  display(null)
  send(overlay, 'display', { reset: true })
  // An interrupted operation must never execute late actions in a new turn.
  const keepTask = Boolean(taskLedger?.hasPlan() && !taskLedger.isComplete())
  const inherited = keepTask
  if (turn && turn.phase !== 'ready') {
    endConnection('INTERRUPTED_BY_USER')
    if (inherited) taskLedger.setStatus('revising', '正在听取你的修正…')
  } else if (!keepTask) {
    taskLedger?.reset()
  }
  clearPreview()
  controller = new AbortController()
  const {signal}=controller
  lastPrepareAt = 0
  const modelConfig = qwenConfig()
  const baseTrace = telemetry.beginTurn(turn?.model??modelConfig.model, inherited)
  const diagnosticsTurn = diagnostics?.beginTurn({
    taskId: baseTrace.taskId, turnId: baseTrace.turnId,
    model: baseTrace.model ?? turn?.model ?? modelConfig.model, inherited,
  }) ?? null
  const trace = event => {
    baseTrace(event)
    diagnosticsTurn?.trace(event)
  }
  const observer=makeObserver(signal,trace)
  const hooks={
    ...observationHooks(observer,grounder,screen,trace,()=>display(null)),
    preview:(image,meta)=>{
      if(!diagnostic || signal.aborted)return
      if(meta.kind!=='zoom')previews=[]
      previews.push({image,meta})
    },
    launch: (name, frame) => launchApp(name, signal, frame),
    ground: async (action, frame, opts) => {
      const evidence={}
      let result
      try {
        result=await grounder.groundClick(action,frame,screen,{...opts,inspect:true,
          report:data=>Object.assign(evidence,data)})
      } catch (error) {
        diagnosticsTurn?.detail({
          type:'ground_error', responseSeq:turn?.diagResponse??null, frameId:frame.frame_id, action,
          error:error?.message??String(error), evidence,
        })
        throw error
      }
      diagnosticsTurn?.detail({
        type:'ground_result', responseSeq:turn?.diagResponse??null, frameId:frame.frame_id, action,
        via:result?.via??null, blocked:Boolean(result?.blocked), code:result?.code??null,
        reason:result?.reason??null, resolvedAction:result?.action??null, region:result?.region??null,
        evidence,
      })
      trace({type:'ground',frame_id:frame.frame_id,raw:coords(action),corrected:coords(result?.action),covered:covers(frame,result?.action??action),
        matched:['label','unique-label','plan-label','inside-editor','point-label','nearby'].includes(result?.via),via:result?.via,blocked:!!result?.blocked,code:result?.code,...evidence})
      return result
    },
    windows: () => grounder.windows(),
    act: async (action, frame, context) => {
      const result=await perform(action, frame, { driver, screen, panel, overlay, signal,
      focusAnchor: context?.focusAnchor,
      recheck:()=>observer.guard(frame,action,{force:true,regions:context?.regions}),
      verifyFocus: (a, f, anchor, signal) => grounder.verifyFocus(a, f, anchor, screen, signal),
      pointer: point => display({ point }) })
      if(!signal.aborted && overlayLayer?.kind==='cursor')hideTimer=setTimeout(()=>display(null),155)
      return result
    },
    transcript: heard => display({ heard }),
    prepare: prepareFromTranscript,
    caption: text => display({ text }),
    trace,
    diagnose: diagnosticsTurn?.detail,
    committed: () => {
      observer.set('thinking')
      display(null)
      send(panel, 'processing')
    },
    complete: message => {
      if (connection !== turn) return
      controller?.abort()
      controller = null
      send(panel, 'listening')
      showResult(message)
    },
    stop: (message, wasReady) => {
      if (connection !== turn) return
      controller?.abort()
      controller = turn = null
      if (!wasReady) {
        send(panel, 'listening')
        showResult(message)
      }
    }
  }
  const connection=turn??new QwenTurn(activeKey,hooks,undefined,{...modelConfig,ledger:taskLedger,inherited})
  if(turn){
    turn.hooks=hooks
    turn.resume()
  }
  turn=connection
  observer.start()
}

function registerActions() {
  ipcMain.on('close', event => { if (trusted(event)) app.quit() })
  ipcMain.on('settings', (event, open) => {
    if (trusted(event) && !activeKey) layout(Boolean(open) || !hasKey)
  })
  ipcMain.handle('save', async (event, input) => {
    if (!trusted(event) || activeKey || !expanded || !input || typeof input !== 'object' || Array.isArray(input))
      return { ok: false, error: 'save_failed' }
    const key = typeof input.key === 'string' ? input.key.trim() : ''
    const model = normalizeModel(input.model)
    if (!model) return { ok: false, error: 'model_invalid' }
    const rawWorkspace = typeof input.workspace === 'string' ? input.workspace.trim() : ''
    const workspace = normalizeWorkspace(rawWorkspace)
    if (model === MODEL_FLASH) {
      if (!rawWorkspace) return { ok: false, error: 'workspace_required' }
      if (!workspace) return { ok: false, error: 'workspace_invalid' }
    }
    if (!key && !hasKey) return { ok: false, error: 'key_invalid' }
    if (key && !/^sk-[a-zA-Z0-9._-]{8,512}$/.test(key)) return { ok: false, error: 'key_invalid' }
    let encrypted = null
    if (key) {
      try {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error()
        encrypted = await safeStorage.encryptStringAsync(key)
      } catch { return { ok: false, error: 'save_failed' } }
    }
    if (quitting || !trusted(event) || !expanded || activeKey) return { ok: false, error: 'save_failed' }
    try {
      if (encrypted) {
        fs.writeFileSync(keyPath + '.new', encrypted)
        fs.renameSync(keyPath + '.new', keyPath)
      }
      writeSetting('qwen.model', model)
      if (workspace) writeSetting('qwen.workspace', workspace)
      else fs.rmSync(path.join(app.getPath('userData'), 'qwen.workspace'), { force: true })
      hasKey = true
      layout(false)
      return { ok: true, config: panelPayload(false) }
    } catch { return { ok: false, error: 'save_failed' } }
  })
  ipcMain.handle('start', async event => {
    if (!trusted(event) || expanded || activeKey) return false
    const key = await readKey()
    if (quitting || !trusted(event) || expanded || activeKey) return false
    if (!key) { hasKey = false; layout(true); return false }
    display(null)
    try {
      activeKey = key
      if (!driver) driver = createWindowsInputDriver(screen)
      if (!launchApp) launchApp = createLauncher(app)
      if (!grounder) {
        grounder = new UiaBridge({
          scriptPath: app.isPackaged
            ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'native', 'uia-helper.ps1')
            : path.join(import.meta.dirname, '..', 'native', 'uia-helper.ps1'),
        })
        grounder.warm()
      }
      clearPreview()

      globalShortcut.register('Escape', () => cancel())
      return true
    } catch {
      cancel('桌面控制启动失败，请重新打开 Skydive Self')
      return false
    }
  })
  ipcMain.on('begin', event => {
    if (trusted(event)) {
      try { beginUtterance() } catch { cancel('暂时无法开启千问对话') }
    }
  })
  ipcMain.on('pcm', (event, data) => {
    if (trusted(event) && turn && data instanceof Uint8Array && data.byteLength === 3200) {
      try { turn.audio(Buffer.from(data)) } catch { cancel() }
    }
  })
  ipcMain.on('finish', event => {
    if (!trusted(event) || !activeKey) return
    if (turn) turn.finish()
    else send(panel, 'listening')
  })
  ipcMain.on('stop', (event, reason) => {
    if (!trusted(event)) return
    cancel(reason === 'mic' ? '无法使用麦克风，请检查 Windows 麦克风权限和输入设备' : '已停止')
  })
}

function makeWindow(isPanel) {
  const win = new BrowserWindow({
    title: isPanel ? 'Skydive Self' : 'Skydive 字幕', show: false, width: 348, height: 244,
    frame: false, transparent: true, hasShadow: false, resizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: !isPanel, alwaysOnTop: true,
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      devTools: false, additionalArguments: isPanel ? [] : ['--skydive-overlay'] }
  })
  win.setMenu(null)
  win.setContentProtection(protectContent)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => { if (!quitting) app.quit() })
  return win
}

function makeChecklistWindow() {
  const win = new BrowserWindow({
    title: 'Skydive 任务清单', show: false, width: 360, height: 220,
    frame: false, transparent: true, hasShadow: true, resizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      devTools: false, additionalArguments: ['--skydive-checklist'] }
  })
  win.setMenu(null)
  win.setContentProtection(protectContent)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('render-process-gone', () => { if (!quitting) app.quit() })
  return win
}

async function launch() {
  keyPath = path.join(app.getPath('userData'), 'qwen.key')
  telemetry = new TaskTelemetry(path.join(app.getPath('userData'), 'trace.jsonl'), { version: app.getVersion() })
  // 0.5.18 test builds record verbose diagnostics by default so double-clicking
  // the portable exe is enough. Set SKYDIVE_DIAGNOSTICS=0 to turn it off.
  const diagnosticsSwitch = String(process.env.SKYDIVE_DIAGNOSTICS ?? '1').trim().toLowerCase()
  if (!['0', 'false', 'off'].includes(diagnosticsSwitch)) {
    diagnostics = new TaskDiagnostics(path.join(app.getPath('userData'), 'diagnostics.jsonl'), { version: app.getVersion() })
    console.log('Skydive verbose diagnostics enabled:', diagnostics.file)
  }
  taskLedger = new TaskLedger({ onChange: showChecklist })
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(Boolean(activeKey && alive(panel) && wc === panel.webContents && permission === 'media'
      && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))
  })
  panel = makeWindow(true)
  overlay = makeWindow(false)
  checklist = makeChecklistWindow()
  panel.on('closed', () => { if (!quitting) app.quit() })
  overlay.setBounds(screen.getPrimaryDisplay().bounds)
  overlay.setIgnoreMouseEvents(true)
  registerActions()
  if(diagnostic)globalShortcut.register('Control+Shift+F8',viewPreview)
  for (const event of ['lock-screen', 'suspend']) powerMonitor.on(event, () => { if (activeKey) cancel() })
  await Promise.all([panel.loadFile(path.join(import.meta.dirname, '../ui/index.html')),
    overlay.loadFile(path.join(import.meta.dirname, '../overlay/index.html')),
    checklist.loadFile(path.join(import.meta.dirname, '../checklist/index.html'))])
  hasKey = Boolean(await readKey())
  if (quitting) return
  layout(!hasKey, true)
  const reset = () => {
    if (quitting || !alive(panel) || !alive(overlay)) return
    cancel()
    overlay.setBounds(screen.getPrimaryDisplay().bounds)
    layout(expanded, true)
    checklistPositioned = false
    showChecklist(taskLedger?.snapshot())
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
    endConnection('APP_QUIT')
    grounder?.close()
    globalShortcut.unregisterAll()
  })
  app.whenReady().then(launch).catch(error => {
    console.error('Skydive startup failed', error)
    app.quit()
  })
}
