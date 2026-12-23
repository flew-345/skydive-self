const valid=s=>typeof s==='string' && !!s.trim() && s.length<=160
// Lives on TaskProgress, survives socket rotation. Never put a frame in this object.
export class WorkState {
  criteria=[]
  boundary=''
  checks=[]
  inputFocus=''
  allowsInput(proof,action){
    if(this.inputFocus==='address')return action.name==='type' && /^(?:https:\/\/)?(?:[\w-]+\.)+[a-z]{2,}\/?$/i.test(action.text)
    if(this.inputFocus==='home')return action.key==='ENTER'
    return valid(proof) && proof.includes(this.boundary) && proof.trim().length>=this.boundary.length+4
  }
  dispatched(action){
    if(action.name==='wait'||action.name==='move')return
    this.inputFocus=action.key==='CTRL+L'?'address':
      this.inputFocus==='address' && action.name==='type'?'home':''
  }
  define(criteria,boundary=''){
    if(this.criteria.length || !Array.isArray(criteria) || !criteria.length || criteria.length>10 ||
       criteria.some(c=>!valid(c?.goal)||!valid(c?.check)) ||
       new Set(criteria.map(c=>c.goal.trim())).size!==criteria.length ||
       (boundary!=='' && !valid(boundary)))throw Error('format')
    this.criteria=criteria.map(({goal,check},i)=>({id:i+1,goal:goal.trim(),check:check.trim()}))
    this.boundary=boundary.trim()
  }
  evaluate(rows,review=false){
    if(!Array.isArray(rows)||!rows.length||rows.length>this.criteria.length ||
       (review && rows.length!==this.criteria.length))return null
    const unique=new Set()
    const clean=[]
    for(const row of rows){
      const {id,state,evidence}=row??{}
      if(!Number.isInteger(id)||id<1||id>this.criteria.length||unique.has(id)||
         !['met','missing','unknown'].includes(state)||!valid(evidence)||evidence.trim().length<4||
         /^(?:已经?|任务|操作)?(?:完成|满足|成功|点击|执行|达标)[。！!]*$/.test(evidence.trim()))return null
      unique.add(id)
      clean.push({id,state,evidence:evidence.trim(),at:this.observation})
    }
    return clean
  }
  update(rows){
    this.checks=this.checks.filter(c=>!rows.some(r=>r.id===c.id)).concat(rows)
  }
  get satisfied(){
    return this.criteria.length>0 && this.checks.length===this.criteria.length &&
      this.checks.every(c=>c.state==='met')
  }
  get pending(){
    return this.criteria.filter(c=>!this.checks.some(r=>r.id===c.id && r.state==='met')).map(c=>c.goal)
  }
  stageIssue=null
  revision=0
  phases=[]
  index=0
  confirmed=[]
  observation=0
  lastConfirmed=-1
  expected=''
  result='unknown'
  changes=[]
  install(steps){
    this.stageIssue=null
    const list=steps.filter(s=>typeof s==='string' && s.trim()).slice(0,6)
    this.phases=list.map(s=>s.trim().slice(0,80))
    this.index=0
    this.revision++
    this.lastConfirmed=-1
  }
  supplement(text){
    this.stageIssue=null
    this.criteria=[]
    this.checks=[]
    this.boundary=''
    this.inputFocus=''
    this.confirmed=[]
    this.changes.push(text.slice(0,160))
    this.phases=[]
    this.index=0
    this.revision++
    this.expected=''
    this.result='unknown'
  }
  observe(expected,result){
    this.observation++
    this.expected=expected||''
    this.result=result
  }
  get current(){return this.phases[this.index]}
  reportIssue(stage,proof){
    if(!this.current)return 'no_stage'
    if(!Number.isInteger(stage)||stage<1||stage>6)return 'invalid_number'
    if(stage!==this.index+1)return stage>this.index+1?'ahead':'behind'
    if(this.lastConfirmed===this.observation)return 'same_observation'
    if(typeof proof!=='string'||!proof.trim())return 'missing_proof'
    if(proof.trim().length<4||proof.length>160)return 'proof_length'
    if(/^(?:已完成|操作成功|任务完成|已经完成|已点击|已执行)[。！!]*$/.test(proof.trim()))return 'generic_proof'
    return ''
  }
  report(stage,proof){
    const reason=this.reportIssue(stage,proof)
    if(reason){
      const prev=this.stageIssue
      this.stageIssue={reason,expectedStage:this.index+1,
        reportedStage:Number.isInteger(stage)&&stage>=1&&stage<=6?stage:0,
        observation:this.observation,count:!prev?1:prev.count+Number(prev.observation!==this.observation)}
      return false
    }
    this.stageIssue=null
    this.confirmed.push({step:this.current,proof:proof.trim()})
    this.confirmed=this.confirmed.slice(-6)
    this.index++
    this.lastConfirmed=this.observation
    return true
  }
  view(){
    return {...(this.stageIssue?{stageIssue:this.stageIssue}:{}),criteria:this.criteria,boundary:this.boundary,checks:this.checks,observation:this.observation,revision:this.revision,stage:this.current?this.index+1:null,current:this.current,
      remaining:this.phases.slice(this.index+1),confirmed:this.confirmed.slice(-3),
      changes:this.changes.slice(-3),expected:this.expected,visualChange:this.result}
  }
}

// Compare local 160x90 samples. Ignore small motion such as a blinking caret.
export function changedFraction(before,after,point){
  const a=before?.sample,b=after?.sample
  if(!a || !b || a.length!==b.length || !a.length)return 0
  let diff=0,n=0
  for(let i=0;i<a.length;i+=4){
    if(point && (Math.abs(i/4%160-point.x*.159)>5 || Math.abs(Math.floor(i/640)-point.y*.089)>4))continue
    n++
    if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>95)diff++
  }
  return diff/Math.max(1,n)
}
export function sampleDelay(previous,current,phase){
  if(!previous || previous.foreground!==current.foreground)return 220
  const delta=changedFraction(previous,current)
  if(delta>.03)return 250
  if(delta>.002 || phase==='acting')return 500
  return 1600
}
export function staleTarget(before,after,action){
  if(!after || !before || !(after.time>before.time))return ''
  if(after.id!==before.id || after.foreground!==before.foreground)return 'focus'
  if(changedFraction(before,after)>.22)return 'scene'
  if(['drag','click'].includes(action.name) && changedFraction(before,after,action)>.42)return 'target'
  return ''
}
