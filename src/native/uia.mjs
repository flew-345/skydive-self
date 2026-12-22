import { surfaces } from './surfaces.mjs'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { canonicalKey } from '../agent/action-validator.mjs'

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

const sensitive = /保存|另存|删除|移除|清空|清除|发送|提交|付款|支付|下单|购买|确认|同意|授权|关闭|退出|卸载|发布|save|delete|remove|send|submit|pay|buy|confirm|close|purchase|publish|allow|install/i
const blocked = (reason, code = 'GROUNDING_BLOCKED') => ({blocked:true, reason, code})
const manual = /删除|清空|发送|付款|支付|下单|转账|购买|授权|卸载|发布|delete|send|purchase|authorize|publish|uninstall|\bpay\b/i
const confirm = () => blocked('该操作需要你核对后手动完成，已暂停。','MANUAL_CONFIRMATION')
const EDITABLE_TYPES = new Set(['Edit', 'Document', 'ComboBox'])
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

function modelRegion(control, frame, screen) {
  const bounds=frame?.bounds
  if(!control || !bounds || !(bounds.width>1) || !(bounds.height>1))return null
  const toDip=point=>screen?.screenToDipPoint?screen.screenToDipPoint(point):point
  const a=toDip({x:control.x,y:control.y}), b=toDip({x:control.x+control.w,y:control.y+control.h})
  if(!a || !b)return null
  const clamp=n=>Math.max(0,Math.min(1000,n))
  const x0=clamp((a.x-bounds.x)*1000/(bounds.width-1)), x1=clamp((b.x-bounds.x)*1000/(bounds.width-1))
  const y0=clamp((a.y-bounds.y)*1000/(bounds.height-1)), y1=clamp((b.y-bounds.y)*1000/(bounds.height-1))
  return x1>x0 && y1>y0 ? {x:x0,y:y0,width:x1-x0,height:y1-y0}:null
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
  const region=modelRegion(control,frame,screen)
  return {action:{...action,x,y},via,...(region?{region}:{})}
}

export class UiaBridge {
  constructor({ scriptPath, timeoutMs = 320 }) {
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
    if(payload.cmd==='surfaces'){
      try{return Promise.resolve(surfaces())}catch{return Promise.resolve(null)}
    }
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

  async snapshot(hwnd, { budgetMs = 220, timeoutMs = this.timeoutMs, fresh = false } = {}) {
    if (hwnd == null) return null
    if (!fresh && this.cache && this.cache.hwnd === String(hwnd) && performance.now() - this.cache.at < 1800) return this.cache.snapshot
    const result = await this.request({ cmd: 'snapshot', hwnd: String(hwnd), budgetMs }, timeoutMs)
    return result && result.ok ? result : null
  }

  async focus(hwnd, { timeoutMs = this.timeoutMs } = {}) {
    if (hwnd == null) return null
    const result = await this.request({ cmd: 'focus', hwnd: String(hwnd) }, timeoutMs)
    return result?.ok ? result : null
  }

  async windows({ timeoutMs = 1500 } = {}) {
    const result = await this.request({ cmd: 'windows' }, timeoutMs)
    return result?.ok && Array.isArray(result.windows) ? result.windows : null
  }

  // Verify the focused control before typing/pasting. A click anchor is the
  // last click the model asked us to perform; its physical point must land
  // inside the focused control. Without an anchor, an already-focused editor
  // remains directly usable. UIA-unavailable falls open only in that case.
  async verifyFocus(action, frame, anchor, screen, signal) {
    const isInput = action?.name === 'type' ||
      (action?.name === 'key' && canonicalKey(action.key) === 'CTRL+V')
    if (!isInput) return { ok: true, verified: false }
    let point = null
    if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && anchor.bounds) {
      const dip = {
        x: anchor.bounds.x + Math.round((anchor.bounds.width - 1) * anchor.x / 1000),
        y: anchor.bounds.y + Math.round((anchor.bounds.height - 1) * anchor.y / 1000),
      }
      try { point = screen?.dipToScreenPoint ? screen.dipToScreenPoint(dip) : dip } catch {}
    }
    const tolerance = 6 * (anchor?.scaleFactor || frame?.scaleFactor || 1)
    const check = async () => {
      const info = await this.focus(frame?.foreground)
      if (!info || info.found === false || !info.control) return { ok: false, kind: 'unavailable', reason: '未能确认当前输入焦点，已暂停输入。请先点击目标输入框。' }
      const control = info.control
      if (control.enabled === false) return { ok: false, kind: 'not-editable', reason: '当前焦点控件未启用，未输入文字。请先点击目标输入框。' }
      if (control.isPassword) return { ok: false, kind: 'password', reason: '当前焦点是密码或安全输入框，已暂停输入，请手动处理。' }
      if (!EDITABLE_TYPES.has(String(control.type || '')) || control.readOnly === true) {
        return { ok: false, kind: 'not-editable', reason: '当前焦点不在可编辑输入框，未输入文字。请先点击目标输入框。' }
      }
      if (point && [control.x, control.y, control.w, control.h].every(Number.isFinite)) {
        const inside = point.x >= control.x - tolerance && point.x <= control.x + control.w + tolerance &&
          point.y >= control.y - tolerance && point.y <= control.y + control.h + tolerance
        if (!inside) return { ok: false, kind: 'mismatch', reason: '输入焦点仍不在刚点击的目标输入框，未向当前焦点输入。请重新定位目标输入框。' }
      }
      return { ok: true, verified: true, controlType: control.type }
    }
    let result = null
    for (let attempt = 0; attempt < 5; attempt++) {
      signal?.throwIfAborted?.()
      result = await check()
      if (result.ok) return result
      if (point && result.kind !== 'password' && attempt < 4) {
        await delay(90, null, signal ? { signal } : undefined)
        continue
      }
      break
    }
    if (!point && result.kind === 'unavailable') return { ok: true, verified: false }
    return result
  }

  // Partial transcription is only used to warm this cache. It never executes
  // an action by itself; a fresh foreground/accessibility check still happens
  // if the cached snapshot is stale or the foreground window changed.
  async prefetch(hwnd) {
    if (this.closed || this.disabled || hwnd == null) return
    const result = await this.snapshot(hwnd, { fresh: true })
    if (result?.nodes?.length) this.cache = { hwnd: String(hwnd), at: performance.now(), snapshot: result }
  }

  async point(action,frame,screen) {
    const b=frame.bounds
    const p=screen.dipToScreenPoint({x:b.x+Math.round(action.x*(b.width-1)/1000),y:b.y+Math.round(action.y*(b.height-1)/1000)})
    let result=await this.request({cmd:'point',...p},450)
    // Chromium's first hit test can return the document while the renderer
    // refreshes its accessibility hit-test cache after a layout change.
    if(result?.ok && ['Pane','Document','Window'].includes(result.control?.type)){
      await delay(45)
      if(!this.closed)result=await this.request({cmd:'point',...p},450)??result
    }
    return result?.ok ? result.control : null
  }

  async groundClick(action, frame, screen, {retry=false, report=()=>{}, inspect=false, step=''}={}) {
    if (!action || action.name !== 'click') return action
    if (!frame?.bounds || !screen) return action
    const labelOnly = action.x === undefined && action.y === undefined
    if (manual.test(action.target??''))return confirm()
    const snapshot = await this.snapshot(frame.foreground, {fresh:retry || labelOnly || sensitive.test(action.target ?? '')})
    this.cache = null
    const label = normalizeControlLabel(action.target)
    const summarize = nodes=>nodes.slice(0,6).map(({type,x,y,w,h,enabled,name})=>({
      type,x,y,w,h,enabled,exact:!!label && normalizeControlLabel(name)===label,sensitive:sensitive.test(name)
    }))
    const describe = nodes=>report({available:!!snapshot,partial:!!snapshot?.truncated,candidates:summarize(nodes)})
    if (labelOnly) {
      describe((snapshot?.nodes??[]).filter(n=>normalizeControlLabel(n.name)===label))
      // Never infer a missing axis or use prefix/nearest matching without a point.
      const refuse = () => blocked('没有找到唯一且可确认的控件，请同时提供 x、y 两个数字坐标。', 'UNIQUE_LABEL_UNAVAILABLE')
      if (!label || sensitive.test(label) || snapshot?.truncated || !snapshot?.nodes?.length ||
          (action.button ?? 'left') !== 'left' || (action.count ?? 1) !== 1) return refuse()
      const exact = s => String(s ?? '').normalize('NFKC').trim().toLowerCase()
      const matches = snapshot.nodes.filter(n=>INTERACTIVE.has(n.type) && exact(n.name)===exact(action.target))
      if (matches.length !== 1) return refuse()
      const node = matches[0], scale = frame.scaleFactor || 1
      if (node.password || !SNAP_TYPES.has(node.type) || !node.enabled || !(node.w>0 && node.h>0) ||
          node.w>320*scale || node.h>100*scale) return refuse()
      return centerAction(action,node,frame,screen,'unique-label')
    }
    const fallback = via => sensitive.test(label)
      ? blocked('没有确认目标按钮，请核对控件文字或用 ask 询问。', 'SENSITIVE_UNCONFIRMED') : {action,via}
    if (!snapshot?.nodes?.length) {
      describe([])
      if (inspect) {
        const actual=await this.point(action,frame,screen).catch(()=>null)
        if (actual)report({point:summarize([actual])[0]})
        if(manual.test(actual?.name))return confirm()
        if(actual?.password || actual?.enabled===false || sensitive.test(actual?.name))
          return blocked('落点包含重要或不可用控件，请核对。','SENSITIVE_UNCONFIRMED')
      }
      return fallback(snapshot ? 'empty' : 'unavailable')
    }
    try {
      const dipPoint = {
        x: frame.bounds.x + Math.round((frame.bounds.width - 1) * action.x / 1000),
        y: frame.bounds.y + Math.round((frame.bounds.height - 1) * action.y / 1000),
      }
      const physical = screen.dipToScreenPoint(dipPoint)
      const scale = frame.scaleFactor || 1
      const near = snapshot.nodes.filter(n => INTERACTIVE.has(n.type) && n.w > 0 && n.h > 0 && gap(n,physical) <= 32*scale)
      const inside = near.filter(n => gap(n,physical) === 0)
      describe(near.sort((a,b)=>gap(a,physical)-gap(b,physical)))
      if(inside.some(n=>manual.test(n.name)))return confirm()
      if(inside.some(n=>n.password || n.enabled===false))
        return blocked('落点位于密码或不可用控件。','SENSITIVE_UNCONFIRMED')
      const ordinary=(action.button??'left')==='left' && (action.count??1)===1
      // A single explicit step can disambiguate an unlabeled near miss.
      // Never infer an action from a plan or partial speech alone.
      if (!label && ordinary && step && !snapshot.truncated && !sensitive.test(step) && !inside.some(n=>sensitive.test(n.name))) {
        const text=normalizeControlLabel(step)
        const matches=snapshot.nodes.filter(n=>SNAP_TYPES.has(n.type) && n.enabled &&
          normalizeControlLabel(n.name).length>=2 && text.includes(normalizeControlLabel(n.name)))
        const n=matches[0]
        if (matches.length===1 && !n.password && !sensitive.test(n.name) && n.w>0 && n.h>0 &&
            n.w<=320*scale && n.h<=100*scale && gap(n,physical)<=220*scale) {
          if(inside.length && !inside.includes(n))
            return blocked('落点与当前步骤明确提及的控件不一致，请核对控件原文。','LABEL_CONFLICT')
          if(!inside.length && gap(n,physical)<=128*scale)
            return centerAction({...action,target:n.name},n,frame,screen,'plan-label')
        }
      }
      let control
      if (label) {
        const candidates = snapshot.nodes.filter(n => INTERACTIVE.has(n.type) && gap(n,physical) <= 96*scale &&
          (normalizeControlLabel(n.name) === label || (!sensitive.test(n.name) && !sensitive.test(label))))
        control = pickControl(candidates, label, physical)
        if (!control && near.some(n => n.name && (gap(n,physical) === 0 || SNAP_TYPES.has(n.type)))) {
          if (sensitive.test(label) || inside.some(n=>sensitive.test(n.name)))
            return blocked('落点或目标涉及重要控件，请核对。','SENSITIVE_UNCONFIRMED')
          const hit=inspect ? await this.point(action,frame,screen).catch(()=>null) : null
          if(hit)report({point:summarize([hit])[0]})
          if(hit?.password || sensitive.test(hit?.name) || hit?.enabled===false)
            return blocked('落点是重要或不可用控件，请核对。','SENSITIVE_UNCONFIRMED')
          const same=hit && normalizeControlLabel(hit.name)===label
          const canvas=hit && ['Pane','Custom','Image','Document','Group'].includes(hit.type)
          if(ordinary && (same || (retry && canvas && !inside.some(n=>n.enabled===false))))
            return {action,via:same?'point-label':'visual-recheck'}
          return blocked('附近控件与目标文字不符。请核对目标和坐标，不要省略标签强行重试。', 'LABEL_CONFLICT')
        }
        if (!control && ordinary && !sensitive.test(label) && !snapshot.truncated && !inside.length) {
          const exact=snapshot.nodes.filter(n=>INTERACTIVE.has(n.type) && normalizeControlLabel(n.name)===label)
          const n=exact[0]
          if(exact.length===1 && n.enabled && !n.password && SNAP_TYPES.has(n.type) &&
              n.w>0 && n.h>0 && n.w<=320*scale && n.h<=100*scale)
            return centerAction(action,n,frame,screen,'unique-label')
        }
        if (control && inside.some(n => n !== control && sensitive.test(n.name) && gap(control,physical) > 0))
          return blocked('落点与其他重要按钮重叠，请重新定位。', 'SENSITIVE_OVERLAP')
        if (control && ['Edit','ComboBox'].includes(control.type) && gap(control,physical) === 0)
          return {action,via:'inside-editor'}
      } else {
        // Never move a caret, guess between neighbours or redirect a right-click.
        if (inside.some(n => sensitive.test(n.name)))
          return blocked('该按钮需要明确目标文字，请先核对标签。', 'SENSITIVE_TARGET_REQUIRED')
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
      }
      if (!control && inspect && !inside.length) {
        const hit=await this.point(action,frame,screen).catch(()=>null)
        if(hit)report({point:summarize([hit])[0]})
        if(manual.test(hit?.name))return confirm()
        if(hit?.password || hit?.enabled===false || sensitive.test(hit?.name))
          return blocked('该落点需要再次核对。','SENSITIVE_UNCONFIRMED')
      }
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
