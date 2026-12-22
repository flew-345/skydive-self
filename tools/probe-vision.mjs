// Local timing probe. Only aggregate counts, sizes and timing leave memory.
import { app, screen, nativeImage } from 'electron'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'sky-vision-')))
async function probe(){
  await app.whenReady()
  const load=file=>import(pathToFileURL(path.resolve(process.argv[2]??'.','src',file)).href)
  const {FrameSource}=await load('native/frame-source.mjs')
  const {makeFrame,VisualObserver,encodeObservation,rates}=await load('main/vision.mjs')
  const source=new FrameSource(nativeImage,()=>{throw Error('Native worker unavailable')})
  const {id,bounds,scaleFactor}=screen.getPrimaryDisplay()
  const size={width:Math.round(bounds.width*scaleFactor),height:Math.round(bounds.height*scaleFactor)}
  const observer=new VisualObserver({read:async()=>{
    const result=await source.read(size)
    return makeFrame(result.raw,{id,bounds,scaleFactor,backend:result.backend})
  }})
  try{
    const first=await observer.take()
    assert.equal(first.backend,'gdi')
    assert.equal(first.sample.length,160*90*4)
    assert.ok(new Set(first.sample).size>4,'Unexpected flat capture')
    const sent=encodeObservation(first,{x:500,y:500})
    assert.ok(sent.bytes && sent.zoom.bytes && sent.bytes<=190*1024)
    console.log(JSON.stringify({size,backend:first.backend,jpeg:sent.bytes,crop:sent.zoom.rect}))
    observer.start()
    for(const stage of Object.keys(rates)){
      observer.set(stage)
      await delay(450)
      const start=performance.now(), n=observer.counts[stage]??0
      await delay(2000)
      console.log(stage,((observer.counts[stage]-n)*1000/(performance.now()-start)).toFixed(1),'fps')
    }
  }finally{observer.stop();source.close()}
}
probe().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
