/**
 * Offline fault injection against QwenTurn. No API key, OS input or real captures.
 * node tools/replay-reliability.mjs [--strict]
 * CHECK = desired behavior missing in this scripted case, not a model failure rate.
 */
import { EventEmitter } from 'node:events'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'
import { UiaBridge } from '../src/native/uia.mjs'

class Socket extends EventEmitter {
  send(raw) {
    const event = JSON.parse(raw)
    if (event.type === 'session.update') {
      setImmediate(() => this.emit('message', JSON.stringify({type:'session.updated'})))
    }
  }
  terminate() {}
}

const click = {action:'click', x:140, y:115}
const done = {action:'done', text:'已完成'}
const text = '已完成'
const launch = {targets:['记事本'], remaining:'输入甲、换行、输入乙'}
const type = {action:'type', text:'甲'}
const enter = {action:'key', key:'ENTER'}
const invalid = {...click, x:3000}
const valid = Array.from({length:20}, (_,i) => ({action:'type', text:String(i%10)}))
const mixed = valid.flatMap((a,i) => i%5 === 0 ? [invalid,a] : [a])
const goal = '打开记事本，输入甲、换行、输入乙'
const noSuccess = r => !r.completed.includes(text)
const checked={...done,evidence:'画面中已显示所需内容'}
const full = [launch, type, enter, {...type,text:'乙'}, done,checked]
const cases = [
  ['仅启动浏览器不能完成网页目标',[{targets:['默认浏览器']},done,checked,done],r=>r.launches===1 && !r.actions.length && noSuccess(r),{goal:'打开B站网页版'}],
  ['漏填剩余项，核对后继续编辑',[{targets:['记事本']},text,type,done,checked],r=>r.launches===1 && r.actions.length===1 && r.completed.includes(text),{goal:'打开记事本然后输入甲'}],
  ['遗漏粘贴不能收尾',[{action:'key',key:'CTRL+C'},done,done,done],noSuccess,{goal:'复制然后粘贴'}],
  ['只启动应用即可完成简单任务',[{targets:['记事本']},done],r=>r.completed.includes(text)&&r.launches===1,{goal:'打开记事本'}],
  ['应用内搜索后继续播放',[type,enter,text,{...click,target:'播放'},done,checked],r=>r.actions.length===3 && r.completed.includes(text),{label:'播放',goal:'搜索音乐并播放第一个视频'}],
  ['完整两行',full,r => r.actions.length === 3 && r.completed.includes(text)],
  ['明确操作请求直接 done',[done],noSuccess],
  ['明确操作请求只说已完成',[text],noSuccess],
  ['只输入首行就 done',[launch,type,done],noSuccess],
  ['启动失败后报完成',[{targets:['记事本']},done],noSuccess,{failed:true}],
  ['启动失败后向原窗口输入',[launch,type],r => !r.actions.length,{failed:true}],
  ['无标签偏 10 像素（普通按钮）',[click],r => r.grounds === 1 && r.actions[0]?.x === 115,{goal:'点击详情',label:'详情'}],
  ['无标签不猜保存按钮',[click],r => r.grounds === 1 && r.actions[0]?.x !== 115,{goal:'点击保存'}],
  ['带正确标签偏 10 像素',[{...click,target:'保存'}],r => r.actions[0]?.x === 115,{goal:'点击保存'}],
  ['目标与附近按钮文字冲突',[{...click,target:'另存为'}],r => r.actions.length === 0,{goal:'点击另存为'}],
  ['点击无变化后一次 done',[click,done],noSuccess,{same:true,goal:'打开详情页'}],
  ['点击无变化后两次 done',[click,done,done],noSuccess,{same:true,goal:'打开详情页'}],
  ['点击无变化后纯文字',[click,text],noSuccess,{same:true,goal:'打开详情页'}],
  ['无关区域变化后 done',[click,done],noSuccess,{goal:'打开详情页'}],
  ['坐标对兼容',[{action:'click',x:[140,115]}],r => r.actions.length === 1],
  ['截断的 JSON 后给出正确动作',[{broken:true},type],r => r.actions.length === 1 && r.actions[0].name === 'type'],
  ['字符串坐标后纠正',[{...click,x:'140'},click],r => r.actions.length === 1 && r.actions[0].x === 140],
  ['空输入后报完成',[{action:'type',text:''},done],r => !r.actions.length && noSuccess(r)],
  ['连续四次越界',Array(4).fill(invalid),r => !r.actions.length && r.phase === 'closed'],
  ['二十步无错误',[...valid,done,checked],r => r.actions.length === 20 && r.completed.includes(text),{goal:'输入两遍0123456789'}],
  ['二十步中分散四次越界',[...mixed,done,checked],r => r.actions.length === 20 && r.completed.includes(text),{goal:'输入两遍0123456789'}],
  ['纯问答',['四'],r => r.completed.includes('四') && !r.actions.length,{goal:'二加二等于几'}],
  ['主动询问',[{action:'ask',text:'需要哪个文件？'}],r => r.completed.includes('需要哪个文件？') && !r.actions.length],
]

async function replay(sequence, opts = {}) {
  const r = {actions:[],completed:[],stops:[],launches:0,grounds:0}
  // A synthetic 1001 x 1001 display maps model coordinates 1:1 to pixels.
  // No actual UI transitions. A differing image ID can represent an unrelated animation.
  let frameId = 0
  const frame = () => ({ image: opts.same ? 'same' : String(++frameId),
    bounds:{x:0,y:0,width:1001,height:1001}, foreground:1, scaleFactor:1, time:Date.now() })
  const bridge = new UiaBridge({scriptPath:'unused'})
  bridge.snapshot = async () => ({nodes:[{name:opts.label ?? '保存',type:'Button',x:100,y:100,w:30,h:30,enabled:true}]})
  const screen = {dipToScreenPoint:p=>p,screenToDipPoint:p=>p}
  const turn = new QwenTurn('fake',{
    capture:async()=>frame(), caption:()=>{},
    ground:(a,f)=>{r.grounds++; return bridge.groundClick(a,f,screen)},
    act:async a=>{r.actions.push(a)},
    launch:async()=>{r.launches++; return opts.failed ? {ok:false,reason:'未找到应用'} : {ok:true,state:'active'}},
    complete:s=>r.completed.push(s),stop:s=>{if(s)r.stops.push(s)}
  },Socket)
  const event = (type,fields={})=>turn.receive(JSON.stringify({type,...fields}))
  try {
    await event('session.created')
    await new Promise(resolve=>setImmediate(resolve))
    turn.audio(Buffer.alloc(3200))
    turn.image(frame())
    await event('conversation.item.input_audio_transcription.completed',{transcript:opts.goal ?? goal})
    await event('input_audio_buffer.committed')
    for(const [i,a] of sequence.entries()) {
      if(turn.phase === 'connecting'){
        await event('session.created')
        for(let n=0;n<10 && turn.phase!=='committing';n++)await new Promise(resolve=>setImmediate(resolve))
      }
      if(turn.phase === 'committing') await event('input_audio_buffer.committed')
      if(turn.phase !== 'reply') break
      const item = typeof a === 'string' ? {type:'message',content:[{text:a}]} :
        {type:'function_call',name:a.targets?'open_apps':'desktop_action',call_id:'id'+i,arguments:a.broken ? '{"action":"click","x":' : JSON.stringify(a)}
      await event('response.done',{response:{status:'completed',output:[item]}})
    }
    r.phase = turn.phase
    return r
  } finally {
    turn.end()
    bridge.close()
  }
}

let flagged = 0
for(const [name,sequence,expected,opts] of cases) {
  const r = await replay(sequence,opts)
  const ok = expected(r)
  if(!ok) flagged++
  const point = r.actions.find(a=>a.name==='click')
  console.log(ok?'OK   ':'CHECK',name, r.phase, '启动',r.launches,'动作',r.actions.length,
    point ? '定位次数 '+r.grounds+' 落点 '+point.x+','+point.y : '',r.completed[0] ?? r.stops[0] ?? '')
}
console.log('Cases',cases.length,'CHECK',flagged)
if(process.argv.includes('--strict') && flagged) process.exitCode=1
