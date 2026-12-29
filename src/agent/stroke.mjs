export function validStroke(points) {
  if(!Array.isArray(points) || points.length<2 || points.length>48)return false
  let distance=0
  for(let i=0;i<points.length;i++){
    const p=points[i]
    if(!Array.isArray(p)||p.length!==2||!p.every(n=>Number.isFinite(n)&&n>=0&&n<=1000))return false
    if(i)distance+=Math.hypot(p[0]-points[i-1][0],p[1]-points[i-1][1])
  }
  return distance>=1 && distance<=3500
}

// Corner cutting keeps samples inside the convex hull of the proposed points.
// Explicitly closed curves wrap at the seam. Polylines preserve every vertex.
export function strokeSamples(points,smooth=false,spacing=3) {
  let nodes=points
  const closed=nodes.length>3 && nodes[0].x===nodes.at(-1).x && nodes[0].y===nodes.at(-1).y
  const mix=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t})
  for(let round=0;smooth && nodes.length>=3 && round<2;round++){
    const out=closed?[]:[nodes[0]]
    for(let i=1;i<nodes.length;i++){
      out.push(mix(nodes[i-1],nodes[i],.25),mix(nodes[i-1],nodes[i],.75))
    }
    out.push(closed?out[0]:nodes.at(-1))
    nodes=out
  }
  const length=nodes.slice(1).reduce((n,p,i)=>n+Math.hypot(p.x-nodes[i].x,p.y-nodes[i].y),0)
  const step=Math.max(spacing,length/360)
  const samples=[]
  for(let i=1;i<nodes.length;i++){
    const a=nodes[i-1],b=nodes[i]
    const steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/step))
    for(let j=i===1?0:1;j<=steps;j++){
      const p=mix(a,b,j/steps)
      const x=Math.round(p.x),y=Math.round(p.y)
      if(samples.at(-1)?.x!==x || samples.at(-1)?.y!==y) samples.push({x,y})
    }
  }
  return samples
}

export function checkStroke(samples,bounds,panel){
  if(samples.length<2)throw Error('Empty stroke')
  for(let i=0;i<samples.length;i++){
    const p=samples[i],a=samples[i-1]??p
    if(!Number.isFinite(p.x+p.y)||p.x<bounds.x||p.y<bounds.y||p.x>=bounds.x+bounds.width||p.y>=bounds.y+bounds.height)
      throw Error('Outside screen')
    if(Math.max(p.x,a.x)>=panel.x && Math.min(p.x,a.x)<panel.x+panel.width &&
       Math.max(p.y,a.y)>=panel.y && Math.min(p.y,a.y)<panel.y+panel.height)throw Error('Control panel')
  }
}
