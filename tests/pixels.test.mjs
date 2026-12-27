import test from 'node:test'
import assert from 'node:assert/strict'
import {getCV} from '../src/native/track-vision.mjs'
import {localEffect} from '../src/native/control-vision.mjs'

test('local effect matches OpenCV for small changes close to the threshold',async()=>{
 const cv=await getCV()
 const gray=bytes=>{
   const src=cv.matFromArray(size,size,cv.CV_8UC4,bytes)
   const out=new cv.Mat()
   try{
     cv.cvtColor(src,out,cv.COLOR_BGRA2GRAY)
     return Uint8Array.from(out.data)
   }finally{src.delete();out.delete()}
 }
 let state=5395357
 function byte(){state=(Math.imul(1664525,state)+1013904223)>>>0;return state>>>24}
 const point={x:500,y:500}
 const size=53
 const f=pixels=>({foreground:1,id:1,scaleFactor:1,bounds:{width:size,height:size,x:0,y:0},
 raw:{getSize:()=>({width:size,height:size}),crop:()=>({toBitmap:()=>pixels})}})
 for(let i=0;i<240;i++){
   const pixels=Buffer.alloc(size*size*4)
   for(let j=0;j<pixels.length;j++)pixels[j]=byte()
   const after=Buffer.from(pixels)
   const changed=[0,1,165,168,169,170,200,209,220,225,227,231,320,450,2809][i%15]
   for(let p=0;p<4*changed;p++)after[p]=byte()
   const a=f(pixels),b=f(after)
   const left=gray(pixels),right=gray(after)
   const count=left.reduce((n,x,j)=>n+(Math.abs(x-right[j])>30),0)
   assert.equal(await localEffect(a,b,point),count>.06*size*size?'changed':'unchanged','sample '+i)
 }
})
