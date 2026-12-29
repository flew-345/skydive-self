import {changedFraction} from '../agent/work-state.mjs'

// Choose the next observation, not an action. Never claim that a quiet
// thumbnail proves success, or that a moving patch proves a page navigation.
export function watchResponse(action){
  return action?.name==='click'||action?.name==='scroll'||
    (action?.name==='key'&&action.key==='ENTER')
}

// A mostly empty intermediate page can remain still while content downloads.
// Compare edge density with the old screen. Only influences the wait budget.
function edges(a){
  let count=0
  for(let i=4;i<a.length;i+=4){
    if(i%640===0)continue
    if(Math.abs(a[i]-a[i-4])+Math.abs(a[i+1]-a[i-3])+Math.abs(a[i+2]-a[i-2])>90)count++
  }
  return count
}
function sampleOf({id,foreground,sample}){return {id,foreground,sample}}

export class FeedbackWindow {
  constructor(before,action){
    this.base=this.prev=this.anchor=sampleOf(before)
    this.scroll=action.name==='scroll'
    this.edgeCount=edges(before.sample)
    this.lastChange=0
    this.peak=0
    this.steady=0
    this.responded=false
    this.limit=this.scroll?640:1150
  }
  inspect(frame,elapsed){
    if(frame.id!==this.base.id||frame.sample?.length!==this.base.sample.length)return 'surface_change'
    const next=sampleOf(frame)
    const step=changedFraction(this.prev,next)
    const total=changedFraction(this.base,next)
    this.peak=Math.max(this.peak,total)
    const switched=this.prev.foreground!==next.foreground
    this.prev=next
    // Track cumulative movement too, so a series of tiny redraws can matter.
    if(switched||step>=.006||changedFraction(this.anchor,next)>=.012){
      this.anchor=next
      this.lastChange=elapsed
      this.steady=0
    }else this.steady++
    const sparse=this.edgeCount>=200 && edges(next.sample)<this.edgeCount*.35
    // Give a late first redraw its own short settling interval. Cap
    // observation even when a site keeps animating.
    if(switched||total>=.012){
      if(!this.responded&&!this.scroll)this.limit=Math.min(1500,Math.max(this.limit,elapsed+280))
      this.responded=true
    }
    if(elapsed>=this.limit)return sparse?'sparse':this.steady<2?'moving':'budget'
    if(sparse||this.steady<2||elapsed-this.lastChange<(this.scroll?130:210))return
    // A hover tint or caret flicker alone must not end a click observation.
    const min=this.scroll?180:this.responded?340:1050
    if(elapsed>=min)return this.responded?'settled':'little_change'
  }
}
