// One pending discussion per live activity. The same question can be awaited while
// its speculative answer is in flight. A new observation or revision invalidates reuse.
export class Discussions {
  async ask(actor,question,background=false){
    const job=actor.job,work=job.task.work
    const epoch=job.task.epoch,version=work.revision,at=work.observation
    const key=JSON.stringify([epoch,version,at,question,work.notes.at(-1)])
    const previous=this.latest
    if(previous?.key===key){
      actor.log('advisor_reuse',{observation:work.observation})
      const advice=await previous.promise
      if(advice&&!background&&actor.job===job&&job.task.epoch===epoch&&work.revision===version&&work.observation===at&&actor.phase!=='closed'&&actor.phase!=='ready'){
        if(job.task.mail?.discussion===previous.discussion)job.task.mail=null
        job.task.advice={...advice,at:work.observation,version:work.revision,discussion:previous.discussion,stage:'help'}
      }
      return advice
    }
    const entry={key}
    this.latest=entry
    entry.promise=actor.advise(background?'think':'help',actor.frame,question)
    entry.discussion=job.task.planCalls
    const result=await entry.promise
    if(!result&&this.latest===entry)this.latest=null
    return result
  }
}
