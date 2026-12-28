export function wantsDrawing(text=''){
  if(/(?:怎么画|如何画|不要画|不用画|不需要画|别画|怎么绘制|如何绘制)/.test(text))return false
  if(/^(?:请|帮我|麻烦|你)*(?:输入|键入|打字|写下|复制|翻译)/.test(text) ||
      /(?:教程|方法|教学|怎么做|怎么弄|怎么用|怎么操作)[。？?！!]*$/.test(text))return false
  const request=text.replace(/画图网站|画图软件|画画网站|画图工具|绘画网站|画图应用|画图板|画图程序|画图|画布|画笔/g,'')
  return /(?:绘制|画出|画一|画个|画幅|手绘|画条|画上|画只|画两|画几|画下|画圈|画线|画圆|画画|涂鸦|手写|描绘|作画)/.test(request) ||
    /(?:帮我|给我|请|然后|并|上|里|中|再|开始|^)(?:随便)?画[\u4e00-\u9fff]/.test(request)
}

// Actuator diagnostics. Never infer goals from clicks or tool names.
export class StrokeStats {
  strokes=0
  ink=0
  record(action,effect){
    const {name}=action
    if(name==='wait' && this.lastStroke && effect==='changed' && !this.lastStrokeVisible){
      this.lastStrokeVisible=true
      this.ink++
    }
    if(name==='move' || name==='wait')return
    this.lastStroke=name==='draw_path'
    this.lastStrokeVisible=this.lastStroke && effect==='changed'
    if(name==='draw_path'){
      this.strokes++
      if(effect==='changed')this.ink++
    }
  }
  describe(){
    return {strokes:this.strokes,visibleStrokes:this.ink}
  }
}
