// Ephemeral, task-owned. Coordinates sent to the model always use 0..1000.
// Only the last few native contact records are kept, never a screenshot,
// window title, URL, UI label or object identity. No input callbacks.
const lifetime=20000
const finite=Number.isFinite
function scope(f,revision){
  const b=f?.bounds
  if(!f?.foreground||f.id==null||!(b?.width>1&&b.height>1))return
  return [revision,f.id,f.foreground,f.visualGeneration,b.x,b.y,b.width,b.height,f.scaleFactor]
}
const matches=(a,b)=>!!a&&!!b&&a.every((n,i)=>n===b[i])
const neighbours=(items,point,b)=>items.filter(i=>Math.hypot((point[0]-i.point[0])*(b.width-1)/1000,
  (point[1]-i.point[1])*(b.height-1)/1000)<=14).map(i=>i.id)
function normalize(b,p){
  if(!finite(p?.x)||!finite(p?.y)||!finite(b.x)||!finite(b.y))return
  const x=(p.x-b.x)/(b.width-1),y=(p.y-b.y)/(b.height-1)
  if(x>=0&&x<=1&&y>=0&&y<=1)return [Math.round(1000*x),Math.round(1000*y)]
}
export class ClickMemory {
  #scope
  #items=[]
  clear(){this.#items=[];this.#scope=undefined}
  record({requestId,issuedAt,before,contact},action,after,revision,result,local){
    const s=scope(before,revision)
    if(!matches(this.#scope,s))this.clear()
    if(!matches(s,scope(after,revision))||action.name!=='click'){this.clear();return}
    if(!finite(issuedAt)||!finite(action.x)||!finite(action.y))return
    this.#scope=s
    const aim=contact?.aim
    const dispatched=normalize(before.bounds,contact?.sentPoint)??[Math.round(action.x),Math.round(action.y)]
    const cursor=normalize(before.bounds,contact?.cursor)
    const point=cursor??dispatched
    this.#items=this.#items.filter(i=>issuedAt>=i.at&&issuedAt-i.at<=lifetime).slice(-5)
    const nearby=neighbours(this.#items,point,before.bounds)
    this.#items.push({id:requestId,at:issuedAt,point,
      aim:finite(aim?.x)&&finite(aim?.y)?[Math.round(aim.x),Math.round(aim.y)]:undefined,
      dispatched,cursor,local,screen:result,status:after.feedbackWindow?.status})
    return nearby.length
  }
  view(frame,revision,now=Date.now()){
    if(!matches(this.#scope,scope(frame,revision))){this.clear();return}
    this.#items=this.#items.filter(i=>now>=i.at&&now-i.at<=lifetime)
    if(!this.#items.length)return
    const b=frame.bounds
    return this.#items.map(({point,at,...row},index)=>{
      const nearby=neighbours(this.#items.slice(0,index),point,b)
      return {...row,ageMs:now-at,...(nearby.length?{nearby}:{})}
    })
  }
}

// Summarize measurements only. Repeated coordinates do not identify an object.
export function contactObservation(rows){
  const last=rows?.at(-1)
  if(!last)return
  const related=rows.filter(r=>r===last||last.nearby?.includes(r.id))
  const facts=[]
  if(related.length>1)facts.push('近期记录中有 '+related.length+' 次点击在最近落点附近。')
  let steady=0
  for(let i=related.length-1;i>=0;i--){
    const row=related[i]
    if(row.screen!=='unchanged'||row.local!=='unchanged')break
    steady++
  }
  if(steady>1)facts.push('其中最近 '+steady+' 次全屏和局部采样均未测到明显变化。')
  if(last.screen==='changed'&&last.local==='unchanged')
    facts.push('最近一次点击前后，全屏有变化，落点附近未测到明显变化。')
  return facts.join('')||undefined
}
