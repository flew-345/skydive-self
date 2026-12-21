import { spawn } from 'node:child_process'

const INTERACTIVE = new Set([
  'Button', 'Hyperlink', 'MenuItem', 'TabItem', 'ListItem', 'TreeItem', 'DataItem',
  'CheckBox', 'RadioButton', 'Edit', 'ComboBox', 'SplitButton', 'Slider', 'Spinner',
])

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

// Pick a unique, high-confidence accessible control near the model's point.
// This only ever *corrects* a click when the model included a target label;
// otherwise the caller keeps the original normalized coordinates.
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
    this.child.on('error', () => this.reset())
    this.child.on('exit', () => this.reset())
    this.child.stdin.on('error', () => this.reset())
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

  async snapshot(hwnd, { budgetMs = 220, timeoutMs = this.timeoutMs, fresh = false } = {}) {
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

  async groundClick(action, frame, screen) {
    if (!action || action.name !== 'click' || typeof action.target !== 'string' || !action.target.trim()) return action
    if (!frame?.bounds || !screen) return action
    const snapshot = await this.snapshot(frame.foreground)
    if (!snapshot?.nodes?.length) return action
    try {
      const dipPoint = {
        x: frame.bounds.x + Math.round((frame.bounds.width - 1) * action.x / 1000),
        y: frame.bounds.y + Math.round((frame.bounds.height - 1) * action.y / 1000),
      }
      const physical = screen.dipToScreenPoint(dipPoint)
      const control = pickControl(snapshot.nodes, action.target, physical)
      if (!control) return action
      const centerDip = screen.screenToDipPoint({
        x: Math.round(control.x + control.w / 2),
        y: Math.round(control.y + control.h / 2),
      })
      const x = Math.round((centerDip.x - frame.bounds.x) * 1000 / (frame.bounds.width - 1))
      const y = Math.round((centerDip.y - frame.bounds.y) * 1000 / (frame.bounds.height - 1))
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 1000) return action
      return { ...action, x, y }
    } catch {
      return action
    }
  }

  close() {
    this.closed = true
    this.reset()
  }
}
