import { Worker } from 'node:worker_threads'

// A failed native read falls back to Electron, never to a cached screen.
export class FrameSource {
  constructor(nativeImage, fallback) {
    this.nativeImage = nativeImage
    this.fallback = fallback
    this.disabled = process.platform !== 'win32' || process.env.SKYDIVE_CAPTURE === 'electron'
  }
  async read(size) {
    if (this.closed) throw Error('Capture stopped')
    if (!this.disabled) {
      try {
        if (!this.worker) {
          this.worker = new Worker(new URL('./frame-worker.mjs',import.meta.url.replace('/app.asar/','/app.asar.unpacked/')))
          this.worker.on('error',()=>this.pending?.(null))
          this.worker.on('exit',()=>this.pending?.(null))
          this.worker.on('message',data=>this.pending?.(data))
        }
        const data = await new Promise(resolve=>{
          const timer = setTimeout(()=>this.pending?.(null),1500)
          this.pending = value=>{ clearTimeout(timer); this.pending=null; resolve(value) }
          this.worker.postMessage(size)
        })
        if (data?.byteLength === size.width*size.height*4) {
          const raw = this.nativeImage.createFromBitmap(Buffer.from(data),size)
          if (!raw.isEmpty()) return {raw,backend:'gdi'}
        }
      } catch {}
      this.disabled = true
      this.worker?.terminate()
    }
    if (this.closed) throw Error('Capture stopped')
    return {raw:await this.fallback(size),backend:'electron'}
  }
  close() {
    this.closed=true
    this.pending?.(null)
    this.worker?.terminate()
  }
}
