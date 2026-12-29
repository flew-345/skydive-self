import {Worker} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
import {capturePrimary,desktopFrame} from '../vision/frame.mjs'

// A single pull at a time. Closing the owning conversation invalidates even
// a pending fallback. Never map a late result onto a new window or utterance.
function newWorker(){
  const file=fileURLToPath(new URL('../native/capture-worker.cjs',import.meta.url))
  return new Worker(file.replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2'))
}
function session(open,timeoutMs,waitMs){
  const worker=open()
  let pending,closed=false,warm=false
  function settle(err,data){
    const cb=pending
    if(!cb)return
    pending=null
    clearTimeout(cb.timer)
    clearTimeout(cb.soft)
    if(!err)warm=true
    if(err)cb.reject(err)
    else cb.resolve(data)
  }
  function stop(){
    if(closed)return
    closed=true
    settle(Error('closed'))
    try{worker.postMessage({stop:true})}catch{}
    worker.unref?.()
  }
  worker.on('error',()=>{settle(Error('worker'));stop()})
  worker.on('exit',()=>{closed=true;settle(Error('worker'))})
  worker.on('message',r=>settle(null,r))
  return {
    read(params){
      if(closed)return Promise.reject(Error('worker'))
      // Keep a slow read in flight, but never queue more work behind it.
      // Its only remaining purpose is to release the driver and the buffer.
      if(pending)return Promise.resolve({late:true})
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{settle(Error('deadline'));stop()},timeoutMs)
        const wait=warm?waitMs:Math.max(350,waitMs)
        const soft=wait<timeoutMs?setTimeout(()=>resolve({late:true}),wait):undefined
        pending={resolve,reject,timer,soft}
        try{worker.postMessage(params)}catch{settle(Error('worker'))}
      })
    },stop
  }
}
function shape({id,bounds:b,scaleFactor:d,rotation=0}){
  return [id,b.x,b.y,b.width,b.height,d,rotation].join('/')
}
function compatible(s,d,width,height){
  return s.getAllDisplays().length===1&&d.bounds.x===0&&d.bounds.y===0&&
    !(d.rotation??0)&&width>0&&height>0&&width<=3840&&height<=2160
}
function sameWindow(s,driver,sig,foreground){
  return driver.foreground()===foreground&&shape(s.getPrimaryDisplay())===sig
}
function nativeFrame(result,size,screenInfo,foreground,nativeImage,start){
  const {buffer,small,previewWidth:width,previewHeight:height,presented,captured}=result
  if(!(buffer instanceof ArrayBuffer)||buffer.byteLength!==size.width*size.height*4||
     !(small instanceof ArrayBuffer)||small.byteLength!==width*height*4||
     !Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>720||height>480||
     !Number.isFinite(presented)||!Number.isFinite(captured)||presented<=0||presented>captured+5)throw Error('bad_frame')
  const preview=nativeImage.createFromBitmap(Buffer.from(small),{width,height})
  if(preview.isEmpty())throw Error('bad_frame')
  const {id,bounds,scaleFactor}=screenInfo
  const frame=desktopFrame({id,bounds,scaleFactor,foreground,visualTime:captured,
    sourceMs:Math.round(performance.now()-start)},size,preview,lazyBitmap(nativeImage,buffer,size),true)
  // presented describes the last desktop change, not when the screen was
  // observed. A still desktop can legitimately have an older present time.
  frame.presentLagMs=Math.max(0,captured-presented)
  frame.scaleWorkerMs=Math.round(result.downsampleMs)
  frame.nativeCapture=true
  Object.defineProperty(frame,'preview',{value:preview,configurable:true})
  return frame
}
function lazyBitmap(nativeImage,buffer,size){
  let raw
  return ()=>{
    if(!raw){
      const img=nativeImage.createFromBitmap(Buffer.from(buffer),size)
      if(img.isEmpty())throw Error('No frame')
      raw=img
      buffer=null
    }
    return raw
  }
}
export function desktopCapture({screen,capturer,driver,nativeImage,
  enabled=process.platform==='win32'&&process.arch==='x64',
  open=newWorker,timeoutMs=1600,waitMs=100}){
  let generation=0,channel,sig,disabled=false,last,notBefore=0
  function retire(){
    channel?.stop()
    channel=null
    last=null
  }
  function close(){
    generation++
    retire()
    disabled=false
    sig=undefined
    notBefore=0
  }
  async function capture({background=false,since=0}={}){
    const epoch=generation,display=screen.getPrimaryDisplay(),shapeId=shape(display)
    const width=Math.round(display.bounds.width*display.scaleFactor)
    const height=Math.round(display.bounds.height*display.scaleFactor)
    const foreground=driver.foreground()
    function valid(){
      if(epoch!==generation)throw Error('No frame')
      if(!sameWindow(screen,driver,shapeId,foreground)){
        last=null
        notBefore=Date.now()
        throw Error('Focus changed')
      }
    }
    async function fallback(reason){
      valid()
      const image=await capturePrimary(screen,capturer,driver,true)
      valid()
      image.nativeCapture=false
      image.captureRoute=reason
      last={foreground,at:image.time}
      return image
    }
    if(!enabled)return fallback('electron')
    if(sig!==shapeId){retire();sig=shapeId;disabled=false}
    if(!compatible(screen,display,width,height)){retire();return fallback('display')}
    if(disabled)return fallback('fallback')
    // A queued pre-action present must not reappear on a later background
    // poll, even if the first post-action read used the other provider.
    if(last&&last.foreground!==foreground)notBefore=Date.now()
    notBefore=Math.max(since,notBefore)
    const start=performance.now()
    let result
    try{
      channel??=session(open,timeoutMs,waitMs)
      result=await channel.read({width,height,since:notBefore,urgent:!!since})
    }catch{
      valid()
      retire();disabled=true
      return fallback('worker')
    }
    valid()
    if(result?.late)return fallback('driver_wait')
    if(result?.unchanged){
      // Keep an actual observation close to voice onset. Never invent a new
      // frame or use an old screen for a tool follow-up.
      if(background&&last?.foreground===foreground&&Date.now()-last.at<350)return null
      return fallback('idle')
    }
    if(result?.error){
      retire()
      // Access lost after an output transition is recoverable. Start fresh
      // on the next pull. Other faults stay on Electron for this conversation.
      disabled=result.hr!==0x887a0026
      const frame=await fallback(disabled?'native_error':'access_lost')
      if(Number.isInteger(result.hr))frame.captureHr=result.hr
      return frame
    }
    if(notBefore&&result?.presented<notBefore)return fallback('pre_input')
    try{
      const frame=nativeFrame(result,{width,height},display,foreground,nativeImage,start)
      last={foreground,at:frame.time}
      return frame
    }catch{
      retire();disabled=true
      return fallback('invalid')
    }
  }
  return Object.assign(capture,{close})
}
