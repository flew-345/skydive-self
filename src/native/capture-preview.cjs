// A small full-field preview for the main thread. Use integer box filters
// (including the partial cells along the bottom/right of odd-size displays).
function preview(buffer,width,height){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||
     width>3840||height>2160||buffer.byteLength!==width*height*4)throw Error('geometry')
  const stride=Math.max(1,Math.ceil(Math.max(width/720,height/480)))
  const w=Math.ceil(width/stride),h=Math.ceil(height/stride)
  const src=new Uint32Array(buffer),dst=new Uint32Array(w*h)
  let out=0
  for(let y=0;y<height;y+=stride){
    const rows=Math.min(stride,height-y)
    for(let x=0;x<width;x+=stride){
      const cols=Math.min(stride,width-x),count=cols*rows
      let rb=0,g=0
      for(let j=0,at=y*width+x;j<rows;j++,at+=width){
        for(let i=0;i<cols;i++){
          const value=src[at+i]
          rb+=value&0xff00ff
          g+=(value>>>8)&255
        }
      }
      dst[out++]=0xff000000|(((rb>>>16)/count)<<16)|((g/count)<<8)|((rb&65535)/count|0)
    }
  }
  return {small:dst.buffer,previewWidth:w,previewHeight:h}
}
module.exports={preview}
