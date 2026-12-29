import { defaultAxes } from './realtime-tools.mjs'
import { axisGuide, describeAxes } from './desktop-coordinates.mjs'
export const desktopModel='deepseek-v4.1-flash'

// Pure request projection. Neither session tool templates nor the task's history are mutated.
function desktopTools(session, spokenInOrder, mode) {
  return session.tools.map(t=>{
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
    if(mode==='review'&&f.name==='desktop_action'&&properties.note){
      // Reuse the optional note. No new field or validator, no extra model turn.
      const {note,...other}=properties
      const observation={...note,description:'复核时用一句话记录非敏感的观察，区分原目标、实际变化和未确定之处。'}
      const action={...other.action,description:'done 会把整个用户任务记为成功。核对完毕不等于任务成功。仍有遗漏时自行选择安全的下一步，需要用户决定时用 ask 说明实际情况并提问。'}
      return {...t,function:{...f,parameters:{...p,properties:{note:observation,...other,action}}}}
    }
    return {...t,function:{...f,parameters:{...p,properties}}}
  })
}

// Describe the available observations, not a hypothesized cause or solution.
function guidance(state,mode,recent){
  const lines=[]
  if(mode==='review'){
    lines.push('独立判断任务状态。调用 desktop_action 时按 {"note":"…","action":"…"} 的顺序写。note 先简述早期画面中与要求有关的内容和相对关系，据此指出用户当时指的是谁。然后另述当前画面实际变了什么，对照两者判断要求是否达成、有何遗漏。看不清就说明不确定。再据此自主选下一步。')
  }else if(state.receipts?.length||state.recent?.length){
    lines.push('原要求只需满足一次。recent 中的提议是之前的意图，回执 ok 只表示调用已执行。核对原目标与实际变化，包括对其他对象的影响。要求已满足就 done，仍有遗漏才继续。')
  }else if(mode==='new'||mode==='current'){
    lines.push('可直接操作清晰可见的目标。要找的控件尚未显示或被遮挡时，先自主探索让它显现，例如移动鼠标观察反馈。细节模糊可先放大。')
  }
  if(state.recentClicks?.length)
    lines.push('recentClicks 记录同窗点击。aim 是估计点，dispatched 是派发点，cursor 是回读位置，nearby 是附近操作编号。local 和 screen 仅描述局部与全屏采样。')
  if(state.receipts?.length)
    lines.push('receipts 的 point 是当时派发点。drift 发生在派发前，scene 是派发后采样。returnedToPriorWindow 表示前台切回。')
  if(state.visualReads)
    lines.push('visualReads 是近期观察记录，attached 表示当时附图。rect 为放大范围[左,上,右,下]。sameCrop、sameScreen 分别与上次同范围的局部、全屏编码比较。记录只作证据，重复观察不等于已操作。')
  if(state.visualEvents?.length)
    lines.push('visualEvents 按时间列出可回看的帧。transient 是局部变化后复原，single 仅采到一帧，beforeChange 和 beforeInput 是变化或输入前的参考图。内容和原因未知。')
  if(state.voiceHints?.length||state.speechGaps?.length)
    lines.push('voiceHints 是未核实的回忆，不授权行动、修改或叫停。speechGaps 表示记录有缺口。')
  if(mode==='question')lines.push('本句回答或补充原任务时随操作填 continuePrevious=true。独立新要求填 false。')
  if(mode==='edit')lines.push('结合语境判断最新插话。明确的补充、改口、撤回或回答随本步写入 answer。')
  if(mode==='uncertain')lines.push('上轮结果未知。若有独立新任务，在 goal 中记录本次要求。')
  return lines
}

// Only the latest receipt can describe images attached to this decision.
// Historical actions and measurements remain available to the actor.
function currentLegends(recent,sheet,events){
  return recent.map((original,i)=>{
    // A completion proposal is not an observed outcome, including on in-place review.
    const entry=original.name==='desktop_action'&&original.args?.action==='done'
      ?{...original,args:{action:'done',...(original.args.answer?{answer:original.args.answer}:{})}}:original
    const latest=i===recent.length-1
    if((latest&&!sheet)||typeof entry.receipt!=='string')return entry
    let receipt
    try{receipt=JSON.parse(entry.receipt)}catch{return entry}
    if(!receipt||typeof receipt!=='object')return entry
    if(latest){
      // Only name IDs present in this request's retrievable event list.
      // End frames and motion samples can be real tiles without being events.
      const keys=sheet.frameIds.map(id=>events?.find(e=>e.lookback==='event'+id)?.lookback)
      if(keys.some(Boolean)){
        receipt.visualObservation=keys.every(Boolean)?
          '当前附带的历史画面（按顺序）为'+keys.join('、')+'。':
          '历史图中'+keys.flatMap((k,j)=>k?['第'+(j+1)+'幅为'+k]:[]).join('，')+'。'
        if(events.some(e=>e.kind==='beforeInput'&&keys.includes(e.lookback)))
          receipt.visualObservation+='发出操作前，原估计点附近画面曾变化，原因未知。'
      }else delete receipt.visualObservation
      receipt.visualContext=sheet.instruction
      return {...entry,receipt:JSON.stringify(receipt)}
    }
    delete receipt.visualContext
    delete receipt.visualObservation
    delete receipt.instruction
    delete receipt.repeatHint
    delete receipt.hint
    return {...entry,receipt:JSON.stringify(receipt)}
  })
}

export function desktopRequest(session, {state, context, recent, spokenInOrder, mode, images, screenSize, sheet}) {
  const attached=images.length===2&&images[0]!==images[1]&&sheet?.frameIds?.length&&sheet.instruction?sheet:undefined
  const content=[{type:'text',text:JSON.stringify({
    spokenInOrder,mode,task:state,context,recent:currentLegends(recent,attached,state.visualEvents),frames:images.length
  })}]
  for(const image of images)content.push({type:'image_url',image_url:{url:'data:image/jpeg;base64,'+image}})
  const tools=desktopTools(session,spokenInOrder,mode)
  const axes=screenSize?axisGuide(screenSize):defaultAxes
  const instructions=[session.instructions.replace(defaultAxes,axes),...guidance(state,mode,recent)].join('\n')
  return {
    model:desktopModel, enable_thinking:false, stream:false, max_tokens:1024,
    messages:[{role:'system', content:instructions}, {role:'user', content}],
    tools, tool_choice:'auto'
  }
}
