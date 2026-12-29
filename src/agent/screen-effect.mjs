import {strokeSamples} from './stroke.mjs'
// Compare small BGRA thumbnails locally. Thumbnails stay in the bounded local frame buffer.
export function visualSample(image) {
  return image.resize?.({width:160,height:90,quality:'good'}).toBitmap()
}

export function screenEffect(before, after, action) {
  if(action?.name==='draw_path' && before.foreground!==after.foreground)return 'unknown'
  if (before.foreground && after.foreground && before.foreground !== after.foreground) return 'changed'
  if (!before.sample || !after.sample) {
    if (before.image && before.image === after.image) return 'unchanged'
    return 'unknown'
  }
  const a = before.sample, b = after.sample
  if (!a || !b || a.length !== b.length) return 'unknown'
  if(action?.name==='draw_path' && action.points){
    const path=strokeSamples(action.points.map(([x,y])=>({x:x*.159,y:y*.089})),action.smooth,1)
    const touched=new Set()
    for(const p of path)for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
      const x=p.x+dx,y=p.y+dy
      if(x<0||y<0||x>=160||y>=90)continue
      const i=(y*160+x)*4
      if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>=12)touched.add(i)
    }
    return touched.size>=2?'changed':'unchanged'
  }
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
