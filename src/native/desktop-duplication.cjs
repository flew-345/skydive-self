// Windows x64 only. Public COM layouts from dxgi.h, dxgi1_2.h and d3d11.h.
// Every interface and mapping is owned by the calling worker thread.
const k=require('koffi')
const d3d=k.load('d3d11.dll').func('int D3D11CreateDevice(void *, int, void *, uint32_t, void *, uint32_t, uint32_t, void *, void *, void *)')
const move=k.load('kernel32.dll').func('void RtlMoveMemory(void *, void *, size_t)')
function iid(s){
  const b=Buffer.from(s.replaceAll('-',''),'hex')
  b.subarray(0,4).reverse()
  b.subarray(4,6).reverse()
  b.subarray(6,8).reverse()
  return b
}
const sys=k.load('kernel32.dll')
const counter=sys.func('int QueryPerformanceCounter(void *)')
const freq=sys.func('int QueryPerformanceFrequency(void *)')
const temp=Buffer.alloc(8)
if(!freq(temp))throw Error('clock')
const ticksPerMs=Number(temp.readBigInt64LE())/1000
function presentTime(info){
  const stamp=info.readBigInt64LE(0)
  if(!stamp)return 0 // pointer-only update
  if(!counter(temp))throw Error('clock')
  const elapsed=Number(temp.readBigInt64LE()-stamp)/ticksPerMs
  if(!Number.isFinite(elapsed)||elapsed<0)throw Error('clock')
  return Date.now()-Math.ceil(elapsed)
}
const p='void *',uint='uint32_t'
function method(index,params=[],result='int'){
  const proto=k.proto(result,[p,...params])
  return (self,...args)=>{
    const table=k.decode(self,p)
    return k.call(k.decode(table,8*index,p),proto,self,...args)
  }
}
const query=method(0,[p,p]),release=method(2,[],uint)
const getAdapter=method(7,[p]),enumOutput=method(7,[uint,p])
const outputDesc=method(7,[p]),duplicate=method(22,[p,p])
const next=method(8,[uint,p,p]),finish=method(14)
const describe=method(10,[p],'void'),createTexture=method(5,[p,p,p])
const copy=method(47,[p,p],'void'),map=method(14,[p,uint,uint,uint,p]),unmap=method(15,[p,uint],'void')
function good(code,reason){
  if(code<0)throw Object.assign(Error(reason),{hr:code>>>0})
}
function pointer(out){
  const value=k.decode(out,p)
  if(!value)throw Error('pointer')
  return value
}
function output(fn,reason,...args){
  const out=Buffer.alloc(8)
  good(fn(...args,out),reason)
  return pointer(out)
}
function readback(device,context,own,w,h){
  let stage
  return function pull(tex){
    const desc=Buffer.alloc(44)
    describe(tex,desc)
    if(desc.readUInt32LE(0)!==w||desc.readUInt32LE(4)!==h||desc.readUInt32LE(16)!==87)throw Error('format')
    if(!stage){
      desc.writeUInt32LE(3,28)
      desc.writeUInt32LE(0,32)
      desc.writeUInt32LE(0x20000,36)
      desc.writeUInt32LE(0,40)
      stage=own(output(createTexture,'staging',device,desc,null))
    }
    const begin=performance.now()
    copy(context,stage,tex)
    const mapped=Buffer.alloc(16)
    good(map(context,stage,0,1,0,mapped),'map')
    const mapMs=performance.now()-begin
    try{
      const stride=mapped.readUInt32LE(8),row=w*4
      if(stride<row||stride>row+8192)throw Error('pitch')
      const t=performance.now(),size=row*h
      const buffer=new ArrayBuffer(size),data=new Uint8Array(buffer)
      const srcPtr=pointer(mapped)
      if(stride===row)move(data,srcPtr,size)
      else{
        const padded=new Uint8Array(stride*(h-1)+row)
        move(padded,srcPtr,padded.length)
        for(let y=0;y<h;y++)data.set(padded.subarray(y*stride,y*stride+row),y*row)
      }
      return {buffer,mapMs,copyMs:performance.now()-t}
    }finally{unmap(context,stage,0)}
  }
}
function create(w,h){
  if(process.arch!=='x64'||!Number.isInteger(w)||!Number.isInteger(h)||!(w>0&&w<=3840&&h>0&&h<=2160))throw Error('geometry')
  const owned=[]
  const own=ptr=>{owned.push(ptr);return ptr}
  function close(){while(owned.length)release(owned.pop())}
  try{
    const dev=Buffer.alloc(8),ctx=Buffer.alloc(8)
    good(d3d(null,1,null,32,null,0,7,dev,null,ctx),'device')
    const device=own(pointer(dev)),context=own(pointer(ctx))
    const dx=own(output(query,'dx',device,iid('54ec77fa-1377-44e6-8c32-88fd5f44c84c')))
    const adapter=own(output(getAdapter,'adapter',dx))
    let dup
    for(let i=0;i<16;i++){
      const obj=own(output(enumOutput,'output',adapter,i)),desc=Buffer.alloc(96)
      good(outputDesc(obj,desc),'description')
      if(!desc.readInt32LE(80)||desc.readInt32LE(64)!==0||desc.readInt32LE(68)!==0)continue
      if(desc.readInt32LE(72)!==w||desc.readInt32LE(76)!==h||desc.readInt32LE(84)!==1)throw Error('geometry')
      const out=own(output(query,'interface',obj,iid('00cddea8-939b-4b83-a340-a685226666cc')))
      dup=own(output(duplicate,'duplicate',out,device))
      break
    }
    if(!dup)throw Error('output')
    const texId=iid('6f15aaf2-d208-4e89-9ab4-489535d34f9c')
    const pull=readback(device,context,own,w,h)
    function read(timeout,since=0){
      const info=Buffer.alloc(64),resource=Buffer.alloc(8)
      const start=performance.now()
      const code=next(dup,timeout,info,resource)
      const captured=Date.now(),waitMs=performance.now()-start
      if((code>>>0)===0x887a0027)return {unchanged:true,captured,waitMs}
      good(code,'acquire')
      let src,tex
      try{
        src=pointer(resource)
        const presented=presentTime(info)
        // Release pointer-only or pre-action updates without mapping a texture.
        if(!presented||presented<since)return {skip:true,waitMs}
        tex=output(query,'texture',src,texId)
        return {...pull(tex),captured,presented,waitMs,updates:info.readUInt32LE(16)}
      }finally{
        if(tex)release(tex)
        if(src)release(src)
        good(finish(dup),'release')
      }
    }
    return {read,close}
  }catch(e){close();throw e}
}
module.exports={create,readback}
