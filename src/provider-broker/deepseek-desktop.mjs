import { randomUUID } from 'node:crypto'
import { defaultAxes } from './realtime-tools.mjs'
import { axisGuide, describeAxes, encodedSize } from './desktop-coordinates.mjs'
export const desktopModel='deepseek-v4.1-flash'

// The existing task manager owns the goal and revisions. No secondary planner.
export class Desktop {
  constructor(key,workspace,request=fetch){
    if(workspace&&!/^ws-[a-z0-9-]+$/i.test(workspace))throw Error('workspace')
    this.url='https://'+(workspace||'trial')+'.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'
    this.key=key
    this.request=request
    this.reset()
  }
  reset(){
    this.stop()
    this.actions=[];this.context=[];this.images=[];this.lastImages=[]
    this.screenSize=undefined
    this.committed=null;this.voice=false;this.transcript=undefined
    this.abort=new AbortController()
  }
  stop(){this.abort?.abort()}
  collect(type,d,source){
    if(type==='input_audio_buffer.append'){
      if(source==='silence'||source==='history')return true
      this.voice=true
      return false
    }
    if(type==='input_image_buffer.append'){
      // The newest full screen comes after any history, zoom or comparison.
      // Replacing even with undefined prevents stale dimensions on a bad header.
      this.screenSize=encodedSize(d.image)
      if(this.images.at(-1)!==d.image)this.images.push(d.image)
      if(this.images.length>4)this.images.splice(1,1)
      return true
    }
    if(type==='conversation.item.create'){
      const item=d.item
      if(item.type==='function_call_output'){
        this.actions.push({call:item.call_id,receipt:item.output})
        this.actions=this.actions.slice(-12)
      }else for(const c of item.content||[])if(c.text)this.context.push(c.text)
      return true
    }
    return false
  }
  // Either ordering of the ASR and commit events is possible.
  accept(e){
    if(e.type==='input_audio_buffer.committed')this.committed=e
    else this.transcript=e
    if(!this.committed||!this.transcript)return
    const t=this.transcript,c=this.committed
    if(c.item_id&&t.item_id&&c.item_id!==t.item_id){this.transcript=undefined;return}
    this.voice=false;this.committed=null;this.transcript=undefined
    const text=t.transcript?.trim()
    if(!text)throw Error('empty_speech')
    return {...c,recognized:text}
  }
  async decide(session,state,spokenInOrder=[],mode='current'){
    const signal=this.abort.signal
    if(this.images.length)this.lastImages=this.images.splice(0)
    const content=[{type:'text',text:JSON.stringify({task:state,context:this.context.splice(0),recent:this.actions,
      spokenInOrder,mode,frames:this.lastImages.length})}]
    for(const image of this.lastImages)content.push({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+image}})
    // Keep the referent anchored to the utterance across a visual refresh.
    // Never interpolate a window title, arbitrary model text or OCR here.
    const windowChange=state.windowTransition
    const identity=windowChange?.previous==='gone'
      ? '系统已核实，刚才操作的原窗口已不存在。最后一张图是另一个窗口。'
      : windowChange?'前台已切换，最后一张图是不同的窗口。'+windowChange.observation
      : state.recentClicks?.at(-1)?.screen==='changed'?state.contactObservation:undefined
    if(identity)content.push({type:'text',text:identity+
      ' 用户说的“当前”“这个”指说话当时的对象，不随画面更新。若原对象已按要求移除，直接 done。只有用户另有要求才对补位对象继续。'})
    const tools=session.tools.map(t=>{
      // Shared session templates must not be mutated across turns.
      const f=t.function,p=f.parameters
      const properties={...p.properties}
      describeAxes(properties)
      if(spokenInOrder.length && spokenInOrder[0].length<=1200 && mode!=='uncertain')delete properties.goal
      if(mode==='question' && p.properties.answer){
        // Only a pending clarification needs a relationship decision. It is
        // part of this action, never an extra model round or local veto.
        delete properties.answer
        properties.continuePrevious={type:'boolean',description:'本句在回答上次追问或补充原任务时为 true。独立新要求为 false，即使在同一个窗口。'}
        const required=[...(p.required||[]),'continuePrevious']
        return {...t,function:{...f,parameters:{...p,properties,required}}}
      }
      if(mode!=='edit')delete properties.answer
      return {...t,function:{...f,parameters:{...p,properties}}}
    })
    const axes=this.screenSize?axisGuide(this.screenSize):defaultAxes
    const instructions=session.instructions.replace(defaultAxes,axes).replace('听原声','理解语音转写')+
      ' 只按最新回执解释本轮附图。选中不等于对象消失。recentClicks 是本窗口近期点击：aim 估计点、dispatched 派发点、cursor 派发后光标、local 局部变化、nearby 附近旧操作编号，不能证明是同一对象。无新依据先看结果，勿反复开关同一入口或试点无关位置。'+
      ' 用户已授权打开明确指定的应用、当前尚未进入它时，首选直接 open_apps，不要用猜测的图标试探。已在目标应用内就接着操作；要求操作现有特定窗口、标签或图标时尊重原要求，勿新开。'+
      ' 回执中的 returnedToPriorWindow 仅表示两次点击后切回原窗口。若在来回切换且目标没进展，结合当前全屏换路径，不要重复试点。'+
      ' 回执 observation 是本地采样，settled 仅指画面暂稳，little_change 可能尚未响应，moving、sparse、budget 可能仍在刷新。若目标尚未呈现、加载中或上一点击可能仍生效，先 wait 取新图，不重复点。若点击目标可能因加载而换位，可为 click 填 onChange=inspect。'+
      ' 你是唯一桌面主控。spokenInOrder 是当前任务按顺序收到的语音转写，可能有识别误差。context 中提到的原声指对应转写。重连前的任务按 task 及已确认的修改继续，旧记录不授权新动作。recent 包含历史提议和真实执行回执。'+
      '仅在最后一张全屏定位。look 是只读放大，中心是观察范围，不是落点。移动只用于需要悬停的交互。小图标先辨认归属和图形，勿沿一排试点。看清图标时可附 icon。'+
      '按 spokenInOrder 先后理解正文和指代，后来的修正优先。复核只核实仍有效的要求，勿重跑已做步骤。'+
      (mode==='question'?'先判断本句与上次问题的关系。需要上次的问题才能理解本句，或明确补充原任务，随动作填 continuePrevious=true。独立新要求填 false，从当前画面直接做，不重做旧目标。':
       mode==='edit'?'最新一句是执行中的插话。按语境区分补充、改口、任务信号、无关语音。有修改就随本步写 answer，保留已有进度。':
       mode==='uncertain'?'上轮结果不明。若有独立新任务请在 goal 写本次要求，避免重发旧动作。':'')+
      '操作必须用工具，一次只选一个。闲聊可直接回复文字。每步先对照目标与画面变化，走错先恢复路径，避免重复打开。只清理能明确确认由本任务误开的无编辑内容页面，无法确认就保留并如实说明。完成前核实目标对象和结果。'+
      (identity?'先按最后的系统观测核对上一次操作。单个目标的要求不可转移给新出现、自动补位或后方露出的对象。任务已满足就 done；仍有明确的其他目标才继续。':'')
    const response=await this.request(this.url,{method:'POST',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(28000)]),
      headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json'},
      body:JSON.stringify({model:desktopModel,enable_thinking:false,stream:false,max_tokens:1024,
        messages:[{role:'system',content:instructions},{role:'user',content}],tools,tool_choice:'auto'})})
    if(!response.ok){
      const code=await response.json().then(r=>String(r.error?.code??'')).catch(()=>'')
      throw Error(String(response.status)+' '+(/^[a-z0-9_.-]{1,50}$/i.test(code)?code:''))
    }
    const result=await response.json()
    signal.throwIfAborted()
    const choice=result.choices?.[0],msg=choice?.message
    if(!msg||!['stop','tool_calls'].includes(choice.finish_reason))throw Error('incomplete')
    const calls=msg.tool_calls||[]
    if(calls.length>1)throw Error('multiple_calls')
    const output=calls.map(c=>{
      const f=c.function
      if(!session.tools.some(t=>t.function.name===f?.name)||typeof f.arguments!=='string')throw Error('invalid_call')
      const args=JSON.parse(f.arguments)
      if(!args||typeof args!=='object'||Array.isArray(args))throw Error('invalid_args')
      if(mode==='question' && f.name!=='task_control' && typeof args.continuePrevious==='boolean'){
        if(args.continuePrevious)args.answer=spokenInOrder.at(-1)?.slice(0,160)
        else delete args.answer
        delete args.continuePrevious
      }
      const call_id='ds_'+randomUUID()
      // Never feed a model-authored copy of an old goal back as a user request.
      const {goal,...proposal}=args
      this.actions.push({call:call_id,name:f.name,args:f.name==='look'?{lookback:args.lookback}:proposal})
      return {type:'function_call',call_id,name:f.name,arguments:JSON.stringify(args)}
    })
    if(!output.length){
      if(!msg.content?.trim())throw Error('empty_response')
      output.push({type:'message',content:[{text:msg.content}]})
    }
    return {id:'ds_'+randomUUID(),status:'completed',output,usage:result.usage}
  }
}
