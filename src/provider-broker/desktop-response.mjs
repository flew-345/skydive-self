// Only a validated proposal can enter action history. The retry boundary is
// BEFORE delivery to the actor. Never echo a provider body or fetch message.
const temporary=new Set([408,500,502,503,504])
const reasons=new Set(['stop','tool_calls','length','content_filter','insufficient_system_resource'])
export class DecisionError extends Error{
  constructor(stage,reason,retryable,extra={}){
    super(reason)
    this.fields={stage,reason,retryable,...extra}
  }
}

export async function readDecision(request,url,options,tools){
  const {signal}=options
  let response,result
  try{
    signal.throwIfAborted()
    response=await request(url,options)
    signal.throwIfAborted()
    if(!response.ok){
      const httpStatus=response.status
      throw new DecisionError('http','http_error',temporary.has(httpStatus),{httpStatus})
    }
    result=await response.json()
    signal.throwIfAborted()
  }catch(error){
    if(error instanceof DecisionError)throw error
    if(signal.aborted){
      if(signal.reason?.name==='TimeoutError')throw new DecisionError('transport','timeout',true)
      throw signal.reason
    }
    if(response&&error instanceof SyntaxError)throw new DecisionError('decode','invalid_json',true)
    throw new DecisionError('transport',response?'body_interrupted':'network_error',true)
  }
  const choice=result?.choices?.[0],msg=choice?.message
  const detail=reasons.has(choice?.finish_reason)?choice.finish_reason:'unknown'
  const fail=(reason,retryable=true)=>{
    throw new DecisionError('reply',reason,retryable,{detail,httpStatus:response.status,
      inputTokens:result?.usage?.prompt_tokens,outputTokens:result?.usage?.completion_tokens})
  }
  if(!msg||!['stop','tool_calls'].includes(detail))fail('incomplete',detail!=='content_filter')
  const calls=msg.tool_calls??[]
  if(!Array.isArray(calls))fail('invalid_call')
  if(calls.length>1)fail('multiple_calls')
  if(!calls.length){
    if(detail==='tool_calls'||typeof msg.content!=='string'||!msg.content.trim())fail('empty_response')
    return {content:msg.content,usage:result.usage}
  }
  const f=calls[0]?.function
  if(!tools.some(t=>t.function.name===f?.name)||typeof f.arguments!=='string')fail('invalid_call')
  let args
  try{args=JSON.parse(f.arguments)}catch{fail('invalid_args_json')}
  if(!args||typeof args!=='object'||Array.isArray(args))fail('invalid_args')
  return {name:f.name,args,usage:result.usage}
}
