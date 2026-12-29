import { createRequire } from 'node:module'

const INPUT_SIZE = 40
const KEY_UP = 2
const UNICODE = 4
const LEFT_DOWN = 0x0002
const LEFT_UP = 0x0004
const RIGHT_DOWN = 0x0008
const RIGHT_UP = 0x0010
const WHEEL = 0x0800
const HWHEEL = 0x1000
const vk = Object.freeze({ WIN: 0x5b, CTRL: 0x11, SHIFT: 0x10, ALT: 0x12, ENTER: 0x0d, ESC: 0x1b, TAB: 0x09, SPACE: 0x20, BACKSPACE: 0x08, DELETE: 0x2e, UP: 0x26, DOWN: 0x28, LEFT: 0x25, RIGHT: 0x27, HOME: 0x24, END: 0x23, PAGEUP: 0x21, PAGEDOWN: 0x22 })

export function keyboardPacket(code, flags = 0, scan = 0) {
  const packet = Buffer.alloc(INPUT_SIZE)
  packet.writeUInt32LE(1, 0)
  packet.writeUInt16LE(code, 8)
  packet.writeUInt16LE(scan, 10)
  packet.writeUInt32LE(flags, 12)
  return packet
}

export function mousePacket(flags, delta = 0) {
  const packet = Buffer.alloc(INPUT_SIZE)
  packet.writeInt32LE(delta, 16)
  packet.writeUInt32LE(flags, 20)
  return packet
}

export function createInputDriver(api, targetWindow, toScreenPoint = (point) => point, info) {
  if (!targetWindow) throw Error('没有可操作的前台窗口')
  const ensureTarget = () => {
    if (BigInt(api.foreground()) !== BigInt(targetWindow)) throw Error('前台窗口已切换，操作已停止')
  }
  const send = (packets) => {
    ensureTarget()
    const result = api.send(packets.length, Buffer.concat(packets), INPUT_SIZE)
    if(info){
      info.packetsRequested=(info.packetsRequested??0)+packets.length
      info.packetsSent=(info.packetsSent??0)+result
      if(result!==packets.length)info.delivery=info.packetsSent?'partial':'not_sent'
    }
    if (result !== packets.length) throw Error('Windows 未接受输入，动作已取消')
  }
  const move = (point) => {
    ensureTarget()
    const physical = toScreenPoint(point)
    if (!api.move(Math.round(physical.x), Math.round(physical.y))) throw Error('Windows 未接受鼠标移动')
  }
  return Object.freeze({
    move,
    click(button = 'left', count = 1) {
      ensureTarget()
      const down = button === 'right' ? RIGHT_DOWN : LEFT_DOWN
      const up = button === 'right' ? RIGHT_UP : LEFT_UP
      for (let i = 0; i < count; i++) send([mousePacket(down), mousePacket(up)])
    },
    holdLeft() {
      send([mousePacket(LEFT_DOWN)])
      let held = true
      // Mouse-up must also run if focus moves or the conversation is cancelled.
      const release = () => {
        if (!held) return
        held = false
        if (api.send(1, mousePacket(LEFT_UP), INPUT_SIZE) !== 1) throw Error('鼠标松开失败')
      }
      return release
    },
    scroll(dx, dy) {
      ensureTarget()
      const packets = []
      if (dy) packets.push(mousePacket(WHEEL, -Math.sign(dy) * 120 * Math.max(1, Math.round(Math.abs(dy) / 600))))
      if (dx) packets.push(mousePacket(HWHEEL, Math.sign(dx) * 120 * Math.max(1, Math.round(Math.abs(dx) / 600))))
      if (packets.length) send(packets)
    },
    key(chord) {
      const parts = String(chord).toUpperCase().split('+')
      if(parts.includes('ESC'))throw Error('Reserved shortcut')
      const codes = parts.map((part) => vk[part] ?? (/^[A-Z0-9]$/.test(part) ? part.charCodeAt(0) : 0))
      if (!codes.length || codes.some((code) => !code)) throw Error('不支持这个按键组合')
      send([...codes.map((code) => keyboardPacket(code)), ...[...codes].reverse().map((code) => keyboardPacket(code, KEY_UP))])
    },
    type(text, signal, assertTarget = ensureTarget) {
      const units = String(text)
      for (let offset = 0; offset < units.length; offset += 10) {
        signal?.throwIfAborted?.()
        assertTarget()
        const packets = []
        for (let i = offset; i < Math.min(offset + 10, units.length); i++) {
          const code = units.charCodeAt(i)
          packets.push(keyboardPacket(0, UNICODE, code), keyboardPacket(0, UNICODE | KEY_UP, code))
        }
        if (packets.length) send(packets)
      }
    },
  })
}

export function createWindowsInputDriver(screen) {
  if (process.platform !== 'win32') throw Error('Win32 input is available on Windows only')
  const koffi = createRequire(import.meta.url)('koffi')
  const user32 = koffi.load('user32.dll')
  // Win64 passes the two 32-bit coordinates of POINT in a single register.
  const atPoint=user32.func('uintptr_t WindowFromPoint(uint64_t)')
  const ancestor=user32.func('uintptr_t GetAncestor(uintptr_t, uint32_t)')
  const monitorForWindow = user32.func('uintptr_t MonitorFromWindow(uintptr_t, uint32_t)')
  // Read the previous top-level handle only after feedback shows a switch.
  // Do not infer termination from focus loss, minimization or hiding.
  const exists=user32.func('int IsWindow(uintptr_t)')
  const visible=user32.func('int IsWindowVisible(uintptr_t)')
  const minimized=user32.func('int IsIconic(uintptr_t)')
  const api = {
    foreground: user32.func('uintptr_t GetForegroundWindow()'),
    move: user32.func('int SetCursorPos(int32_t, int32_t)'),
    send: user32.func('uint32_t SendInput(uint32_t, const void *, int)'),
  }
  return {
    foreground: api.foreground,
    windowState(handle){
      if(!handle)return 'unknown'
      if(!exists(handle))return 'gone'
      const status=minimized(handle)?'minimized':visible(handle)?'present':'hidden'
      return exists(handle)?status:'gone'
    },
    cursor:()=>screen.getCursorScreenPoint(),
    contains(handle,point) {
      const {x,y}=screen.dipToScreenPoint(point)
      const packed=(BigInt(y>>>0)<<32n)|BigInt(x>>>0)
      const hit=atPoint(packed)
      return !!hit && BigInt(ancestor(hit,2))===BigInt(handle)
    },
    sameMonitor: (a, b) => monitorForWindow(a, 0) === monitorForWindow(b, 0),
    forWindow: (handle,info) => createInputDriver(api, handle, (point) => screen.dipToScreenPoint(point),info),
  }
}
