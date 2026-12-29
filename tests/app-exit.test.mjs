import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as next, setTimeout as wait} from 'node:timers/promises'
import {bindPanelExit, installExit, exitKey} from '../src/main/app-exit.mjs'

function fixture({busy=false,blocked=false,conflict=false,cleanup={}}={}){
  const app=new EventEmitter(),panel=new EventEmitter(),ipcMain=new EventEmitter()
  const wc=panel.webContents=new EventEmitter(), sender={sender:wc}
  const events=[],calls=[]
  const log=(event,data={})=>events.push({event,...data})
  const signal=new AbortController()
  if(busy)signal.signal.addEventListener('abort',()=>calls.push('release'),{once:true})
  let hotkey
  panel.getContentSize=()=>[356,66]
  wc.getZoomFactor=()=>1
  const globalShortcut={register(key,fn){
    assert.equal(key,exitKey)
    if(conflict)throw Error('occupied')
    hotkey=fn
    return true
  }}
  app.exit=code=>calls.push('exit '+code)
  app.quit=()=>{
    calls.push('quit')
    app.emit('before-quit')
    if(!blocked)app.emit('will-quit')
  }
  const request=installExit({app,log,timeoutMs:30,cleanup:{
    stop:()=>signal.abort(),...cleanup,finish:()=>calls.push('finish')
  }})
  const registered=bindPanelExit({panel,ipcMain,globalShortcut,trusted:e=>e.sender===wc,request,log})
  const bounds={x:301,y:12,width:40,height:42,viewWidth:356,viewHeight:66}
  const setBox=(r=bounds,from=sender)=>ipcMain.emit('close-region',from,r)
  const mouse=(type,x=321,button='left')=>wc.emit('before-mouse-event',{}, {type,button,x,y:33})
  const click=(from=sender)=>ipcMain.emit('close',from)
  return {app,panel,events,calls,mouse,setBox,bounds,click,hotkey,registered}
}

test('panel release exits even without DOM click after takeover; redundant input has no effect',async()=>{
  const f=fixture()
  f.setBox()
  f.mouse('mouseDown')
  assert.deepEqual(f.calls,[])
  f.mouse('mouseUp')
  f.click()
  f.hotkey()
  await next()
  assert.deepEqual(f.calls,['finish','quit'])
  assert.deepEqual(f.events.map(e=>e.event),['quit_shortcut','quit_press','quit_request','quit','quit_ready'])
  assert.equal(f.events[2].reason,'panel_mouse')
})

test('no release from outside, right button, drag-away, stale or unrelated window can exit',async()=>{
  const f=fixture()
  f.click({sender:{}})
  f.setBox(f.bounds,{sender:{}})
  f.mouse('mouseDown');f.mouse('mouseUp')
  f.setBox({...f.bounds,width:400})
  f.mouse('mouseDown');f.mouse('mouseUp')
  f.setBox()
  f.mouse('mouseDown',246);f.mouse('mouseUp')
  f.mouse('mouseDown',321,'right');f.mouse('mouseUp',321,'right')
  f.mouse('mouseDown');f.mouse('mouseUp',235)
  f.mouse('mouseDown');f.mouse('mouseLeave');f.mouse('mouseUp')
  f.mouse('mouseDown');f.panel.emit('resize');f.mouse('mouseUp')
  f.setBox({...f.bounds,viewWidth:390,viewHeight:440})
  f.mouse('mouseDown');f.mouse('mouseUp')
  await next()
  assert.deepEqual(f.calls,[])
})

test('exit shortcut stops an active gesture before cleanup, even if audio cleanup fails',async()=>{
  const f=fixture({busy:true,cleanup:{speech(){throw Error('audio')}}})
  f.hotkey()
  assert.deepEqual(f.calls,['release','finish'])
  await next()
  assert.deepEqual(f.calls,['release','finish','quit'])
  assert.equal(f.events.find(e=>e.event==='quit_cleanup_error').stage,'speech')
  assert.equal(f.events.find(e=>e.event==='quit_request').reason,'shortcut')
})

test('shortcut conflict leaves renderer activation available, clean exit cancels fallback',async()=>{
  const f=fixture({conflict:true})
  assert.equal(f.registered,false)
  f.click()
  await next()
  await wait(55)
  assert.deepEqual(f.calls,['finish','quit'])
})

test('if Electron window close is blocked, force only our own exit, without repeating cleanup',async()=>{
  const f=fixture({blocked:true,busy:true})
  f.click()
  await next()
  await wait(55)
  assert.deepEqual(f.calls,['release','finish','quit','exit 0'])
})

test('system quit performs cleanup once without recursively calling quit',async()=>{
  const f=fixture()
  f.app.emit('before-quit')
  f.app.emit('will-quit')
  f.click()
  await next()
  assert.deepEqual(f.calls,['finish'])
})
