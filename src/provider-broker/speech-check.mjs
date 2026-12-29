import { WebSocket } from 'ws'
import { classifySpeech } from '../agent/speech-intent.mjs'

// Separate, audio-only transcription. No screens, tools or response.create.
// The main realtime connection is never reused for tentative interruptions.
export class SpeechCheck {
  constructor({endpoint,key,goal,log,Socket=WebSocket,timeout=9000,afterSpeech=3200,maxBlocks=65,context='',troubled=false}) {
    this.log=log
    this.goal=goal
    this.context=context||goal
    this.troubled=!!troubled
    this.started=Date.now()
    this.afterSpeech=afterSpeech
    this.maxBlocks=Math.max(2,maxBlocks)
    this.chunks=[]
    this.level=0
    this.samples=0
    this.blocks=0
    this.result=new Promise(resolve=>{this.resolve=resolve})
    this.timer=setTimeout(()=>this.settle('deadline'),timeout)
    log('probe_start')
    try{
      const ws=this.ws=new Socket(endpoint,{headers:{Authorization:'Bearer '+key},handshakeTimeout:4000,perMessageDeflate:false,maxPayload:1048576})
      ws.on('error',()=>this.settle('transport'))
      ws.on('close',()=>this.settle('closed'))
      ws.on('unexpected-response',(_,res)=>{res.resume();this.settle('rejected')})
      ws.on('message',raw=>{
        if(this.done)return
        try{
          const e=JSON.parse(raw.toString())
          if(e.type==='session.created') this.send('session.update',{session:{
            modalities:['text'],turn_detection:null,input_audio_transcription:{model:'qwen3-asr-flash-realtime'},
            audio:{input:{format:{type:'pcm',sample_rate:16000}}}
          }})
          else if(e.type==='session.updated'){this.ready=true;this.flush()}
          else if(e.type==='conversation.item.input_audio_transcription.completed' && this.committed)
            this.settle('transcript',typeof e.transcript==='string'?e.transcript:'')
          else if(e.type==='error'||e.type?.endsWith('.failed')||(!e.type && e.code))this.settle('service')
        }catch{this.settle('invalid')}
      })
    }catch{this.settle('connect')}
  }
  send(type,fields={}){
    if(!this.done)this.ws.send(JSON.stringify({type,...fields}))
  }
  audio(data){
    if(this.done||this.finished)return
    const b=Buffer.from(data)
    for(let i=0;i+1<b.length;i+=2){const n=b.readInt16LE(i)/32768;this.level+=n*n;this.samples++}
    this.chunks.push(b)
    this.blocks++
    this.flush()
    if(this.blocks>=this.maxBlocks)this.finish()
  }
  flush(){
    if(!this.ready||this.done||this.committed)return
    try{
      for(const b of this.chunks)this.send('input_audio_buffer.append',{audio:b.toString('base64')})
      this.chunks=[]
      if(this.finished && this.blocks){
        this.committed=true
        this.send('input_audio_buffer.commit')
      }
    }catch{this.settle('transport')}
  }
  finish(){
    if(this.done||this.finished)return
    this.finished=true
    this.wait=setTimeout(()=>this.settle('no_transcript'),this.afterSpeech)
    this.flush()
  }
  settle(reason,text=''){
    if(this.done)return
    this.done=true
    clearTimeout(this.timer)
    clearTimeout(this.wait)
    this.chunks=[]
    this.ws?.terminate()
    let result=reason==='transcript'?classifySpeech(text,this.goal,{context:this.context,troubled:this.troubled}):{decision:'pause',reason}
    const extra=text.trim().match(/^(?:你好[，, ]*)?(?:小助手|电脑助手|语音助手)[，, ]*(补充一下|补充条件|补充|我记得是|我说的是|我要的是|限定为)[，,：: ]*(.{1,120})$/u)
    const correction=/^(?:我记得是|我说的是|我要的是)$/.test(extra?.[1]??'')
    if(reason==='transcript' && extra && (correction ||
      !/暂停|停止|别动|别点|不要|停下|取消|等一下|切换|打开|执行|支付|发送|删除|购买|授权|运行|提交|命令|脚本|https?:|密码|密钥|验证码/.test(text)))
      result={decision:'supplement',reason:'addressed',correction,
        detail:(correction?'用户纠正：':'')+extra[2]}
    if(reason==='discarded')result.decision='ignore'
    this.log('probe_end',{reason,ms:Date.now()-this.started,audioMs:this.blocks*100,
      rms:Math.round(Math.sqrt(this.level/Math.max(1,this.samples))*10000),hasText:!!text.trim()})
    this.log('intent_decision',{intent:result.decision,reason:result.reason,label:result.label,margin:result.margin,related:result.related})
    if(reason==='transcript' && result.decision!=='ignore' && text.trim())result.transcript=text.trim()
    this.resolve(result)
  }
  close(){this.settle('discarded')}
}

// Keep the quick stop path. Only request a longer transcript when the prefix
// sounds relevant and the user is still talking. Never concatenate partial ASRs.
export class Interruption {
  chunks=[]
  finished=false
  closed=false
  constructor(options,create=opts=>new SpeechCheck(opts)){
    const make=(strategy,maxBlocks)=>create({...options,maxBlocks,
      log:(event,data)=>options.log?.(event,{...data,strategy})})
    this.voice=[]
    this.prefix=make('prefix',16)
    this.result=this.prefix.result.then(async first=>{
      if(this.closed)return {decision:'ignore'}
      if(!['candidate','supplement'].includes(first.decision) ||
         this.chunks.length<16 || (this.finished && this.chunks.length===16))return first
      this.awaitingEdit=first.decision==='supplement'
      const full=this.full=make('full',65)
      for(const chunk of this.chunks)full.audio(chunk)
      this.chunks=[]
      if(this.finished)full.finish()
      const result=await full.result
      if(this.closed)return {decision:'ignore'}
      const norm=s=>(s??'').normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?]/gu,'')
      const short=norm(first.transcript),long=norm(result.transcript)
      const changed=!!short && !long.startsWith(short)
      options.log?.('probe_compare',{changed,draftLength:short.length,finalLength:long.length,
        reason:!long?'empty':changed?'revised':'extended'})
      // A short prefix cannot override a longer phrase classified as background.
      // Keep disputed edits tentative, but never postpone a stop or cancel.
      if(result.decision==='supplement' && changed)
        return {...result,decision:'candidate',detail:result.transcript,reason:'revised'}
      if(result.decision==='ignore' && result.reason==='empty' && this.awaitingEdit)
        return {...first,decision:'candidate',detail:first.transcript,reason:'partial'}
      return result
    }).finally(()=>{this.closed=true;this.chunks=[]})
  }
  audio(chunk){
    if(this.closed || this.finished)return
    if(this.voice.length<65)this.voice.push(Buffer.from(chunk))
    if(this.full)return this.full.audio(chunk)
    if(this.chunks.length<65)this.chunks.push(Buffer.from(chunk))
    this.prefix.audio(chunk)
  }
  finish(){
    this.finished=true
    this.prefix.finish()
    this.full?.finish()
  }
  takeVoice(){return this.voice.splice(0)}
  close(){
    this.voice=[]
    this.closed=true
    this.chunks=[]
    this.prefix.close()
    this.full?.close()
  }
}
