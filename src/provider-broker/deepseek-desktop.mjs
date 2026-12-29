import { randomUUID } from 'node:crypto'
import { encodedSize } from './desktop-coordinates.mjs'
import { desktopRequest } from './deepseek-request.mjs'
import { DecisionError, readDecision } from './desktop-response.mjs'
export { desktopModel } from './deepseek-request.mjs'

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
    this.abort=new AbortController()
  }

  stop(){
    this.abort?.abort()
    this.actions=[]
    this.context=[]
    this.readScope=undefined
    this.images=[]
    this.sheet=undefined
    this.lastImages=[]
    this.screenSize=undefined
  }

  // Capture the identity of this request before a reconnect resets the client.
  snapshot() {
    return {signal:this.abort.signal, images:this.images.length, size:this.screenSize, readScope:this.readScope,
      frameIds:this.images.length===2?this.sheet?.frameIds:undefined}
  }
  collect(type,d){
    if(type==='input_image_buffer.append'){
      // The newest full screen comes after any history, zoom or comparison.
      // Replacing even with undefined prevents stale dimensions on a bad header.
      this.screenSize=encodedSize(d.image)
      if(!this.images.length)this.sheet=d.sheet
      if(this.images.at(-1)!==d.image)this.images.push(d.image)
      if(this.images.length>4)this.images.splice(1,1)
      return true
    }
    if(type==='conversation.item.create'){
      const item=d.item
      // Internal metadata only. Text, including model output, must never set this flag.
      if(d.readScope)this.readScope=d.readScope
      if(item.type==='function_call_output'){
        this.actions.push({call:item.call_id,receipt:item.output})
        this.actions=this.actions.slice(-12)
      }else for(const c of item.content||[])if(c.text)this.context.push(c.text)
      return true
    }
    return false
  }

  async decide(session,state,spokenInOrder=[],mode='current',refresh){
    const signal=this.abort.signal
    this.readScope=undefined
    const sheet=this.images.length===2?this.sheet:undefined
    this.sheet=undefined
    if(this.images.length)this.lastImages=this.images.splice(0)
    const context=this.context.splice(0)
    const submit=timeout=>{
      const packet=desktopRequest(session, {
        state, spokenInOrder, mode, images:this.lastImages, screenSize:this.screenSize,
        context, recent:this.actions, sheet
      })
      return readDecision(this.request,this.url,{method:'POST',redirect:'error',
        signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),
        headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json'},
        body:JSON.stringify(packet)},session.tools)
    }
    // One recovery inside the existing reply deadline. It never resends
    // a tool call or reopens an already-received decision.
    const deadline=performance.now()+32000
    let result
    try{result=await submit(28000)}
    catch(error){
      signal.throwIfAborted()
      if(!refresh||!(error instanceof DecisionError)||!error.fields.retryable)throw error
      const frame=await refresh(error.fields)
      signal.throwIfAborted()
      const remaining=Math.floor(deadline-performance.now())
      if(!frame?.image||remaining<1000)throw error
      if(this.lastImages.at(-1)!==frame.image){
        this.lastImages=[...this.lastImages.slice(0,-1),frame.image]
        this.screenSize=encodedSize(frame.image)
        context.push('最后的全屏已重新采集。此前的局部图与变化记录属于重取前的观察，定位以最新全屏为准。')
      }
      if(error.fields.stage==='reply')context.push('上次回复无法读取，未执行其中的操作。请只返回一次工具调用或一条答复。')
      result=await submit(remaining)
    }
    signal.throwIfAborted()
    const {name,args,content}=result
    const output=[]
    if(args){
      if(mode==='question' && name!=='task_control' && typeof args.continuePrevious==='boolean'){
        if(args.continuePrevious)args.answer=spokenInOrder.at(-1)?.slice(0,160)
        else delete args.answer
        delete args.continuePrevious
      }
      const call_id='ds_'+randomUUID()
      // Never feed a model-authored copy of an old goal back as a user request.
      const {goal,...proposal}=args
      this.actions.push({call:call_id,name,args:name==='look'?{lookback:args.lookback}:proposal})
      output.push({type:'function_call',call_id,name,arguments:JSON.stringify(args)})
    }else output.push({type:'message',content:[{text:content}]})
    return {id:'ds_'+randomUUID(),status:'completed',output,usage:result.usage}
  }
}
