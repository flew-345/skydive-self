import { spawn } from 'node:child_process'

const INTERACTIVE = new Set([
  'Button', 'Hyperlink', 'MenuItem', 'TabItem', 'ListItem', 'TreeItem', 'DataItem',
  'CheckBox', 'RadioButton', 'Edit', 'ComboBox', 'SplitButton', 'Slider', 'Spinner',
])
// Text editors are deliberately excluded: moving a caret to the centre of a
// large edit box would break click-to-place-caret behaviour. These are the
// compact, clickable controls that are safe to centre-snap when the model
// omitted a label or its label did not match UIA's accessible name.
const SNAP_TYPES = new Set([
  'Button', 'Hyperlink', 'MenuItem', 'TabItem', 'ListItem', 'TreeItem', 'DataItem',
  'CheckBox', 'RadioButton', 'SplitButton', 'Slider', 'Spinner',
])

export const isTrack = a => a.percent !== undefined || /进度|时间轴|滑块|音量条|seek|slider|timeline|playback position/i.test(a.target ?? '')
export const sensitive = /保存|另存|删除|移除|清空|清除|发送|提交|付款|支付|下单|购买|确认|同意|授权|关闭|退出|卸载|发布|save|delete|remove|send|submit|pay|buy|confirm|close|purchase|publish|allow|install/i
const blocked = reason => ({blocked:true, reason})
function gap(node, point) {
  return Math.hypot(Math.max(node.x - point.x,0,point.x-node.x-node.w),
    Math.max(node.y-point.y,0,point.y-node.y-node.h))
}

export function normalizeControlLabel(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '').replace(/[\p{P}\p{S}]/gu, '')
}

function scoreName(name, target) {
  if (!name || !target) return 0
  if (name === target) return 3
  const shortest = Math.min(name.length, target.length)
  if (shortest >= 2 && (name.startsWith(target) || target.startsWith(name))) return 2
  return 0
}

// Pick a unique, high-confidence accessible control matching the model's
// optional target label.
export function pickControl(nodes, targetLabel, point = { x: 0, y: 0 }) {
  const target = normalizeControlLabel(targetLabel)
  if (!target || !Array.isArray(nodes)) return null
  let best = null
  for (const node of nodes) {
    if (!node || node.enabled === false || typeof node.name !== 'string') continue
    if (![node.x, node.y, node.w, node.h].every(Number.isFinite) || node.w <= 0 || node.h <= 0) continue
    const name = normalizeControlLabel(node.name)
    const score = scoreName(name, target)
    if (score < 2) continue
    const cx = node.x + node.w / 2
    const cy = node.y + node.h / 2
    const distance = Math.hypot(cx - point.x, cy - point.y)
    const interactive = INTERACTIVE.has(String(node.type || ''))
    const area = node.w * node.h
    const candidate = { node, score, distance, interactive, area }
    if (!best ||
        candidate.score > best.score ||
        (candidate.score === best.score && candidate.interactive !== best.interactive && candidate.interactive) ||
        (candidate.score === best.score && candidate.interactive === best.interactive && candidate.distance < best.distance - 0.5) ||
        (candidate.score === best.score && candidate.interactive === best.interactive &&
          Math.abs(candidate.distance - best.distance) <= 0.5 && candidate.area < best.area)) {
      best = candidate
    }
  }
  return best ? best.node : null
}

// Fallback for small grounding errors: snap to the nearest compact,
// interactive control within a small radius. `point` and `radius` are in
// physical screen pixels. Returns null when nothing is close enough.
export function pickNearestControl(nodes, point, radius = 40) {
  if (!Array.isArray(nodes) || !point || !(radius > 0)) return null
  let best = null
  for (const node of nodes) {
    if (!node || node.enabled === false || !SNAP_TYPES.has(String(node.type || ''))) continue
    if (![node.x, node.y, node.w, node.h].every(Number.isFinite) || node.w <= 0 || node.h <= 0) continue
    const right = node.x + node.w
    const bottom = node.y + node.h
    const dx = Math.max(node.x - point.x, 0, point.x - right)
    const dy = Math.max(node.y - point.y, 0, point.y - bottom)
    const distance = Math.hypot(dx, dy)
    if (distance > radius) continue
    const area = node.w * node.h
    const candidate = { node, distance, area }
    if (!best ||
        candidate.distance < best.distance - 0.5 ||
        (Math.abs(candidate.distance - best.distance) <= 0.5 && candidate.area < best.area)) {
      best = candidate
    }
  }
  return best ? best.node : null
}

function centerAction(action, control, frame, screen, via) {
  const center = screen.screenToDipPoint({
    x: Math.round(control.x + control.w / 2),
    y: Math.round(control.y + control.h / 2),
  })
  const x = Math.round((center.x - frame.bounds.x) * 1000 / (frame.bounds.width - 1))
  const y = Math.round((center.y - frame.bounds.y) * 1000 / (frame.bounds.height - 1))
  if (![x,y].every(n=>Number.isFinite(n) && n>=0 && n<=1000))
    return blocked('控件不在主屏内，请重新定位。')
  return {action:{...action,x,y},via}
}

const tabTitle=s=>String(s??'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase()
export function tabClosePoint(snapshot,action,frame,screen){
  const refuse=()=>blocked('无法唯一确认标签页及其关闭按钮。请用 target 填“关闭标签页：标题中独有的连续文字”，有歧义先询问。')
  const name=tabTitle(action.target).match(/^关闭标签页:\s*(.+)$/)?.[1]?.trim()
  if(!name || name.length<2 || !snapshot?.ok || snapshot.truncated || action.count===2 || action.button==='right' || isTrack(action))return refuse()
  const tabs=snapshot.nodes.filter(n=>n.type==='TabItem' && n.enabled && n.tabOwner)
  const matches=tabs.filter(n=>tabTitle(n.name).includes(name))
  if(tabs.length<2 || matches.length!==1)return refuse()
  const tab=matches[0]
  const buttons=snapshot.nodes.filter(n=>n.type==='Button' && n.enabled && n.tabOwner===tab.tabOwner &&
    /^(关闭|关闭此标签页|关闭标签页|关闭选项卡|close|close tab)(?:\s*\(ctrl\+w\))?$/i.test(tabTitle(n.name)) &&
    n.w>0 && n.h>0 && n.x>=tab.x-2 && n.y>=tab.y-2 &&
    n.x+n.w<=tab.x+tab.w+2 && n.y+n.h<=tab.y+tab.h+2)
  if(buttons.length!==1)return refuse()
  const point=centerAction(action,buttons[0],frame,screen,'tab-close')
  return {...point,title:tab.name,count:tabs.length}
}

export class UiaBridge {
  constructor({ scriptPath, timeoutMs = 580 }) {
    this.scriptPath = scriptPath
    this.timeoutMs = timeoutMs
    this.child = null
    this.sequence = 0
    this.pending = new Map()
    this.disabled = false
    this.closed = false
    this.cache = null
  }

  start() {
    if (this.closed || this.disabled) return
    if (this.child) return
    this.child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath,
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const child = this.child
    const lost = () => { if (this.child === child) this.reset() }
    this.child.stdout.setEncoding('utf8')
    let buffered = ''
    this.child.stdout.on('data', (chunk) => {
      buffered += chunk
      let newline
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).trim()
        buffered = buffered.slice(newline + 1)
        if (!line) continue
        let message
        try { message = JSON.parse(line) } catch { continue }
        const waiter = this.pending.get(message.id)
        if (!waiter) continue
        this.pending.delete(message.id)
        clearTimeout(waiter.timer)
        waiter.resolve(message)
      }
    })
    this.child.on('error', lost)
    this.child.on('exit', lost)
    this.child.stdin.on('error', lost)
  }

  reset() {
    if (this.child) {
      const old = this.child
      this.child = null
      old.kill()
    }
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.resolve(null)
    }
    this.pending.clear()
  }

  request(payload, timeoutMs = this.timeoutMs) {
    try { this.start() } catch { return Promise.resolve(null) }
    if (!this.child) return Promise.resolve(null)
    const id = ++this.sequence
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // A hung UIA provider must not block the next click. Restart lazily.
        this.reset()
        resolve(null)
      }, timeoutMs)
      this.pending.set(id, { resolve, timer })
      try {
        this.child.stdin.write(JSON.stringify({ id, ...payload }) + '\n')
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        this.reset()
        resolve(null)
      }
    })
  }

  warm() {
    this.request({ cmd: 'ping' }, 1500).catch(() => {})
  }

  async snapshot(hwnd, { budgetMs = 400, timeoutMs = this.timeoutMs, fresh = false } = {}) {
    if (hwnd == null) return null
    if (!fresh && this.cache && this.cache.hwnd === String(hwnd) && performance.now() - this.cache.at < 1800) return this.cache.snapshot
    const result = await this.request({ cmd: 'snapshot', hwnd: String(hwnd), budgetMs }, timeoutMs)
    return result && result.ok ? result : null
  }

  // Partial transcription is only used to warm this cache. It never executes
  // an action by itself; a fresh foreground/accessibility check still happens
  // if the cached snapshot is stale or the foreground window changed.
  async prefetch(hwnd) {
    if (this.closed || this.disabled || hwnd == null) return
    const result = await this.snapshot(hwnd, { fresh: true })
    if (result?.nodes?.length) this.cache = { hwnd: String(hwnd), at: performance.now(), snapshot: result }
  }

  async tabs(frame){
    return this.request({cmd:'snapshot',hwnd:String(frame.foreground),tabsOnly:true,budgetMs:750,maxDepth:24},1100)
  }
  async groundClick(action, frame, screen, refresh=false) {
    if (!action || action.name !== 'click') return action
    if (!frame?.bounds || !screen) return action
    if (/^[×✕✖❌]\uFE0F?$/u.test(action.target?.trim() ?? '')) action = {...action,target:'关闭'}
    const labelOnly = action.x === undefined && action.y === undefined
    const snapshot = await this.snapshot(frame.foreground, {fresh:refresh || isTrack(action) || labelOnly || sensitive.test(action.target ?? '')})
    this.cache = null
    let label = normalizeControlLabel(action.target)
    if (label==='关闭' || label==='close') {
      const closeNames = snapshot?.nodes?.filter(n=>n.enabled && n.type==='Button' && ['close','关闭'].includes(normalizeControlLabel(n.name))) ?? []
      if (closeNames.length===1) label=normalizeControlLabel(closeNames[0].name)
    }
    if (labelOnly && isTrack(action)) return blocked('滑块需要坐标。')
    if (labelOnly) {
      // Never infer a missing axis or use prefix/nearest matching without a point.
      const refuse = () => blocked('没有找到唯一且可确认的按钮，请同时提供 x、y 两个数字坐标。')
      if (!label || sensitive.test(label) || snapshot?.truncated || !snapshot?.nodes?.length ||
          (action.button ?? 'left') !== 'left' || (action.count ?? 1) !== 1) return refuse()
      const exact = s => String(s ?? '').normalize('NFKC').trim().toLowerCase()
      const matches = snapshot.nodes.filter(n=>INTERACTIVE.has(n.type) && exact(n.name)===exact(action.target))
      if (matches.length !== 1) return refuse()
      const node = matches[0], scale = frame.scaleFactor || 1
      if (node.type !== 'Button' || !node.enabled || !(node.w>0 && node.h>0) ||
          node.w>320*scale || node.h>100*scale) return refuse()
      return centerAction(action,node,frame,screen,'unique-label')
    }
    const fallback = via => sensitive.test(label)
      ? blocked('没有确认目标按钮，请核对控件文字或用 ask 询问。') : {action,via}
    if (isTrack(action) && sensitive.test(label)) return blocked('滑块目标与敏感控件冲突。')
    if (!snapshot?.nodes?.length) return fallback(snapshot ? 'empty' : 'unavailable')
    try {
      const dipPoint = {
        x: frame.bounds.x + Math.round((frame.bounds.width - 1) * action.x / 1000),
        y: frame.bounds.y + Math.round((frame.bounds.height - 1) * action.y / 1000),
      }
      const physical = screen.dipToScreenPoint(dipPoint)
      const scale = frame.scaleFactor || 1
      const near = snapshot.nodes.filter(n => INTERACTIVE.has(n.type) && n.w > 0 && n.h > 0 && gap(n,physical) <= 32*scale)
      const inside = near.filter(n => gap(n,physical) === 0)
      const sliders = near.filter(n => n.type === 'Slider' && n.enabled !== false)
      if (isTrack(action) || (label && sliders.some(n=>normalizeControlLabel(n.name)===label)) || (!label && sliders.length && action.button !== 'right')) {
        if (inside.some(n=>sensitive.test(n.name)) || sliders.length > 1)
          return blocked('目标与其他控件重叠，请重新定位。')
        if (!sliders.length) {
          if (near.some(n=>n.type==='Slider')) return blocked('滑块不可用。')
          if (inside.length) return blocked('滑块位置与可交互控件重叠。')
          return {action,via:'track-visual'}
        }
        const s = sliders[0]
        if (action.button==='right' || action.count===2 || sensitive.test(s.name) || inside.some(n=>n!==s && n.type==='Button')) return blocked('滑块位置存在冲突。')
        const horizontal = s.w >= s.h
        const axis = horizontal ? physical.x-s.x : physical.y-s.y
        const length = horizontal ? s.w : s.h
        if (axis < 0 || axis >= length) return blocked('请重新定位到滑块范围内。')
        const along = action.percent == null ? axis : (length-1)*(horizontal?action.percent:100-action.percent)/100
        const node = horizontal ? {...s,x:s.x+along,w:0} : {...s,y:s.y+along,h:0}
        return centerAction(action,node,frame,screen,'slider')
      }
      let control
      if (label) {
        const candidates = snapshot.nodes.filter(n => INTERACTIVE.has(n.type) && gap(n,physical) <= 96*scale &&
          (normalizeControlLabel(n.name) === label || (!sensitive.test(n.name) && !sensitive.test(label))))
        control = pickControl(candidates, label, physical)
        if (!control && near.some(n => n.name && (gap(n,physical) === 0 || SNAP_TYPES.has(n.type))))
          return blocked('附近控件与目标文字不符。请核对目标和坐标，不要省略标签强行重试。')
        if (control && inside.some(n => n !== control && sensitive.test(n.name) && gap(control,physical) > 0))
          return blocked('落点与其他重要按钮重叠，请重新定位。')
        if (control && ['Edit','ComboBox'].includes(control.type) && gap(control,physical) === 0)
          return {action,via:'inside-editor'}
      } else {
        // Never move a caret, guess between neighbours or redirect a right-click.
        if (inside.some(n => !SNAP_TYPES.has(n.type)) || action.button === 'right')
          return {action,via:'coordinates'}
        const compact = near.filter(n => SNAP_TYPES.has(n.type) && n.w <= 220*scale && n.h <= 80*scale)
        const choices = compact.filter(n => gap(n,physical) === 0)
        const pool = choices.length ? choices : compact
        if (pool.length === 1 && pool[0].name && !sensitive.test(pool[0].name))
          control = pickNearestControl(pool, physical, 32*scale)
        else if (!choices.length && pool.length > 1 && !snapshot.truncated &&
          pool.every(n => n.enabled !== false && n.name && !sensitive.test(n.name))) {
          // A narrow gap between rows can put two controls in the search radius.
          // Snap only a very small miss with a clear distance margin in DIP.
          const [first,second] = pool.map(n=>({node:n,d:gap(n,physical)/scale})).sort((a,b)=>a.d-b.d)
          if (first.d <= 8 && second.d-first.d >= 12) control = first.node
        }
        if (inside.some(n => sensitive.test(n.name)))
          return blocked('该按钮需要明确目标文字，请先核对标签。')
      }
      if (control?.type === 'Slider') return blocked('请标明滑块或进度条并重新定位。')
      if (!control) return fallback(snapshot.truncated ? 'partial' : 'coordinates')
      return centerAction(action,control,frame,screen,label ? 'label' : 'nearby')
    } catch {
      return fallback('unavailable')
    }
  }

  close() {
    this.closed = true
    this.reset()
  }
}
