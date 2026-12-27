import {routeClick} from '../native/icon-vision.mjs'
import {isTrack} from '../native/uia.mjs'
import {trackOffset} from '../native/track-vision.mjs'
import {patch} from '../native/control-vision.mjs'

async function optional(read,budget,log,source){
  let timer
  try{
    return await Promise.race([read(),new Promise(resolve=>{
      timer=setTimeout(()=>{log('vision_timeout',{kind:source,ms:budget});resolve(null)},budget)
    })])
  }catch{log('vision_error',{reason:source});return null}
  finally{clearTimeout(timer)}
}

export async function prepareClick(action,frame,grounder,screen,log=()=>{},retry=false){
  const located=Number.isFinite(action.x)&&Number.isFinite(action.y)
  const resolve=async()=>{
    const tree=await optional(()=>grounder?.snapshot(frame.foreground,{fresh:true}),located?95:600,log,'uia')
    return grounder?.resolveClick(action,frame,screen,tree,log)
  }
  let open=true
  const report=(...args)=>{if(open)log(...args)}
  const result=await optional(()=>routeClick(action,frame,resolve,report,undefined,undefined,retry),located?200:700,log,'route')
  open=false
  if(!located)return result?.via==='unique-label'?result:{via:'unavailable'}
  if(isTrack(action)&&result?.via!=='slider')return {action,via:'track-visual'}
  if(result?.action && [result.action.x,result.action.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1000))return result
  return {action,via:'model'}
}

export async function prepareRail(point,frame,read,log=()=>{}){
  const start=performance.now()
  const next=await optional(async()=>{
    const current=await read()
    if(current.id!==frame.id||current.foreground!==frame.foreground)return
    const b=frame.bounds
    const p=patch(current,{x:1000*(point.x-b.x)/(b.width-1),y:1000*(point.y-b.y)/(b.height-1)},56,32)
    if(!p)return
    const dy=await trackOffset(p.data,p.width,p.height,p.cx-p.x,p.cy-p.y,p.scale)
    if(dy!=null)return {x:point.x,y:point.y+Math.round(dy/p.scale)}
  },160,log,'rail')
  log('rail_result',{reason:next?'found':'unresolved',offset:next?next.y-point.y:undefined,ms:Math.round(performance.now()-start)})
  return next??point
}
