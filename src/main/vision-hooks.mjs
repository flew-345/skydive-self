import {locateText} from '../native/text-location.mjs'
import {compareOnset} from './appearance.mjs'
import {visualContext,alignVisual} from './visual-context.mjs'
import { localEffect } from '../native/control-vision.mjs'
import {prepareClick} from './prepare-click.mjs'
import {pointOnDisplay} from '../vision/frame.mjs'

// These hooks may observe, measure or propose a location. They have no
// handle to the input driver. Ownership must be read when a hook runs.
export function visionHooks({owner, feed, timeline, nativeImage, grounder, screen, autoContext}, trace) {
  const vision=trace.event
  return {
    editFrame:marker=>owner()===feed.owner && marker?.generation===feed.memory.generation?
      feed.memory.editAt(marker.at):undefined,
    recall:(request,reference,current)=>feed.recall(owner(),request,reference,current),
    refreshReferences:(reference,current)=>{
      const active=owner()
      if(!active||feed.owner!==active||current.visualGeneration!==feed.memory.generation||
        reference.visualGeneration!==current.visualGeneration||reference.foreground!==current.foreground||
        reference.id!==current.id)return
      if(feed.lastRead?.on===reference.frameId&&feed.lastRead.revision===active.task.work.revision)
        feed.lastRead.on=current.frameId
      feed.timeline?.advanceLook(feed.memory,reference,current)
    },
    advanceLook:(reference,current)=>{
      const active=owner()
      if(!active||feed.owner!==active)return
      feed.timeline?.advanceLook(feed.memory,reference,current)
    },
    visualEvents:timeline?.notify?(frame,revision)=>{
      const active=owner()
      if(active&&active===feed.owner&&feed.record)
        return timeline.available(feed.memory,frame,revision)
    }:undefined,
    compareHistory:feed.evidence?(past,current,point)=>feed.compareHistory(owner(),past,current,point):undefined,
    compareOnset:(image,frame)=>compareOnset(nativeImage,image,frame),
    alignVisual:(image,latest)=>alignVisual(nativeImage,image,latest),
    visualContext:feed.evidence && autoContext?
      data=>visualContext(nativeImage,feed,owner(),data):undefined,
    visualNote:timeline?.notify?(reference,current)=>{
      const active=owner()
      if(active&&active===feed.owner)return timeline.take(feed.memory,reference,current,active.task?.work.revision)
    }:undefined,
    capture: async (before,action,budget)=>{
      if(owner()!==feed.owner)throw Error('No frame')
      return before ? feed.feedback(before,action,budget) : feed.read()
    },
    locateText:async(...args)=>{
      const start=performance.now()
      try{return await locateText(...args,vision)}
      catch{vision('vision_error',{reason:'ocr'});return null}
      finally{vision('ocr_time',{ms:Math.round(performance.now()-start)})}
    },
    localEffect:async(...args)=>{
      const start=performance.now()
      try{return await localEffect(...args,vision)}
      finally{vision('cv_local_time',{ms:Math.round(performance.now()-start)})}
    },
    ground: async (action, frame, retry=false) => {
      const clickId=trace.begin()
      const {x,y,width,height}=frame.bounds
      const source=pointOnDisplay(frame.bounds,action.x,action.y)
      vision('vision_start',{frameId:frame.frameId,visualAgeMs:Date.now()-frame.visualTime,
        modelX:action.x,modelY:action.y,scale:frame.scaleFactor,originX:x,originY:y,width,height,
        sourceX:Number.isFinite(action.x)?source.x:undefined,
        sourceY:Number.isFinite(action.y)?source.y:undefined})
      const latest=feed.latest
      const current=latest && latest.foreground===frame.foreground && latest.id===frame.id && latest.time>=frame.time?latest:frame
      const visualAgeMs=Date.now()-current.visualTime
      try{if(owner()===feed.owner)timeline?.compare(feed.memory,frame,current,action,clickId)}catch{}
      const picked=await prepareClick(action,current,grounder(),screen,vision,retry)
      vision('initial_result',{kind:picked.via,frameId:current.frameId,frameAge:Date.now()-current.time,
        visualAgeMs,sourceMs:current.sourceMs,intervalMs:current.intervalMs,
        pointX:picked.action?.x,pointY:picked.action?.y,
        reason:picked.ambiguous?'ambiguous':!picked.action?'unavailable':picked.action.x===action.x&&picked.action.y===action.y?'same':'adjusted'})
      trace.prepared()
      return picked
    }
  }
}
