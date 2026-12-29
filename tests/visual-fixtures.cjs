// Procedural controls and scrollable lists, no desktop data or provider.
const {W,H,N,Sequence}=require('../src/native/temporal.cjs')
function rng(seed){return ()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)}
function box(a,x,y,w,h,v){
  for(let j=Math.max(0,y);j<Math.min(H,y+h);j++)
    a.fill(v,j*W+Math.max(0,x),j*W+Math.min(W,x+w))
}
function list(seed,offset=0,periodic=false){
  const a=new Uint8Array(N).fill(239)
  box(a,0,0,W,19,53)
  for(let i=0;i<8;i++)box(a,14+i*27,7,16,5,169)
  for(let y=19;y<151;y++){
    const row=y-19+offset+4096,k=Math.floor(row/16),f=row%16
    const rand=rng(seed+(periodic?0:k*21783))
    for(let x=0;x<W;x++){
      const v=(periodic?0:k%2)*6
      a[y*W+x]=f===15?184:238-v
    }
    if(f>=2&&f<=12){
      for(let x=7;x<20;x++)a[y*W+x]=55+rand()%104
      for(let x=27;x<210;x+=5){
        const w=1+rand()%4
        if((f>=4&&f<=6||f>=9&&f<=10)&&rand()%4)
          for(let t=x;t<x+w;t++)a[y*W+t]=70+rand()%71
      }
      for(let x=218;x<229;x++)a[y*W+x]=f<=3||f>=11||x<=219||x>=227?76:229
    }
  }
  return a
}
function texture(a,seed,x0,y0,w,h){
  const r=rng(seed)
  for(let y=y0;y<y0+h;y++)for(let x=x0;x<x0+w;x++)a[y*W+x]=r()
}
function overlay(seed,mode,t){
  const a=list(seed)
  if(['video','mix','noise'].includes(mode))texture(a,51+t*491+seed,10,25,91,83)
  if(mode==='noise')texture(a,300+t*781+seed,118,31,102,80)
  if(mode==='switch'&&t>=2)return list(seed+8913)
  if(mode==='blink'&&t%2===0)box(a,84,8,2,9,234)
  if(mode==='repeat'&&t%2===1)box(a,130,55,69,44,71)
  if(mode==='move')box(a,105+8*t,60,52,35,72)
  const on=t>=2&&t<(mode==='flash'?3:mode==='persist'?10:5)
  if(mode==='global'&&on)a.fill(14)
  if(['plain','mix','flash','persist','mini'].includes(mode)&&on){
    const w=mode==='mini'?26:58,h=mode==='mini'?11:42
    box(a,117+seed%22,40+seed%42,w,h,44)
    box(a,121+seed%22,44+seed%42,w-8,3,215)
  }
  return a
}
function temporal(seed,mode){
  const seq=new Sequence(),events=[]
  for(let i=0;i<8;i++){
    const r=seq.append({id:i+1,at:i*180,gray:overlay(seed,mode,i)})
    if(r.event)events.push(r.event)
  }
  return events
}
function spatial(seed,mode,n){
  const frames=[]
  let offset=0,other=0
  for(let i=0;i<=n;i++){
    const step=i?5+((seed+i*17)%16):0
    offset+=i>n/2&&mode==='reverse'?-step:step;other-=step
    const a=list(seed+(mode==='reset'&&i>=3?4539:0),offset,mode==='periodic')
    if(mode==='video')texture(a,i*24231+seed,5,30,60,100)
    if(mode==='two'||mode==='half'){
      const b=list(seed+53,mode==='two'?other:0)
      for(let y=0;y<H;y++)a.set(b.subarray(y*W,y*W+120),y*W)
    }
    if(mode==='gap'&&i===3)texture(a,seed+1,0,0,W,H)
    frames.push({gray:a,offset})
  }
  return frames
}
module.exports={list,box,overlay,temporal,spatial}
