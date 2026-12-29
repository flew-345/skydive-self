// Optional read-only centre estimate for a 64x64 physical-pixel crop.
// Class-free convolutional heatmap trained on synthetic symbols. Worker only.
// Nothing here can read a window, change a click or request an observation.
let layers
function convolve(a,w,channels,layer){
  const {k,stride,bias,weights}=layer
  const side=w/stride,plane=side*side,r=k>>1
  const out=new Float32Array(plane*bias.length)
  for(let oc=0;oc<bias.length;oc++){
    const base=oc*plane
    out.fill(bias[oc],base,base+plane)
    for(let ic=0;ic<channels;ic++){
      const offset=ic*w*w
      for(let j=0;j<k;j++)for(let i=0;i<k;i++){
        const dy=j-r,dx=i-r
        const start=Math.max(0,Math.ceil(-dx/stride)),end=Math.min(side,Math.ceil((w-dx)/stride))
        const weight=weights[((oc*channels+ic)*k+j)*k+i]
        for(let y=0;y<side;y++){
          const v=y*stride+dy
          if(v<0||v>=w)continue
          let q=offset+v*w+dx+start*stride
          const row=base+y*side
          for(let x=start;x<end;x++,q+=stride)out[row+x]+=a[q]*weight
        }
      }
    }
  }
  if(bias.length>1)for(let i=0;i<out.length;i++)if(out[i]<0)out[i]=0
  return out
}
function predict(gray){
  if(!(gray instanceof Uint8Array)||gray.length!==4096)throw Error('bad crop')
  layers??=require('./center-weights.json').map(l=>({...l,weights:Float32Array.from(l.w)}))
  let a=Float32Array.from(gray,v=>v/127.5-1),n=64,ch=1
  for(const layer of layers){
    a=convolve(a,n,ch,layer)
    n/=layer.stride
    ch=layer.bias.length
  }
  let score=-1,peak=0
  for(let i=0;i<256;i++){
    a[i]=1/(1+Math.exp(-a[i]))
    const value=a[i]*Math.exp(-16*((i%16-8)**2+((i>>4)-8)**2)/950)
    if(value>score){score=value;peak=i}
  }
  const u=peak%16,v=peak>>4
  if(a[peak]<.62||(u-8)**2+(v-8)**2>36)return
  let x=0,y=0,total=0
  for(let i=0;i<256;i++){
    const j=i%16,k=i>>4
    if(16*((j-u)**2+(k-v)**2)>70)continue
    const weight=Math.max(0,a[i]-.21)
    x+=j*4*weight;y+=k*4*weight;total+=weight
  }
  return {dx:x/total-32,dy:y/total-32,score:a[peak]}
}
function estimate(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length!==16384)throw Error('bitmap')
  const gray=new Uint8Array(4096)
  for(let i=0;i<gray.length;i++)gray[i]=(bytes[i*4]*29+bytes[i*4+1]*150+bytes[i*4+2]*77)>>8
  return predict(gray)
}
module.exports={predict,estimate}
