// The lane sees luma and numeric frame IDs only. No action, window handle,
// text, microphone, model or OS capabilities. All distances below are in
// preview pixels; values never become operating system coordinates.
const W=240,H=160,N=W*H
const cols=20,rows=16,tw=W/cols,th=H/rows
function luma({data,width,height}){
  if(!(data instanceof Uint8Array)||width*height*4!==data.length||
    width<=0||height<=0||width>480||height>320)throw Error('preview')
  const a=new Uint8Array(N)
  for(let y=0,k=0;y<H;y++){
    const line=Math.floor((y+.5)*height/H)*width
    for(let x=0;x<W;x++){
      const i=(line+Math.floor((x+.5)*width/W))*4
      a[k++]=(data[i]*29+data[i+1]*150+data[i+2]*77)>>8
    }
  }
  return a
}
function changes(a,b){
  const counts=new Uint8Array(cols*rows)
  let changed=0
  for(let y=0,i=0;y<H;y++){
    const line=Math.floor(y/th)*cols
    for(let x=0;x<W;x++,i++)if(Math.abs(a[i]-b[i])>24){
      counts[line+Math.floor(x/tw)]++;changed++
    }
  }
  return {changed:changed/N,counts}
}
// A compact cluster changed and returned. Surrounding animation does not
// establish what the cluster meant. Require a stable middle observation.
function transient(a,b,c,spots){
  const mask=new Uint8Array(cols*rows)
  for(let i=0;i<mask.length;i++)
    if(b.enter[i]>=22&&c.enter[i]>=22)mask[i]=1
  if(!mask.includes(1))return
  let best
  for(let i=0;i<mask.length;i++){
    if(!mask[i])continue
    let x0=cols,y0=rows,x1=0,y1=0,visible=0,restored=0
    const q=[i]
    mask[i]=0
    for(let j=0;j<q.length;j++){
      const k=q[j],x=k%cols,y=Math.floor(k/cols)
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y)
      for(let v=y*th;v<(y+1)*th;v++)for(let u=x*tw;u<(x+1)*tw;u++){
        const p=v*W+u
        if(Math.abs(a.gray[p]-b.gray[p])<=24)continue
        visible++
        if(Math.abs(a.gray[p]-c.gray[p])<=14)restored++
      }
      for(const t of [x>0?k-1:-1,x<cols-1?k+1:-1,k-cols,k+cols])if(mask[t]){mask[t]=0;q.push(t)}
    }
    const area=(x1-x0+1)*(y1-y0+1)
    if(q.length<3||area>cols*rows*.36||restored<visible*.88||visible<200||visible<area*tw*th*.31)continue
    const spot={x:(x0+x1+1)*tw/2,y:(y0+y1+1)*th/2,pixels:restored}
    spots?.push(spot)
    if(!best||best.pixels<restored)best=spot
  }
  return best
}
// Separate vertical displacements by column. Seek a distinct, low-error
// match within overlapping pixels. Periodic lists often have several.
function bands(a,b){
  const lanes=[]
  for(let x=0;x<W;x+=40){
    let best=Infinity,dy=0,runner=Infinity,contrast=0,same=0
    for(let y=20;y<140;y+=3)for(let u=x+2;u<x+40;u+=5){
      const k=y*W+u
      contrast+=Math.abs(a[k]-a[k+W])
      same+=Math.abs(a[k]-b[k])
    }
    if(contrast<800||same<900){lanes.push(null);continue}
    const cost=[]
    for(let j=-64;j<=64;j++){
      let error=0,count=0
      const lo=Math.max(20,20-j),hi=Math.min(140,140-j)
      for(let y=lo;y<hi;y+=3)for(let u=x+2;u<x+40;u+=5){
        const k=y*W+u
        error+=Math.min(60,Math.abs(a[k]-b[k+j*W]));count++
      }
      const value=error/count
      cost.push(value)
      if(value<best){best=value;dy=j}
    }
    for(let i=0;i<cost.length;i++)if(Math.abs(i-64-dy)>2)runner=Math.min(runner,cost[i])
    lanes.push(dy&&best<9&&runner>best*1.4+2.5?dy:null)
  }
  return lanes
}
function shift(lanes){
  let best=0,votes=0
  for(const v of lanes)if(v){
    const count=lanes.filter(n=>n&&Math.abs(n-v)<=1).length
    if(count>votes){votes=count;best=v}
  }
  return votes>=4?best:null
}
// Use high-contrast pixels from the centre and its surroundings. Reject
// near ties at different locations: many controls have identical glyphs.
function match(a,b,x,y,r=38,guess=0,sx=0){
  if(x<4||y<4||x>=W-4||y>=H-4)return
  const origin=y*W+x, offsets=[]
  let mean=0,min=255,max=0
  for(let j=-4;j<=4;j++)for(let i=-4;i<=4;i++){
    const value=a[origin+j*W+i]
    mean+=value;min=Math.min(min,value);max=Math.max(max,value)
  }
  if(max-min<18)return
  mean/=81
  const mx=Math.min(20,x,W-1-x),my=Math.min(7,y,H-1-y)
  for(let j=-my;j<=my;j++)for(let i=-mx;i<=mx;i++){
    const k=origin+j*W+i
    const delta=Math.abs(a[k]-mean)
    const close=Math.max(Math.abs(i),Math.abs(j))<=4
    if(delta>12||close&&i%2===0&&j%2===0)offsets.push({o:k-origin,score:delta*(close?1.5:1)})
  }
  offsets.sort((u,v)=>v.score-u.score)
  const samples=offsets.slice(0,60).map(c=>c.o)
  if(samples.length<4)return
  const candidates=[]
  const lowY=Math.max(my,y+guess-r),highY=Math.min(H-1-my,y+guess+r)
  const lowX=Math.max(mx,x+sx-r),highX=Math.min(W-1-mx,x+sx+r)
  let limit=42
  for(let v=lowY;v<=highY;v++)for(let u=lowX;u<=highX;u++){
    const pos=v*W+u
    let sum=0
    // Early rejection is only a search optimization.
    const cap=samples.length*limit
    for(let k=0;k<samples.length&&sum<cap;k++){
      const o=samples[k]
      sum+=Math.min(85,Math.abs(a[origin+o]-b[pos+o]))
    }
    if(sum>=cap)continue
    // Include negative space around strokes, not just foreground matches.
    for(let j=-4;j<=4;j+=2)for(let i=-4;i<=4;i+=2){
      const d=j*W+i
      sum+=Math.min(85,Math.abs(a[origin+d]-b[pos+d]))
    }
    const d=sum/(samples.length+25)
    candidates.push({x:u,y:v,d})
    limit=Math.min(limit,(d*1.2+4)*(samples.length+25)/samples.length)
  }
  candidates.sort((u,v)=>u.d-v.d)
  const p=candidates[0]
  if(!p||p.d>29)return
  const runner=candidates.find(q=>Math.abs(q.x-p.x)>3||Math.abs(q.y-p.y)>3)
  if(runner&&runner.d<p.d*1.13+1.2)return
  return p
}
function link(a,b,x,y,r=38,guess=0,sx=0){
  const m=match(a,b,x,y,r,guess,sx)
  if(!m)return
  const reverse=match(b,a,m.x,m.y,r,-guess,-sx)
  if(reverse&&Math.hypot(reverse.x-x,reverse.y-y)<=2)return m
}
function trace(path,x,y,mode='adaptive'){
  let count=0
  if(path.length<2)return
  const first=path[0].gray,last=path.at(-1).gray
  if(!Number.isInteger(x)||!Number.isInteger(y))return
  if(mode!=='chain'){
    const m=link(first,last,x,y)
    if(m)return {...m,method:'ends',steps:1}
    if(mode==='ends')return
  }
  let px=x,py=y
  for(let i=1;i<path.length;i++){
    const a=path[i-1].gray,b=path[i].gray
    const lane=path[i].lanes?.[Math.floor(px/40)]??0
    const m=link(a,b,px,py,16,lane)
    if(!m)return
    px=m.x;py=m.y;count++
  }
  // Never turn a trajectory alone into a correspondence.
  const final=link(first,last,x,y,10,py-y,px-x)
  if(final&&Math.hypot(final.x-px,final.y-py)<=3)return {...final,steps:count,method:'history'}
}
module.exports={W,H,N,luma,changes,transient,bands,shift,trace,link}

// A rolling window of read-only working images. Sampling may skip work
// without dropping any picture from VisualMemory's independent archive.
class Sequence{
  frames=[]
  append({id,at,gray},structure=true){
    const frames=this.frames,last=frames.at(-1)
    if(!(gray instanceof Uint8Array)||gray.length!==N||!Number.isFinite(at)||!Number.isInteger(id))throw Error('format')
    if(last&&(id<=last.id||at<last.at))throw Error('order')
    const change=last?changes(last.gray,gray):null
    const frame={id,at,gray,enter:change?.counts,delta:change?.changed}
    if(structure&&change?.changed>.035)frame.lanes=bands(last.gray,gray)
    let event
    const events=[]
    // Compare both boundaries, including middle frames which have different
    // background animation elsewhere. One-frame flashes remain diagnostic.
    if(change?.changed>.005){
      for(let j=frames.length-1;j>0;j--){
        const mid=frames[j],prev=frames[j-1]
        if(at-mid.at>3000||at-last.at>600||mid.at-prev.at>600)break
        const spots=[]
        if(!transient(prev,mid,frame,spots))continue
        const peak=frames[Math.floor((j+frames.length-1)/2)]
        for(const spot of spots){
          const stable=last!==mid&&last.at-mid.at>=45&&frames.slice(j+1).every((f,i)=>
            f.at-frames[j+i].at<=600&&f.enter[Math.floor(spot.y/th)*cols+Math.floor(spot.x/tw)]<12)
          const entry={...spot,start:prev.id,peak:peak.id,end:id,at:peak.at,until:at,stable,single:last===mid}
          if(!event||(!event.stable&&stable)||(event.stable===stable&&spot.pixels>event.pixels))event=entry
          if((stable||entry.single)&&!events.some(e=>Math.abs(e.x-spot.x)<tw&&Math.abs(e.y-spot.y)<th))events.push(entry)
        }
        if(event?.stable)break
      }
    }
    frames.push(frame)
    while(frames.length>144||at-frames[0].at>12000)frames.shift()
    return {id,event,events,delta:change?.changed??0,dy:shift(frame.lanes??[]),retained:frames.length}
  }
  query({from,to,x,y}){
    const lo=this.frames.findIndex(f=>f.id===from),hi=this.frames.findIndex(f=>f.id===to)
    if(lo<0||hi<=lo)return {method:'gap'}
    const all=this.frames.slice(lo,hi+1)
    const path=all.filter((f,i)=>!i||i===all.length-1||i%Math.ceil((all.length-1)/16)===0)
    const u=Math.round(x*(W-1)/1000),v=Math.round(y*(H-1)/1000)
    // Keep appearance and regional motion independent. A neighbour supports
    // vertical displacement of the region, never the identity of a control.
    const hit=trace(path.map(f=>({gray:f.gray})),u,v)
    const col=Math.floor(u/40)
    let motionY=0,observed=0,complete=true
    for(let i=1;i<all.length;i++){
      const next=all[i],lanes=next.lanes
      if(next.at-all[i-1].at>600){complete=false;continue}
      if(next.delta===0)continue
      const dy=lanes?.[col]
      if(dy==null||![lanes[col-1],lanes[col+1]].some(k=>k!=null&&Math.abs(k-dy)<=1)){
        complete=false
        continue
      }
      observed++
      motionY+=dy
    }
    const evidence={spanMs:all.at(-1).at-all[0].at,motionSteps:observed,
      motionY:complete&&observed?motionY:undefined}
    if(!hit)return {method:'unknown',...evidence}
    return {method:hit.method,steps:hit.steps,dx:hit.x-u,dy:hit.y-v,...evidence,
      disagreement:evidence.motionY!=null?Math.abs(hit.y-v-motionY):undefined}
  }
}
module.exports.Sequence=Sequence
