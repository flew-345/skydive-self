// One request in flight. No encoded frames, filenames or network access here.
import { parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'

const koffi = createRequire(import.meta.url)('koffi')
const user = koffi.load('user32.dll')
const gdi = koffi.load('gdi32.dll')
const get = user.func('uintptr_t GetDC(uintptr_t)')
const release = user.func('int ReleaseDC(uintptr_t, uintptr_t)')
const create = gdi.func('uintptr_t CreateCompatibleDC(uintptr_t)')
const destroy = gdi.func('int DeleteDC(uintptr_t)')
const bitmap = gdi.func('uintptr_t CreateCompatibleBitmap(uintptr_t, int, int)')
const select = gdi.func('uintptr_t SelectObject(uintptr_t, uintptr_t)')
const drop = gdi.func('int DeleteObject(uintptr_t)')
const blit = gdi.func('int BitBlt(uintptr_t, int, int, int, int, uintptr_t, int, int, uint32_t)')
const read = gdi.func('int GetDIBits(uintptr_t, uintptr_t, uint32_t, uint32_t, void *, void *, uint32_t)')

function capture(w,h) {
  if (!(w>0 && h>0 && w*h<=34000000)) throw Error()
  const dc = get(0)
  if (!dc) throw Error()
  let dst, bmp, old
  try {
    dst = create(dc)
    bmp = bitmap(dc,w,h)
    if (!dst || !bmp) throw Error()
    old = select(dst,bmp)
    // Primary display has physical origin (0,0). Include layered windows.
    if (!old || !blit(dst,0,0,w,h,dc,0,0,0x40cc0020)) throw Error()
    select(dst,old)
    old = null
    const info = Buffer.alloc(40)
    info.writeUInt32LE(40)
    info.writeInt32LE(w,4)
    info.writeInt32LE(-h,8)
    info.writeUInt16LE(1,12)
    info.writeUInt16LE(32,14)
    const pixels = new Uint32Array(w*h)
    if (read(dc,bmp,0,h,pixels,info,0)!==h) throw Error()
    for (let i=0;i<pixels.length;i++) pixels[i] |= 0xff000000
    return pixels.buffer
  } finally {
    if (old) select(dst,old)
    if (bmp) drop(bmp)
    if (dst) destroy(dst)
    release(0,dc)
  }
}
parentPort.on('message', ({width,height}) => {
  try {
    const data = capture(width,height)
    parentPort.postMessage(data,[data])
  } catch { parentPort.postMessage(null) }
})
