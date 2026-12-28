import {execFile} from 'node:child_process'
import {isTrack,sensitive} from './uia.mjs'

// Fixed script, JPEG via stdin only. Neither the target nor recognized text
// is interpolated into a command. No screen files or external OCR service.
const script = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
function Read-Operation($operation,[type]$resultType){
  $task=$method.MakeGenericMethod($resultType).Invoke($null,@($operation))
  $task.GetAwaiter().GetResult()
}
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if(!$engine){exit 2}
$memory=[IO.MemoryStream]::new([Convert]::FromBase64String([Console]::In.ReadToEnd()))
$stream=[System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
$decoder=Read-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Read-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result=Read-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines=foreach($line in $result.Lines){
  $words=foreach($word in $line.Words){
    $b=$word.BoundingRect
    @{text=$word.Text;x=$b.X;y=$b.Y;w=$b.Width;h=$b.Height}
  }
  @{words=@($words)}
}
[Console]::OutputEncoding=[Text.Encoding]::UTF8
@{width=$bitmap.PixelWidth;height=$bitmap.PixelHeight;lines=@($lines)} | ConvertTo-Json -Depth 6 -Compress
`
const encoded=Buffer.from(script,'utf16le').toString('base64')
const clean=s=>s.normalize('NFKC').replace(/\s/g,'').toLowerCase()
export function uniqueTextPoint({width,height,lines},target){
  const label=clean(target)
  if(label.length<2 || label.length>60 || sensitive.test(label) || !(width>0 && height>0))return null
  let point=null
  for(const {words} of lines){
    if(clean(words.map(w=>w.text).join(''))!==label)continue
    if(point || !words.length)return null
    const left=Math.min(...words.map(w=>w.x)),right=Math.max(...words.map(w=>w.x+w.w))
    const top=Math.min(...words.map(w=>w.y)),bottom=Math.max(...words.map(w=>w.y+w.h))
    if(!(left>=0 && top>=0 && right<=width && bottom<=height && right>left && bottom>top))return null
    point={x:Math.round((left+right)*500/width),y:Math.round((top+bottom)*500/height)}
  }
  return point
}
export async function locateText(action,frame,log=()=>{}){
  const {target}=action
  if(typeof target!=='string' || target.length>120 || sensitive.test(target) || isTrack(action) ||
     action.button==='right' || action.count===2){log('ocr_check',{reason:'filtered'});return null}
  return new Promise(resolve=>{
    const proc=execFile('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',encoded],
      {windowsHide:true,timeout:3500,maxBuffer:512*1024},(err,out)=>{
        if(err){log('ocr_check',{reason:err.killed?'timeout':'error'});return resolve(null)}
        try{
          const data=JSON.parse(out.replace(/^\uFEFF/,''))
          const count=data.lines.filter(({words})=>clean(words.map(w=>w.text).join(''))===clean(target)).length
          const result=uniqueTextPoint(data,target)
          log('ocr_check',{count,reason:result?'unique':count>1?'ambiguous':count?'filtered':'missing'})
          resolve(result)
        }catch{log('ocr_check',{reason:'invalid'});resolve(null)}
      })
    proc.stdin.on('error',()=>resolve(null))
    proc.stdin.end(frame.image)
  })
}
