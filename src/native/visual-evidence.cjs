// Read-only worker. Adapted from labs 19, 22 and 23. No global history,
// model connection, input interface, action or acknowledgement mechanism.
const {parentPort,isMainThread}=require('node:worker_threads')
// Query a replayed pair after the target is known. Use the existing preview
// archives. No label, page structure or known motion is passed in.
function field(g,prev,w,h){
 const points=[],r=6,span=6,margin=span+r
 // Full 13x13-patch residuals, accumulated on textured centres.
 // Infer motion independently across a grid. Interpolate around each minimum.
 for(let y=margin;y<h-margin;y+=7)for(let x=margin;x<w-margin;x+=7){
   const i=x+w*y
   let contrast=0
   for(let v=-5;v<=5;v+=2)for(let u=-5;u<=5;u+=2){
     const j=i+v*w+u
     contrast+=Math.abs(g[j-1]-g[j+1])+Math.abs(g[j-w]-g[j+w])
   }
   if(contrast<470)continue
   function loss(dx,dy,cap=1e10){
     let s=0
     const d=dy*w+dx
     for(let v=-span;v<=span;v++){
        for(let j=i+v*w-span,end=j+2*span;j<=end;j++)s+=Math.abs(g[j]-prev[j+d])
        if(s>=cap)break
     }
     return s
   }
   const init=loss(0,0)
   if(init<800)continue
   let best=init,dx=0,dy=0
   for(let a=-r;a<=r;a++)for(let b=-r;b<=r;b++){
      const s=loss(a,b,best)
      if(s<best){best=s;dx=a;dy=b}
   }
   if(best>init*.7||best>4000)continue
   function adjust(left,right){
     const t=left+right-2*best
     return t>0?Math.max(-.5,Math.min(.5,(left-right)*.5/t)):0
   }
   const fx=dx+(Math.abs(dx)===r?0:adjust(loss(dx-1,dy),loss(dx+1,dy)))
   const fy=dy+(Math.abs(dy)===r?0:adjust(loss(dx,dy-1),loss(dx,dy+1)))
   points.push({x,y,fx,fy})
 }
 return points
}
function infer(points,p,scale){
 const [x,y]=p.map(v=>v/scale)
 const near=points.filter(t=>(t.x-x)**2+(t.y-y)**2<=18**2)
 if(near.length<2)return
 const q=(arr,f)=>arr.sort((a,b)=>a-b)[Math.floor(f*(arr.length-1))]
 const dx=q(near.map(t=>t.fx),.5),dy=q(near.map(t=>t.fy),.5)
 const compatible=t=>(dx-t.fx)**2+(dy-t.fy)**2<.85**2
 const accepted=points.filter(compatible)
 const n=accepted.length,share=n/points.length
 if(n<4)return
 const xx=accepted.map(t=>t.x),yy=accepted.map(t=>t.y)
 const gap=6
 const bounds=[x-q(xx,.025),q(xx,.975)-x,y-q(yy,.025),q(yy,.975)-y].map(v=>Math.max(0,Math.round((v+gap)*scale)))
 return {share,n,bounds}
}

// Relative contrast keys from the round 19 matcher. Scores are meaningful
// only within a comparison. Compression changes their distributions.
function index(gray,w,h){
 const key=new Uint16Array(w*h),next=new Int32Array(w*h)
 const heads=new Int32Array(65536),count=new Uint32Array(65536)
 for(let y=5;y<h-5;y++)for(let i=y*w+5,end=i+w-10;i<end;i++){
   const dx=gray[i-1]-gray[i+1],dy=gray[i-w]-gray[i+w]
   if(Math.abs(dx)+Math.abs(dy)<62)continue
   const m=gray[i]
   // Two concentric eight-point binary rings around the local mean.
   // This ignores changes to absolute luminance in a neighbourhood.
   const t=(gray[i-2]+gray[i+2]+gray[i-w*2]+gray[i+w*2]+m*2)/6
   const u=2*w,v=4*w
   const k=(Number(gray[i-2]>t)<<15)|(Number(gray[i+2]>t)<<14)|(Number(gray[i-u]>t)<<13)|(Number(gray[i+u]>t)<<12)|
       (Number(gray[i-w-1]>t)<<11)|(Number(gray[i-w+1]>t)<<10)|(Number(gray[i+w-1]>t)<<9)|(Number(gray[i+w+1]>t)<<8)|
       (Number(gray[i-4]>t)<<7)|(Number(gray[i+4]>t)<<6)|(Number(gray[i-v]>t)<<5)|(Number(gray[i+v]>t)<<4)|
       (Number(gray[i-3*w-3]>t)<<3)|(Number(gray[i-3*w+3]>t)<<2)|(Number(gray[i+3*w-3]>t)<<1)|Number(gray[i+3*w+3]>t)
   if(!k)continue
   key[i]=k;count[k]++;next[i]=heads[k];heads[k]=i
 }
 return {w,h,gray,next,heads,key,count}
}

// Estimate motion outside the part we are about to search for.
// Do not let identical copies of the icon vote on container identity.
function outer(a,b,p,bounds,group=false,radius=98){
 const [x,y]=p,[l,r,u,d]=bounds,{w,h}=a,stride=2*w+1
 const votes=new Map()
 let total=0
 for(let v=Math.max(-u,-y);v<=Math.min(d,h-y-1);v++){
   const span=Math.abs(v)<=(group?68:16)?w:16
   for(let k=Math.max(-l,-span,-x);k<=Math.min(r,span,w-x-1);k++){
     if(Math.max(Math.abs(k),Math.abs(v))<=radius)continue
     const i=(y+v)*w+x+k,key=a.key[i]
     if(!key||a.count[key]>88)continue
     const weight=1/Math.sqrt(a.count[key])
     total+=weight
     if(b.count[key]>96)continue
     for(let j=b.heads[key];j;j=b.next[j]){
        const dx=j%w-x-k,dy=Math.floor(j/w)-y-v
        if(x+dx<0||x+dx>=w||y+dy<0||y+dy>=h)continue
        const n=dy*stride+dx
        votes.set(n,(votes.get(n)||0)+weight)
     }
   }
 }
 let win=0,first=0,second=0,runner=0
 for(const [id,s] of votes){
   if(s>first){runner=win;second=first;win=id;first=s}
   else if(s>second){second=s;runner=id}
 }
 const dy=Math.round(win/stride),dx=win-dy*stride
 const sy=Math.round(runner/stride),sx=runner-sy*stride
 const other=second>0&&Math.hypot(sx-dx,sy-dy)>12?[x+sx,y+sy]:null
 return {p:[x+dx,y+dy],other,support:total?first/total:0,gap:total?(first-second)/total:0}
}

// Patch-only second pass around a proposed location. Radius depends on the
// sampled feature size, not button names, count or expected displacements.
function fine(a,b,start,center,vertical=false){
 const {w,h}=a,g=a.gray,t=b.gray
 const [x,y]=start,[cx,cy]=center
 const r=14,indices=[],weights=[]
 for(let v=-r;v<=r;v++)for(let u=-r;u<=r;u++){
   if(x+u<1||x+u>=w-1||y+v<1||y+v>=h-1)continue
   const j=x+u+(y+v)*w,ax=g[j+1]-g[j-1],ay=g[j+w]-g[j-w],m=Math.abs(ax)+Math.abs(ay)
   if(m<72)continue
   indices.push(v*w+u)
   weights.push(ax,ay,1/(m+10))
 }
 if(indices.length<8)return {p:center,similarity:null}
 let best=-1,dist=1e9,p=center
 const sx=vertical?r:r*7,sy=vertical?r*7:r
 for(let v=Math.max(cy-sy,r+1);v<=Math.min(cy+sy,h-r-2);v++){
   for(let u=Math.max(cx-sx,r+1);u<=Math.min(cx+sx,w-r-2);u++){
     let total=0
     for(let j=0,k=0;j<indices.length;j++,k+=3){
        const i=u+v*w+indices[j],bx=t[i+1]-t[i-1],by=t[i+w]-t[i-w]
        const ax=weights[k],ay=weights[k+1]
        const e=Math.min(Math.abs(ax-bx)+Math.abs(ay-by),Math.abs(ax+bx)+Math.abs(ay+by))
        total+=Math.max(0,1-e*weights[k+2])
        if(total+indices.length-j-1<best)break
     }
     if(total<best)continue
     const d=(cx-u)**2+(cy-v)**2
     if(total>best||d<dist){best=total;dist=d;p=[u,v]}
   }
 }
 return {p,similarity:best/indices.length}
}

function boundary(a,x,y,sx,sy){
 const {w,h,gray:g}=a
 const step=sx+sy*w,cross=sy+sx*w
 const last=sx?(sx<0?x:w-1-x):(sy<0?y:h-1-y)
 const lim=Math.min(27,sx?Math.min(y,h-1-y):Math.min(x,w-1-x))
 for(let k=18;k<=last;k++){
  let up=0,down=0
  const at=x+y*w+k*step
  for(let j=-lim;j<=lim;j++){
   const i=at+j*cross,c=g[i]-g[i-step]
   if(c>=6)up++
   if(c<=-6)down++
  }
  if(Math.max(up,down)>.67*(lim*2+1))return k-1
 }
 return last
}

// All positions below are private image coordinates. Only cropped views and
// a coarse description of their relationship are exposed to the model.
function compare({previous,history,current,archive,w,h,pw,ph,x,y}){
 if(![w,h,pw,ph].every(v=>Number.isInteger(v)&&v>=32)||
    w*h>1008*672||pw*ph>720*480||![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1000)||
    current.length!==w*h||history.length!==w*h||archive.length!==pw*ph||
    (previous&&previous.length!==pw*ph))throw Error('invalid visual comparison')
 const p=[Math.round(x*(w-1)/1000),Math.round(y*(h-1)/1000)]
 const a=index(history,w,h),b=index(current,w,h)
 const motion=previous?infer(field(archive,previous,pw,ph),p,w/pw):undefined
 // Global motion alone does not distinguish a particular group.
 const distinct=motion&&motion.share<.65
 const bounds=distinct?motion.bounds:[[-1,0],[1,0],[0,-1],[0,1]].map(([u,v])=>boundary(a,...p,u,v))
 // A dispersed motion group can span unrelated rows. Expand support
 // across both axes only when the inferred footprint stays localized.
 const compact=distinct&&(bounds[0]+bounds[1])*(bounds[2]+bounds[3])<w*h*.18
 const region=outer(a,b,p,bounds,compact)
 const local=fine(a,b,p,p)
 const options=[]
 const far=(q,t)=>Math.max(Math.abs(q[0]-t[0]),Math.abs(q[1]-t[1]))>10
 function include(hit,source){
   if(hit.similarity==null||hit.similarity<.36||!far(hit.p,p)||options.some(o=>!far(o.p,hit.p)))return
   options.push({p:hit.p,source,detail:hit.similarity})
 }
 function within(q,base){
   const dx=q[0]-base[0],dy=q[1]-base[1]
   return dx>=-bounds[0]&&dx<=bounds[1]&&dy>=-bounds[2]&&dy<=bounds[3]
 }
 function nearby(base){
   const pair=[fine(a,b,p,base),fine(a,b,p,base,true)].sort((s,t)=>(t.similarity??0)-(s.similarity??0))
   return pair.find(r=>within(r.p,base))??pair[0]
 }
 const linked=nearby(region.p)
 // These tests only choose optional extra crops. The unmodified old and
 // current screens and the old-location crop always remain available.
 const supported=region.support>=.12
 const rival=supported&&region.other&&region.gap<region.support*.32
 if(supported&&within(linked.p,region.p))include(linked,'region')
 if(rival)include(nearby(region.other),'alternate')
 if(supported&&!far(region.p,p)&&within(local.p,p))include(local,'detail')
 return {p,bounds,options:options.slice(0,2),support:region.support,margin:region.gap,
   detail:linked.similarity,share:motion?.share,motion:!!distinct,context:region.p,
   different:far(region.p,linked.p),ambiguous:!!rival||options.length>1}
}
if(!isMainThread&&parentPort){
 parentPort.on('message',data=>{
   try{parentPort.postMessage(compare(data))}
   catch{parentPort.postMessage(null)}
 })
}
module.exports={compare}
