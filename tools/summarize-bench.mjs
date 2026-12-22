import fs from 'node:fs'
const rows=process.argv.slice(2).flatMap(file=>fs.readFileSync(file,'utf8').split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s)))
const summary=[]
function median(a){
  const sorted=a.filter(Number.isFinite).sort((x,y)=>x-y)
  const k=sorted.length>>1
  return sorted.length?(sorted[k]+sorted[(sorted.length-1)>>1])/2:null
}
for(const mode of new Set(rows.map(r=>r.mode??'api'))){
  for(const version of new Set(rows.map(r=>r.version))){
    const all=rows.filter(r=>(r.mode??'api')===mode && r.version===version)
    const valid=all.filter(r=>mode!=='api'||r.commits>0)
    const long=valid.filter(r=>['route','form','wizard','extended'].includes(r.id))
    const total=f=>valid.reduce((n,r)=>n+r[f],0)
    const ratio=list=>list.filter(r=>r.ok).length+'/'+list.length
    summary.push({mode,version,excluded:all.length-valid.length,success:ratio(valid),long:ratio(long),
      answered:valid.filter(r=>r.ok&&r.status==='reply').length,hits:total('hits'),clicks:total('clicks'),
      localMedian:median(valid.flatMap(r=>r.localMs??[])),
      firstMs:median(valid.map(r=>r.first)),endMs:median(valid.filter(r=>r.ok&&r.status==='reply').map(r=>r.ms))})
  }
}
console.table(summary)
