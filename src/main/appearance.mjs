// Advisory comparison only. No target labels, input API, task IDs or retained
// pixels. A visually identical region is not proof of object identity.
function regions({width:w,height:h,bytes}){
  if(w<32||h<32||w*h>120000||bytes?.length!==4*w*h)return []
  const edges=new Uint8Array(w*h)
  for(let y=1;y<h;y++)for(let x=1;x<w;x++){
    const i=x+y*w,p=i*4
    for(const prev of [p-4,p-4*w]){
      if(Math.abs(bytes[p]-bytes[prev])+Math.abs(bytes[p+1]-bytes[prev+1])+
         Math.abs(bytes[p+2]-bytes[prev+2])>125){edges[i]=1;break}
    }
  }
  const queue=new Int32Array(w*h),boxes=[]
  const line=(x,y,step,length)=>{
    const d=step===1?w:1
    let n=0
    for(let i=y*w+x,k=0;k<length;k++,i+=step)
      if(edges[i]||edges[i-d]||edges[i+d])n++
    return n/length
  }
  for(let i=w+1;i<edges.length;i++){
    if(edges[i]!==1)continue
    let l=w,r=0,t=h,b=0,n=1
    queue[0]=i;edges[i]=2
    for(let k=0;k<n;k++){
      const j=queue[k],x=j%w,y=Math.floor(j/w)
      l=Math.min(x,l);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y)
      for(let v=Math.max(1,y-1);v<=Math.min(h-1,y+1);v++)
        for(let u=Math.max(1,x-1);u<=Math.min(w-1,x+1);u++){
          const q=v*w+u
          if(edges[q]===1){queue[n++]=q;edges[q]=2}
        }
    }
    const width=r-l,height=b-t,area=width*height
    if(width<24||height<20||area<w*h*.022||area>w*h*.65||r>=w-1||b>=h-1)continue
    if(Math.min(line(l,t,1,width),line(l,b,1,width),line(l,t,w,height),line(r,t,w,height))<.76)continue
    boxes.push({l,r,t,b,width,height,area,x:(l+r)/2,y:(t+b)/2})
    if(boxes.length>32)return []
  }
  const views=[]
  for(const box of boxes.sort((a,b)=>b.area-a.area)){
    const {x,y,width,height,l,t}=box
    if(views.some(a=>Math.abs(a.x-x)<a.width*.1&&Math.abs(a.y-y)<a.height*.1))continue
    const p=new Uint8Array(24*16*3)
    const sums=[0,0,0]
    let sq=0,k=0
    for(let row=0;row<16;row++)for(let col=0;col<24;col++){
      const i=Math.round(l+width*(.1+.8*(col+.5)/24)),j=Math.round(t+height*(.1+.8*(row+.5)/16))
      const offset=(j*w+i)*4
      for(let channel=0;channel<3;channel++){
        const value=bytes[offset+channel]
        p[k++]=value;sums[channel]+=value;sq+=value*value
      }
    }
    const variance=sq/k-sums.reduce((n,total)=>n+3*(total/k)**2,0)
    if(variance>400)views.push({...box,p})
    if(views.length>12)return []
  }
  return views
}
function distance(a,b){
  let sum=0
  for(let i=0;i<a.p.length;i++)sum+=Math.abs(a.p[i]-b.p[i])
  return sum/a.p.length
}
export function compareRegions(from,to){
  const old=regions(from),current=regions(to)
  if(!old.length||!current.length)return {status:'missing'}
  const pairs=[]
  for(const a of old)for(const b of current){
    if(Math.abs(Math.log((a.width/a.height)/(b.width/b.height)))>.18)continue
    pairs.push({a,b,error:distance(a,b)})
  }
  pairs.sort((a,b)=>a.error-b.error)
  const best=pairs[0]
  if(!best||best.error>9)return {status:'weak'}
  const {a,b}=best
  // Do not identify either of two copies. Avoid an unrelated static decoration.
  if(pairs.some(p=>p!==best&&p.error<best.error+9))return {status:'ambiguous'}
  if(Math.abs(a.x/from.width-b.x/to.width)<.05&&Math.abs(a.y/from.height-b.y/to.height)<.05&&
    Math.abs(Math.log((a.width/from.width)/(b.width/to.width)))<.12)return {status:'static'}
  const rect=(v,img)=>[v.l/img.width,v.t/img.height,v.r/img.width,v.b/img.height].map(n=>Math.round(n*1000))
  return {status:'similar',from:rect(a,from),to:rect(b,to)}
}
export function compareOnset(native,encoded,current){
  const sample=img=>{
    const d=img.getSize(),scale=Math.min(1,400/d.width,280/d.height)
    const width=Math.round(d.width*scale),height=Math.round(d.height*scale)
    const bytes=img.resize({width,height,quality:'good'}).toBitmap()
    return {width,height,bytes}
  }
  return compareRegions(sample(native.createFromBuffer(Buffer.from(encoded,'base64'))),sample(current.raw))
}
