// Keep exit independent of the microphone, task state and renderer event loop.
export const exitKey = 'Control+Shift+F11'

export function installExit({app, log, cleanup, timeoutMs=1800}) {
  let started=false, timer
  function begin(reason) {
    if(started)return false
    started=true
    log('quit_request',{reason})
    // A stuck renderer can hold up Electron's normal window-close sequence.
    timer=setTimeout(()=>{
      log('quit_timeout')
      app.exit(0)
    },timeoutMs)
    timer.unref()
    for(const [stage,fn] of Object.entries(cleanup)){
      try{fn()}catch{log('quit_cleanup_error',{stage})}
    }
    log('quit')
    return true
  }
  app.on('before-quit',()=>{ begin('system') })
  app.once('will-quit',()=>{
    clearTimeout(timer)
    log('quit_ready')
  })
  return reason=>{
    if(!begin(reason))return
    // Never destroy a WebContents on its own native mouse callback stack.
    setImmediate(()=>app.quit())
  }
}

// Observe only this window. A release by itself (e.g. after a drag) must not
// quit, nor can a rectangle from the old layout survive a resize.
export function bindPanelExit({panel,ipcMain,globalShortcut,trusted,request,log}) {
  const wc=panel.webContents
  let region, pressed=false
  function reset(){region=undefined;pressed=false}
  panel.on('hide',reset)
  panel.on('resize',reset)
  wc.on('did-start-loading',reset)
  ipcMain.on('close-region',(event,box)=>{
    if(!trusted(event))return
    reset()
    if(!box)return
    const {x,y,width,height,viewWidth,viewHeight}=box
    if(![x,y,width,height,viewWidth,viewHeight].every(Number.isFinite) ||
       width<=0||height<=0||width>64||height>64||x<0||y<0||
       x+width>viewWidth||y+height>viewHeight)return
    region=box
  })
  function inside(mouse){
    if(!region)return false
    const {x,y,width,height,viewWidth,viewHeight}=region
    const [w,h]=panel.getContentSize(), zoom=wc.getZoomFactor()
    if(Math.abs(w-viewWidth*zoom)>1||Math.abs(h-viewHeight*zoom)>1)return false
    const px=mouse.x/zoom-x,py=mouse.y/zoom-y
    return px>=0&&px<width&&py>=0&&py<height
  }
  wc.on('before-mouse-event',(_event,mouse)=>{
    if(mouse.type==='mouseLeave'){pressed=false;return}
    if(mouse.button!=='left')return
    if(mouse.type==='mouseDown'){
      pressed=inside(mouse)
      if(pressed)log('quit_press')
    }else if(mouse.type==='mouseUp'&&pressed){
      pressed=false
      if(inside(mouse))request('panel_mouse')
    }
  })
  // Standard DOM activation still covers keyboard, accessibility and touch.
  ipcMain.on('close',event=>{if(trusted(event))request('panel_click')})
  let registered=false
  try{registered=globalShortcut.register(exitKey,()=>request('shortcut'))}catch{}
  log('quit_shortcut',{status:registered?'registered':'unavailable'})
  return registered
}
