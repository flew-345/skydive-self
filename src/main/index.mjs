import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, powerMonitor, safeStorage, screen, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { createWindowsInputDriver } from '../native/windows-input.mjs'
import { createLauncher } from './launcher.mjs'
import { UiaBridge } from '../native/uia.mjs'
import { QwenTurn } from '../provider-broker/qwen.mjs'
import { capturePrimary, perform } from './desktop.mjs'
import { TaskLedger } from '../agent/task-ledger.mjs'
import { TaskTelemetry } from '../agent/task-telemetry.mjs'

let panel, overlay, checklist, driver, launchApp, grounder, keyPath, turn, controller, hideTimer
let taskLedger, telemetry
let checklistPositioned = false
let latestFrame = null
let frameStreamId = 0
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
  const height = Math.min(430, 82 + snapshot.steps.length * 36 + (snapshot.detail ? 24 : 0))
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
function qwenConfig() {
  const rawWorkspace = (process.env.SKYDIVE_QWEN_WORKSPACE_ID || readSetting('qwen.workspace')).trim()
  const workspaceId = /^[A-Za-z0-9][A-Za-z0-9-]{2,64}$/.test(rawWorkspace) ? rawWorkspace : ''
  const requested = (process.env.SKYDIVE_QWEN_MODEL || readSetting('qwen.model')).trim()
  const model = workspaceId
    ? (/^[A-Za-z0-9._-]{3,80}$/.test(requested) ? requested : 'qwen3.8-omni-flash-realtime')
    : 'qwen3.5-omni-plus-realtime'
  return { model, workspaceId }
}

function layout(open, reset = false) {
  const area = screen.getPrimaryDisplay().workArea
  const width = open ? 348 : 224
  const height = open ? 244 : 66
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
  send(panel, 'panel', { open, saved: hasKey })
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
    connection.image(latestFrame)
  }
  const loop = async () => {
    while (id === frameStreamId && turn === connection && connection.phase !== 'closed') {
      const started = performance.now()
      let frame = null
      try { frame = await captureScreen() } catch {}
      if (id !== frameStreamId || turn !== connection || connection.phase === 'closed') return
      if (frame) connection.image(frame)
      const wait = Math.max(0, 1000 - (performance.now() - started))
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
function endConnection(code = 'USER_STOP') {
  stopFrameStream()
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
  latestFrame = null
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
  controller = new AbortController()
  lastPrepareAt = 0
  if (turn) { turn.resume(); startFrameStream(turn); return }
  const modelConfig = qwenConfig()
  telemetry?.record({ type: 'turn_start', model: modelConfig.model, inherited })
  const connection = new QwenTurn(activeKey, {
    capture: captureScreen,
    launch: (name, frame) => launchApp(name, controller.signal, frame),
    ground: (action, frame) => grounder ? grounder.groundClick(action, frame, screen) : action,
    windows: () => grounder ? grounder.windows() : null,
    act: (action, frame, context) => perform(action, frame, { driver, screen, panel, overlay, signal: controller.signal,
      focusAnchor: context?.focusAnchor,
      verifyFocus: (a, f, anchor, signal) => grounder ? grounder.verifyFocus(a, f, anchor, screen, signal) : { ok: true, verified: false },
      pointer: point => display({ point }) }),
    transcript: heard => display({ heard }),
    prepare: prepareFromTranscript,
    caption: text => display({ text }),
    trace: event => telemetry?.record(event),
    committed: () => {
      stopFrameStream()
      display(null)
      send(panel, 'processing')
    },
    complete: message => {
      if (connection !== turn) return
      stopFrameStream()
      controller = null
      send(panel, 'listening')
      showResult(message)
    },
    stop: (message, wasReady) => {
      if (connection !== turn) return
      stopFrameStream()
      controller?.abort()
      controller = turn = null
      if (!wasReady) {
        send(panel, 'listening')
        showResult(message)
      }
    }
  }, undefined, { ...modelConfig, ledger: taskLedger, inherited })
  turn = connection
  startFrameStream(connection)
}

function registerActions() {
  ipcMain.on('close', event => { if (trusted(event)) app.quit() })
  ipcMain.on('settings', (event, open) => {
    if (trusted(event) && !activeKey) layout(Boolean(open) || !hasKey)
  })
  ipcMain.handle('save', async (event, value) => {
    if (!trusted(event) || activeKey || !expanded || typeof value !== 'string') return false
    const key = value.trim()
    if (!/^sk-[a-zA-Z0-9._-]{8,512}$/.test(key)) return false
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error()
      const encrypted = await safeStorage.encryptStringAsync(key)
      if (quitting || !trusted(event) || !expanded || activeKey) return false
      fs.writeFileSync(keyPath + '.new', encrypted)
      fs.renameSync(keyPath + '.new', keyPath)
      hasKey = true
      layout(false)
      return true
    } catch { return false }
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
      latestFrame = null
      captureScreen().catch(() => {})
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
    stopFrameStream()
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
  telemetry = new TaskTelemetry(path.join(app.getPath('userData'), 'trace.jsonl'))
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
