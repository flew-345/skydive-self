import {changedFraction} from '../agent/work-state.mjs'
import {lookbackMs} from '../agent/history-window.mjs'
export const transitionFraction=.025
// All note text is produced from numeric observations. No window titles, OCR,
// goal guesses or executable input. Only retained frames may be re-indexed.
export function eventKey(value){
  return typeof value==='string' && /^event(?:[1-9]\d{0,14})?$/.test(value)
}
function part(e){
  return ['左上','上部','右上','左侧','中央','右侧','左下','下部','右下'][
    Math.floor(e.y*3/160)*3+Math.floor(e.x/80)]
}
function valid(e,t){
  return (e?.stable||e?.single)&&Number.isFinite(t)&&Number.isFinite(e.at)&&
    e.x>=0&&e.x<240&&e.y>=0&&e.y<160&&t>e.at&&t-e.at<=lookbackMs&&t>=e.until
}
export function observation(event,frameTime){
  if(!event?.stable||!valid(event,frameTime))return
  const age=(frameTime-event.at)/1000
  return '本地画面记录（仅供参考）：约'+age.toFixed(2)+'秒前，屏幕'+part(event)+'一小片区域曾变化，随后外观接近原样。原因和内容未知。若与用户要求有关，look 的 lookback="event" 可回看当时全屏。位置和操作以最新全屏为准。'
}

// Keep just metadata while waiting for the normal tool response. An index
// cannot pin pixels. The archive remains solely responsible for retention.
export function references(events,samples,reference,current,{weak=false,limit=3}={}){
  const at=current.visualTime??current.time
  const seen=new Map()
  for(const e of events){
    if(!valid(e,at)||(!weak&&!e.stable)||e.start<reference.frameId||e.end>current.frameId||
       !Number.isSafeInteger(e.peak)||e.peak<1||e.start>=e.peak||e.peak>=e.end||
       !samples.some(s=>s.frameId===e.peak&&s.at===e.at))continue
    // A solitary observation is weak. Repeated on/off animation at the same
    // spot is not a new hint for each transition. Keep the samples locally.
    if(!e.stable&&events.some(o=>o!==e&&o.start>=reference.frameId&&o.end<=current.frameId&&
      Math.abs(o.x-e.x)<=12&&Math.abs(o.y-e.y)<=10&&Math.abs(o.at-e.at)<1000))continue
    let entry=seen.get(e.peak)
    if(!entry)seen.set(e.peak,entry={id:e.peak,at:e.at,regions:new Set(),stable:false,first:e})
    entry.regions.add(part(e))
    if(e.stable)entry.stable=true
  }
  // Prefer supported observations. A flicker must not evict a stable one.
  const ranked=[...seen.values()].sort((a,b)=>Number(b.stable)-Number(a.stable)||b.at-a.at)
  const items=[]
  // Give distinct regions a chance before more repeats from the same one.
  const used=new Set()
  for(const stable of [true,false])for(const unique of [true,false]){
    for(const item of ranked){
      if(items.length>=limit||item.stable!==stable||items.includes(item))continue
      if(unique&&[...item.regions].every(v=>used.has(v)))continue
      for(const region of item.regions)used.add(region)
      items.push(item)
    }
  }
  if(!items.length)return
  items.sort((a,b)=>a.at-b.at)
  const ids=items.map(i=>i.id)
  const entries=items.map(i=>({id:i.id,at:i.at,end:i.first.end,regions:[...i.regions],
    kind:i.stable?'transient':'single'}))
  if(items.length===1&&items[0].regions.size===1&&items[0].first.stable)
    return {ids,events:entries,text:observation(items[0].first,at)}
  const lines=items.map((e,i)=>'第'+(i+1)+'条 event'+e.id+'（约'+((at-e.at)/1000).toFixed(2)+'秒前，'+
    [...e.regions].join('、')+(e.stable?'':'，仅一帧，未确认')+'）')
  return {ids,events:entries,text:'过去的局部变化（从早到晚，内容未知）。'+lines.join('，')+
    '。看现在无需回看。若要辨认已消失的内容，用 look 回看对应全屏，lookback 照抄完整编号。操作看最新全屏。'}
}

// Locate the clearest break inside a decision interval, before the normal
// feedback capture. Never infer that the user wanted a particular object.
// Require another observation after the break, so a lone post-action change
// or constant animation doesn't add a reminder to every response.
export function transition(samples,reference,current,exclude=[]){
  const now=current.visualTime??current.time
  if(!Number.isFinite(now)||changedFraction(reference,current)<.008)return
  let best
  for(let i=samples.length-2;i>0;i--){
    const a=samples[i-1],b=samples[i],c=samples[i+1]
    if(a.frameId<reference.frameId)break
    if(c.frameId>current.frameId||c.at>now||a.at>=b.at||b.at>=c.at||
       c.previousId!==b.frameId||b.previousId!==a.frameId||
       b.at-a.at>600||c.at-b.at>600||now-a.at>lookbackMs||exclude.includes(a.frameId))continue
    if(!(b.change>transitionFraction && c.change<b.change*.45))continue
    const strength=b.change-c.change
    if(!best||strength>best.strength)best={id:a.frameId,age:now-a.at,strength,change:b.change}
  }
  if(!best)return
  best.text='画面中途有较大变化。约'+(best.age/1000).toFixed(2)+
    '秒前、变化前的全屏可用 look 的 lookback="event'+best.id+'" 回看。仅在需要辨认先前对象时使用。'
  return best
}
