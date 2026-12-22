import { createRequire } from 'node:module'

// UIA's desktop tree can omit owned popups, menus and notification overflow.
// Enumerate visible HWNDs in Z order and use UIA only for requested details.
let api
function init(){
  const koffi=createRequire(import.meta.url)('koffi')
  const user=koffi.load('user32.dll')
  return {
    top:user.func('uintptr_t GetTopWindow(uintptr_t)'),
    next:user.func('uintptr_t GetWindow(uintptr_t, uint32_t)'),
    visible:user.func('int IsWindowVisible(uintptr_t)'),
    rect:user.func('int GetWindowRect(uintptr_t, void *)'),
    pid:user.func('uint32_t GetWindowThreadProcessId(uintptr_t, void *)'),
    title:user.func('int GetWindowTextW(uintptr_t, void *, int)'),
    kind:user.func('int GetClassNameW(uintptr_t, void *, int)'),
    dwm:koffi.load('dwmapi.dll').func('int DwmGetWindowAttribute(uintptr_t, uint32_t, void *, uint32_t)')
  }
}
export function surfaces(){
  if(process.platform!=='win32')return null
  api??=init()
  const seen=new Set(), list=[], r=Buffer.alloc(16), num=Buffer.alloc(4), buf=Buffer.alloc(512)
  const text=(fn,h)=>buf.toString('utf16le',0,2*fn(h,buf,256))
  let h=api.top(0)
  for(;h && list.length<80 && seen.size<1500 && !seen.has(h);h=api.next(h,2)){
    seen.add(h)
    if(!api.visible(h) || !api.rect(h,r) || (!api.dwm(h,14,num,4)&&num.readUInt32LE()))continue
    const x=r.readInt32LE(), y=r.readInt32LE(4), w=r.readInt32LE(8)-x, height=r.readInt32LE(12)-y
    if(w<2||height<2||!api.pid(h,num))continue
    const pid=num.readUInt32LE(), className=text(api.kind,h)
    const type=/TrayWnd|NotifyIconOverflow|TopLevelWindowForOverflow/.test(className)?'Tray':
      className==='#32768'?'Menu':className==='#32770'?'Dialog':api.next(h,4)?'Popup':'Window'
    list.push({handle:String(h),pid,type,className,title:pid===process.pid?'':text(api.title,h),x,y,w,h:height})
  }
  return {ok:true,surfaces:list,truncated:!!h}
}
