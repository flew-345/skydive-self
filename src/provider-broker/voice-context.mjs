import {VoiceInterruption} from './voice-interruption.mjs'

// This helper has no actor, desktop hooks, command vocabulary or execution
// authority. It only fills a provenance gap when the live actor omitted answer.
const pending=new WeakSet()
export async function recallEdit(memory,entry,blocks,options){
  if(!options || !blocks?.length || !memory.active || pending.has(memory)){
    memory.supplement(entry,'')
    return
  }
  let probe
  const abort=()=>probe?.close()
  pending.add(memory)
  try{
    probe=new VoiceInterruption({...options,summary:'supplement'})
    memory.signal.addEventListener('abort',abort,{once:true})
    for(const pcm of blocks)probe.audio(pcm)
    probe.finish()
    const result=await probe.result
    const text=result.summary?.trim()
    memory.supplement(entry,text&&!/^(unknown|无|没有)[。.!！]?$/i.test(text)?text:'')
  }catch{memory.supplement(entry,'')}
  finally{
    pending.delete(memory)
    memory.signal.removeEventListener('abort',abort)
    abort()
  }
}

// Ephemeral original utterance, scoped to a live actor. Never copied to TaskManager or a log.
// Only used when a separate model or a new socket needs the original request.
export class VoiceContext {
  blocks=[]
  size=0
  capture(pcm){
    if(this.overflow)return
    this.size+=pcm.length
    if(this.size>32000*60){
      this.blocks=[]
      this.overflow=true
    }else this.blocks.push(Buffer.from(pcm))
  }
  async recall(options){
    if(this.request)return this.request
    if(!this.blocks.length||!options)return ''
    const probe=this.probe=new VoiceInterruption({...options,summary:true})
    for(const pcm of this.blocks)probe.audio(pcm)
    probe.finish()
    this.blocks=[]
    return this.request=probe.result.then(r=>r.summary||'')
  }
  clear(){
    this.probe?.close()
    this.blocks=[]
    this.request=null
  }
}
