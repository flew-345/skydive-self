import fs from 'node:fs'
const rows=process.argv.slice(2).flatMap(file=>fs.readFileSync(file,'utf8').split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s)))
const summary=[]
function median(a){
  const sorted=a.filter(Number.isFinite).sort((x,y)=>x-y)
  const k=sorted.length>>1
  return sorted.length?(sorted[k]+sorted[(sorted.length-1)>>1])/2:null
}
const groups=new Map()
for(const r of rows){
  const audio=r.fast?'fast':r.preRollMs?'lead'+r.preRollMs:'original'
  const group=[r.batch??'run',r.mode??'api',r.version,r.model??'unspecified',audio]
  const key=JSON.stringify(group)
  if(!groups.has(key))groups.set(key,{group,all:[]})
  groups.get(key).all.push(r)
}
for(const {group:[batch,mode,version,model,audio],all} of groups.values()){
    const valid=all.filter(r=>mode!=='api'||r.commits>0)
    const long=all.filter(r=>['route','form','wizard','extended'].includes(r.id))
    const total=f=>valid.reduce((n,r)=>n+r[f],0)
    const ratio=list=>list.filter(r=>r.ok).length+'/'+list.length
    summary.push({batch,mode,version,model,audio,noCommit:all.length-valid.length,success:ratio(all),long:ratio(long),
      longAnswered:long.filter(r=>r.ok&&r.status==='reply').length+'/'+long.length,
      falseDone:valid.filter(r=>r.ok===false&&r.status==='reply').length,
      answered:valid.filter(r=>r.ok&&r.status==='reply').length,hits:total('hits'),clicks:total('clicks'),
      rawProposals:valid.reduce((n,r)=>n+(Number.isFinite(r.rawClicks)?r.rawClicks:0),0),
      rawProposalHits:valid.reduce((n,r)=>n+(Number.isFinite(r.rawHits)?r.rawHits:0),0),
      moveRawOnTarget:all.filter(r=>r.rawAtMove==='on-target').length,
      moveRawOffTarget:all.filter(r=>r.rawAtMove==='off-target').length,
      localMedian:median(valid.flatMap(r=>r.localMs??[])),
      firstMs:median(valid.map(r=>r.first)),endMs:median(valid.filter(r=>r.ok&&r.status==='reply').map(r=>r.ms))})
}
console.table(summary)
