// Compare small BGRA thumbnails locally. Never send the thumbnails or retain a frame history.
export function visualSample(image) {
  return image.resize?.({width:160,height:90,quality:'good'}).toBitmap()
}

const ownLayers=new Set(['cursor','subtitle','checklist','panel'])
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n))

// Exclude the assistant's own overlay from effect evidence. The virtual cursor
// can move or fade after a click even when the underlying application did not
// react; subtitle/checklist animations must not turn a missed click into a
// reported success. Both snapshots are masked to the after-frame's pixels so
// only differences outside every known overlay remain.
export function ignoreOwnOverlays(before,after) {
  if(!before?.sample || !after?.sample || before.sample.length!==after.sample.length) return null
  const a=Buffer.from(before.sample), b=Buffer.from(after.sample), w=160, h=90
  for(const frame of [before,after]) {
    for(const layer of frame.layers??[]) {
      if(!ownLayers.has(layer?.kind))continue
      const bounds=frame.bounds
      if(!bounds || !(bounds.width>1) || !(bounds.height>1) ||
          !['x','y','width','height'].every(k=>Number.isFinite(layer[k])))continue
      const left=(layer.x-bounds.x)*1000/(bounds.width-1), top=(layer.y-bounds.y)*1000/(bounds.height-1)
      const right=(layer.x+layer.width-bounds.x)*1000/(bounds.width-1)
      const bottom=(layer.y+layer.height-bounds.y)*1000/(bounds.height-1)
      if(right<=0 || bottom<=0 || left>=1000 || top>=1000)continue
      const x0=clamp(Math.floor(left*(w-1)/1000),0,w-1)
      const x1=clamp(Math.floor(right*(w-1)/1000)+1,x0+1,w)
      const y0=clamp(Math.floor(top*(h-1)/1000),0,h-1)
      const y1=clamp(Math.floor(bottom*(h-1)/1000)+1,y0+1,h)
      for(let y=y0;y<y1;y++) {
        const start=(y*w+x0)*4, end=(y*w+x1)*4
        b.copy(a,start,start,end)
      }
    }
  }
  return [a,b]
}

export function screenEffect(before, after, action) {
  if (before.foreground && after.foreground && before.foreground !== after.foreground) return 'changed'
  if (before.image === after.image) return 'unchanged'
  const masked=ignoreOwnOverlays(before,after)
  if (!masked) return 'unknown'
  const [a,b]=masked
  let count = 0, near = 0
  const x = action?.x * 159 / 1000, y = action?.y * 89 / 1000
  for (let i=0; i<a.length; i+=4) {
    const delta = Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2])
    if (delta < 30) continue
    count++
    if (Math.abs((i/4)%160-x) < 12 && Math.abs(Math.floor(i/640)-y) < 9) near++
  }
  // Text and caret edits can affect very few pixels. Ignore isolated remote animation on clicks.
  if (action?.name === 'click') return count >= 50 || near >= 2 ? 'changed' : 'unchanged'
  return count >= 2 ? 'changed' : 'unchanged'
}
