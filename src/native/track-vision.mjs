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
