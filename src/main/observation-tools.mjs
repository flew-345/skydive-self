import { coords, positioned, encodeObservation, covers } from './vision.mjs'
import { normalizeControlLabel } from '../native/uia.mjs'

const coord={type:'number',minimum:0,maximum:1000}
const pair={x:coord,y:coord}
const specs=[
  ['observe_screen','重新观察完整主屏。',{}],
  ['zoom_region','查看全屏指定中心附近的原始像素。宽高以全屏千分比指定。',{...pair,width:coord,height:coord},['x','y']],
  ['inspect_point','检查全屏指定点的可见控件并放大该区域。',pair,['x','y']],
  ['list_windows','列出主屏上的窗口、菜单、托盘和弹窗。',{}],
  ['inspect_window','按 list_windows 返回的序号查看可见控件布局。',{index:{type:'integer',minimum:0,maximum:79}},['index']],
  ['wait_for_change','等待全屏或指定点附近加载变化。最长五秒。',{...pair,ms:{type:'integer',minimum:100,maximum:5000}}],
]
export const observationTools=specs.map(([name,description,properties,required=[]])=>({type:'function',function:{
  name,description,parameters:{type:'object',properties,required,additionalProperties:false}
}}))
export function validObservation(name,args){
  const spec=observationTools.find(t=>t.function.name===name)?.function.parameters
  return !!spec && !!args && typeof args==='object' && !Array.isArray(args) &&
    spec.required.every(k=>Object.hasOwn(args,k)) &&
    Object.entries(args).every(([k,v])=>{
      const rule=spec.properties[k]
      return Object.hasOwn(spec.properties,k) && Number.isFinite(v) && v>=rule.minimum && v<=rule.maximum &&
        (rule.type!=='integer'||Number.isInteger(v)) && (!['width','height'].includes(k)||v>0)
    }) && (('x' in args)===('y' in args))
}

const clamp=n=>Math.max(0,Math.min(1000,Math.round(n)))
function rect(n,f,screen) {
  const a=screen.screenToDipPoint({x:n.x,y:n.y})
  const b=screen.screenToDipPoint({x:n.x+n.w,y:n.y+n.h})
  const {x,y,width,height}=f.bounds
  if(b.x<=x||b.y<=y||a.x>=x+width||a.y>=y+height)return null
  return [clamp((a.x-x)*1000/width),clamp((a.y-y)*1000/height),clamp((b.x-x)*1000/width),clamp((b.y-y)*1000/height)]
}
function describe(n,f,screen) {
  if(!n)return null
  const bounds=rect(n,f,screen)
  if(!bounds)return null
  // Do not export edit contents, document text, IDs, handles, or password labels.
  const label=!n.password && ['Button','MenuItem','TabItem','CheckBox','RadioButton','SplitButton'].includes(n.type)
    ? String(n.name||'').slice(0,48):undefined
  return {type:n.type,bounds,enabled:n.enabled,label}
}

export function observationHooks(observer,bridge,screen,trace,clearOverlay=()=>{}) {
  let surfaces=[]
  return {
    capture:async(options={})=>{
      const frame=options.after ? await observer.settle(options.after,options.action) : await observer.take(true)
      return encodeObservation(frame)
    },
    beforeAction:async(frame,action,options={})=>{
      observer.set(action.name==='drag'?'drag':action.name==='wait'?'loading':'moving')
      if(action.name!=='wait')await observer.guard(frame,action,options)
    },
    async inspect(name,args,before) {
      observer.check()
      clearOverlay()
      const waiting=name==='wait_for_change'
      const retry=name==='retry'
      const f=waiting || retry
        ? await observer.settle(before,args,{wait:waiting?(args.ms??2000):0})
        : await observer.take(true)
      const info={changed:f.observedChange}
      let point=positioned(args) ? coords(args) : null
      if (point && name==='zoom_region')point={...point,width:args.width,height:args.height}
      if(retry) {
        bridge.cache=null
        const snapshot=await bridge.snapshot(f.foreground,{fresh:true,timeoutMs:900})
        observer.check()
        info.uia={available:!!snapshot,partial:!!snapshot?.truncated}
        if (args.target) {
          const nodes=snapshot?.nodes?.filter(n=>n.enabled && normalizeControlLabel(n.name)===normalizeControlLabel(args.target))??[]
          const boxes=nodes.map(n=>rect(n,f,screen)).filter(Boolean)
          if(boxes.length){
            const left=Math.min(...boxes.map(r=>r[0])),right=Math.max(...boxes.map(r=>r[2]))
            const top=Math.min(...boxes.map(r=>r[1])),bottom=Math.max(...boxes.map(r=>r[3]))
            // Prefer the freshly queried control bounds for the retry crop.
            // A stale coordinate can point far away after the target moved;
            // the label still lets us show the model where that control is now.
            point={x:Math.round((left+right)/2),y:Math.round((top+bottom)/2),
              width:Math.max(280,right-left+60),height:Math.max(300,bottom-top+60)}
          }
        }
      }
      if (point && (name==='inspect_point'||retry)) {
        info.point=describe(await bridge.point(point,f,screen),f,screen)
        info.covered=covers(f,point)
      }
      if(name==='list_windows'||name==='inspect_window'){
        const result=await bridge.request({cmd:'surfaces'},1200)
        observer.check()
        const current=(result?.surfaces??[]).filter(n=>n.pid!==process.pid && rect(n,f,screen))
        if(name==='list_windows'){
          surfaces=current
          info.windows=current.map((n,index)=>({index,type:n.type,kind:n.className?.slice(0,40),
            title:n.title?.slice(0,60),bounds:rect(n,f,screen),foreground:String(f.foreground)===n.handle}))
          info.partial=!result || !!result.truncated
        } else {
          const old=surfaces[args.index]
          const target=old && current.find(n=>n.handle===old.handle && n.pid===old.pid)
          if(!target)info.unavailable=true
          else {
            const s=await bridge.snapshot(target.handle,{fresh:true})
            info.controls=(s?.nodes??[]).map(n=>describe(n,f,screen)).filter(Boolean).slice(0,32)
            info.partial=!s||s.truncated||s.nodes.length>32
          }
        }
      }
      observer.check()
      // UIA can take hundreds of ms. Never send the pre-query screen if it aged.
      const latest=retry || Date.now()-f.time>95 ? await observer.take(true) : f
      if(f.foreground!==latest.foreground) {
        for(const key of Object.keys(info)) delete info[key]
        info.windowChanged=true
      }
      const frame=encodeObservation(latest,waiting?null:point)
      trace({type:'observation',tool:name,frame_id:frame.frame_id,previous:before?.frame_id,
        fresh:before?.frame_id!==frame.frame_id,zoom:!!frame.zoom,refreshedUIA:retry,available:info.uia?.available})
      return {frame,info}
    },
  }
}
