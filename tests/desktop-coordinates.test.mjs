import test from 'node:test'
import assert from 'node:assert/strict'
import {Desktop} from '../src/provider-broker/deepseek-desktop.mjs'
import {axisGuide,encodedSize} from '../src/provider-broker/desktop-coordinates.mjs'
import {defaultAxes,sessionFor} from '../src/provider-broker/realtime-tools.mjs'
import {pointOnDisplay} from '../src/main/desktop.mjs'

// Minimal SOF for a single component. APP data contains a decoy SOF marker.
function header(w,h,marker=0xc0){
  return Buffer.from([255,216,255,224,0,6,255,192,0,2,
    255,255,marker,0,11,8,h>>8,h,w>>8,w,1,1,17,0,255,217]).toString('base64')
}
function client(){
  const requests=[]
  const ds=new Desktop('mock','ws-mock',async (_url,options)=>{
    requests.push(JSON.parse(options.body))
    return Response.json({choices:[{finish_reason:'stop',message:{content:'ok'}}]})
  })
  return {ds,requests,append:image=>ds.collect('input_image_buffer.append',{image})}
}

test('JPEG dimensions skip segments, handle progressive encoding and reject invalid headers',()=>{
  for(const marker of [0xc0,0xc1,0xc2]){
    assert.deepEqual(encodedSize(header(1279,801,marker)),{width:1279,height:801})
  }
  for(const image of [undefined,null,'','invalid',header(100,0),header(0,100),
    header(1,2),header(1279,801,0xda),header(100,50).slice(0,20),
    Buffer.from([255,216,255,224,0,0]).toString('base64')]){
    assert.equal(encodedSize(image),undefined)
  }
})

test('use the last transmitted full screen even after detail, history, eviction, reuse and rotation',async()=>{
  const {ds,requests,append}=client()
  const session=sessionFor(false,true,true,true,true)
  for(const w of [900,760,800,750,700,1280])append(header(w,800))
  await ds.decide(session,{})
  await ds.decide(session,{})
  append(header(800,1280))
  await ds.decide(session,{})
  append('invalid')
  await ds.decide(session,{})
  append(header(1024,700))
  ds.reset()
  await ds.decide(session,{})
  const messages=requests.map(r=>r.messages[0].content)
  assert.match(messages[0],/图像宽1280、高800。横纵均为0到1000。x=像素列\/1279×1000，y=像素行\/799×1000。/)
  assert.equal(requests[0].messages[1].content.filter(c=>c.type==='image_url').length,4)
  assert.equal(messages[1],messages[0])
  assert.match(messages[2],/x=像素列\/799×1000，y=像素行\/1279×1000/)
  for(const text of messages.slice(3)){
    assert.ok(text.includes(defaultAxes))
    assert.ok(!text.includes('像素行/'))
  }
})

test('each request annotates absolute axes without changing the shared session or relative units',async()=>{
  const {ds,requests,append}=client()
  const session=sessionFor(false,true,true,true,true)
  const saved=structuredClone(session)
  append(header(1920,1080))
  await ds.decide(session,{},['定位'],'new')
  assert.deepEqual(session,saved)
  const [r]=requests
  assert.ok(r.messages[0].content.includes(axisGuide({width:1920,height:1080})))
  const props=name=>r.tools.find(t=>t.function.name===name).function.parameters.properties
  for(const name of ['desktop_action','look']){
    const p=props(name)
    for(const k of name==='look'?['x','y']:['x','y','toX','toY']){
      assert.equal(p[k].minimum,0)
      assert.equal(p[k].maximum,1000)
      assert.equal(p[k].description,(/x$/i.test(k)?'横':'纵')+'向千分坐标，0到1000')
    }
  }
  const tool=props('desktop_action')
  assert.match(tool.points.description,/当前全屏/)
  for(const key of ['dx','dy'])assert.deepEqual(tool[key],{type:'number',minimum:-1000,maximum:1000})
})

test('independent normalized axes project into logical display bounds for different scales and origins',()=>{
  for(const [width,height] of [[1280,800],[1366,768],[1080,1920],[1920,1080],[3440,1440],[3840,2160]]){
    for(const scale of [1,1.25,1.5,1.75,2]){
      const b={x:-1872,y:118,width:Math.round(width/scale),height:Math.round(height/scale)}
      for(const [x,y] of [[0,0],[width-1,height-1],[234,21],[100,540],[726,432],[1030,544]]){
        const p=pointOnDisplay(b,x/(width-1)*1000,y/(height-1)*1000)
        assert.ok(Math.abs((p.x-b.x)/(b.width-1)*(width-1)-x)<=scale*.51)
        assert.ok(Math.abs((p.y-b.y)/(b.height-1)*(height-1)-y)<=scale*.51)
      }
    }
  }
  assert.deepEqual(pointOnDisplay({x:0,y:0,width:1280,height:800},805,681),{x:1030,y:544})
})
