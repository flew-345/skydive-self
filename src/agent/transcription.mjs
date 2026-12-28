// An ASR preview is a hypothesis, never a new command. Keep only a
// repeatedly observed prefix, not a succession of unconfirmed partials.
const compact=s=>s.normalize('NFKC').toLowerCase().replace(/[\s，。！？、,.!?]/gu,'')
export class TranscriptTrace {
  last=''
  stable=''
  updates=0
  preview(text){
    this.updates++
    const next=text.trim().slice(0,1200)
    let n=0
    while(n<next.length && next[n]===this.last[n])n++
    if(n>=4 && (n>=this.stable.length || !this.stable.startsWith(next.slice(0,n))))
      this.stable=next.slice(0,n)
    this.last=next
  }
  finish(text){
    const final=compact(text),last=compact(this.last),stable=compact(this.stable)
    const changed=!!last && !final.startsWith(last)
    // Do not treat normal completion, punctuation or unrelated chatter as a correction.
    const conflict=!!final && stable.length>=4 && !final.startsWith(stable) &&
      stable.length>=final.length*.55 && stable.slice(0,2)===final.slice(0,2)
    return {alternative:conflict?this.stable:undefined,
      stats:{updates:this.updates,draftLength:last.length,finalLength:final.length,stable:stable.length,
        changed:changed||conflict,reason:!final?'empty':conflict?'conflict':changed?'revised':last?'consistent':'final_only'}}
  }
}
