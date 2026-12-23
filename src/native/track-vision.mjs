import {createRequire} from 'node:module'
import weights from './track-weights.mjs'
let runtime
export function getCV() {
  return runtime ??= Promise.resolve(createRequire(import.meta.url)('@techstark/opencv-js'))
}

// Score an uncompressed 96 x 25 strip around the proposed seek point.
export async function trackOffset(bitmap, width, height, cx, cy, scale=1) {
  const cv=await getCV()
  const src=cv.matFromArray(height,width,cv.CV_8UC4,bitmap)
  const gray=new cv.Mat()
  try {
    cv.cvtColor(src,gray,cv.COLOR_BGRA2GRAY)
    const pixels=gray.data
    const hits=[]
    const margin=Math.round(12*scale)
    if(cx<Math.ceil(48*scale) || cx+Math.ceil(48*scale)>=width) return null
    for(let y=Math.max(margin,cy-Math.round(16*scale)); y<=Math.min(height-margin-1,cy+Math.round(16*scale)); y++){
      let score=weights[25]
      for(let j=-12;j<=12;j++){
        let count=0
        const row=(y+Math.round(j*scale))*width
        for(let i=-48;i<48;i++){
          const x=cx+Math.round(i*scale)
          const bg=(pixels[(y-margin)*width+x]+pixels[(y+margin)*width+x])/2
          if(Math.abs(pixels[row+x]-bg)>35) count++
        }
        score+=weights[j+12]*count/96
      }
      if(score>2) hits.push({y,score})
    }
    if(!hits.length || hits.at(-1).y-hits[0].y>9*scale) return null
    const peak=Math.max(...hits.map(p=>p.score))
    const best=hits.filter(p=>p.score>=peak-0.25)
    return Math.round((best[0].y+best.at(-1).y)/2)-cy
  } finally {gray.delete();src.delete()}
}

export async function locateRail(capturer,frame,point) {
  const {scaleFactor:s,bounds:b}=frame
  const width=Math.round(b.width*s),height=Math.round(b.height*s)
  const sources=await capturer.getSources({types:['screen'],thumbnailSize:{width,height}})
  const image=sources.find(item=>item.display_id===String(frame.id))?.thumbnail
  if(!image || image.isEmpty()) return null
  const size=image.getSize()
  if(Math.abs(size.width-width)>2 || Math.abs(size.height-height)>2) return null
  const cx=Math.round((point.x-b.x)*s),cy=Math.round((point.y-b.y)*s)
  const x=Math.max(0,cx-Math.ceil(56*s)),y=Math.max(0,cy-Math.ceil(32*s))
  const w=Math.min(size.width-x,Math.ceil(112*s)),h=Math.min(size.height-y,Math.ceil(64*s))
  const crop=image.crop({x,y,width:w,height:h})
  const bitmap=crop.toBitmap()
  if(bitmap.length!==w*h*4) return null
  const offset=await trackOffset(bitmap,w,h,cx-x,cy-y,s)
  return offset==null ? null : {...point,y:point.y+Math.round(offset/s)}
}
