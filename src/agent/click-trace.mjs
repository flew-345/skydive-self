import {inputDescription} from './diagnostics.mjs'
// Input consists only of the event logger's sanitized records.
const n=x=>Number.isFinite(x)?String(+x.toFixed(2)):'—'
const pos=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)?'('+n(x)+', '+n(y)+')':'未记录'
const origin={'track-visual':'轨道视觉',slider:'UIA 滑块',model:'模型',coordinates:'原坐标',
  label:'UIA 文字',nearby:'UIA 邻近控件','unique-label':'UIA 唯一文字',icon:'图标分类器',cv:'OpenCV',
  unavailable:'不可用',empty:'无控件',none:'无候选',tie:'候选存在歧义'}
const name=s=>origin[s]??s??'未知'
const effect=s=>s==='changed'?'有变化':s==='unchanged'?'无明显变化':'未知'
export function describeClick(rows){
  const a=rows[0]
  const lines=['点击过程  '+a.time+'  UTC','启动 '+a.run+'  连接 '+a.turn+'  点击 '+a.clickId+'  任务 '+(a.job??'未编号'),
    '坐标采用桌面逻辑像素，模型原始坐标范围为 0–1000。时间从本次定位开始计算。','']
  const point=r=>Number.isFinite(r.pointX)&&Number.isFinite(r.pointY)?
    pos(a.originX+Math.round((a.width-1)*r.pointX/1000),a.originY+Math.round((a.height-1)*r.pointY/1000)):'未提供'
  let sent=false,aborted=false
  for(const r of rows){
    const add=text=>lines.push('+'+n(r.elapsed)+' ms  '+text)
    switch(r.event){
      case 'vision_start':add('模型参考帧 #'+n(r.frameId)+'，坐标 '+pos(r.modelX,r.modelY)+' → 桌面 '+pos(r.sourceX,r.sourceY)+'，缩放 '+n(r.scale*100)+'%'+
        (Number.isFinite(r.visualAgeMs)?'，开始定位时画面估计已有 '+n(r.visualAgeMs)+' ms':''));break
      case 'uia_tree':add('UIA 获取 '+r.nodes+' 个节点，状态 '+r.reason);break
      case 'uia_candidates':add('UIA 候选 '+r.count+(r.inside==null?'':'，包含原点 '+r.inside));break
      case 'uia_result':add('UIA 返回 '+name(r.kind)+' '+point(r)+'，耗时 '+r.ms+' ms');break
      case 'icon_skip':add('图标分类跳过，原因 '+r.reason);break
      case 'icon_inference':add('图标分类实际推理 '+r.count+' 次'+(r.label?'，最高分 '+r.label+' '+n(r.score):''));break
      case 'icon_probe':add('图标预期 '+r.kind+'，结果 '+r.reason+(r.retry?'，同目标重试':'')+
        (r.distance?'，相距 '+r.distance.toFixed(1)+' 逻辑像素':'')+(r.shapeScore!=null?'，原比例复核得分 '+r.shapeScore.toFixed(3):'')+(r.refined?'，进入扩展候选':'')+'，耗时 '+r.ms+' ms');break
      case 'cv_outline':
        if(r.geometry)add('几何淘汰 '+r.geometry+' 个，触边 '+r.clipped+'，太小 '+r.small+'，太大 '+r.large+'，宽高比 '+r.aspect+'，填充率 '+r.fill)
        if(r.distance||r.duplicate||r.contrast)add('其他淘汰，距离过远 '+r.distance+'，重复 '+r.duplicate+'，对比不足 '+r.contrast)
        add('OpenCV 轮廓 '+n(r.contours)+'，有效框 '+n(r.boxes)+'，位于内部 '+n(r.centered)+'，偏远 '+n(r.outside)+'，可纠偏 '+n(r.eligible)+'，结果 '+r.reason+'，耗时 '+r.ms+' ms');break
      case 'cv_skip':case 'vision_error':add((r.event==='cv_skip'?'OpenCV 跳过 ':'模块异常 ')+r.reason);break
      case 'cv_box':add('控件建议点 '+point(r)+'，边缘余量 '+n(r.margin)+'，'+r.reason);break
      case 'point_excluded':add(name(r.kind)+' 超出范围，距离 '+n(r.distance));break
      case 'point_candidate':{
        const support=[r.shape&&'轮廓',r.glyph&&'图标',r.labelSupport&&'UIA'].filter(Boolean)
        add('候选 '+r.rank+' '+name(r.kind)+' '+point(r)+'，基础分 '+n(r.base)+'，支持 '+(support.join('、')||'无')+'（+'+4*r.support+'），距离扣分 '+n(r.penalty)+'，总分 '+n(r.score)+'，'+r.reason)
        break
      }
      case 'point_choice':add('融合结果 '+name(r.reason)+'，共 '+r.count+' 个候选');break
      case 'vision_timeout':add(r.kind+' 未及时返回，继续使用已有候选');break
      case 'feedback_frame':
        add('反馈画面 #'+r.frameId+'，采集 '+r.captureMs+' ms，等待 '+r.ms+' ms')
        if(Number.isFinite(r.fenceMs))add('等在途采集结束 '+n(r.fenceMs)+' ms，读取 '+n(r.feedbackReads)+' 次，末次系统取屏 '+n(r.sourceMs)+' ms，缩略采样 '+n(r.sampleMs)+' ms，记忆预览 '+n(r.previewMs)+' ms')
        break
      case 'initial_result':
        add('初选 '+name(r.kind)+'，参考帧 #'+n(r.frameId)+'，帧龄 '+n(r.frameAge)+' ms，'+point(r)+'，'+r.reason)
        if(Number.isFinite(r.visualAgeMs))add('本地开始定位时画面估计已有 '+n(r.visualAgeMs)+' ms，系统取屏 '+n(r.sourceMs)+' ms，距上一帧 '+n(r.intervalMs)+' ms')
        break
      case 'rail_result':add('轨道 '+r.reason+'，纵向偏移 '+n(r.offset)+'，耗时 '+r.ms+' ms');break
      case 'input_result':add('执行检查 '+inputDescription(r));break
      case 'dispatch':sent=true;add('已派发点击 '+pos(r.finalX,r.finalY)+'，派发后光标 '+pos(r.actualX,r.actualY));break
      case 'click_aborted':aborted=true;add('未派发，原因 '+r.reason+'，当时光标 '+pos(r.actualX,r.actualY));break
      case 'cv_local_time':add('局部变化检测耗时 '+r.ms+' ms');break
      case 'ocr_time':add('文字定位耗时 '+r.ms+' ms');break
      case 'speech_block':add('检测到语音干预');break
      case 'cv_local':add('点击附近 '+effect(r.effect));break
      case 'observed':add('整体画面 '+effect(r.effect)+'。画面变化不能单独证明任务完成。');break
      case 'feedback_retry':add('输入已发出，取屏期间前台变化，只重取画面。');break
      case 'feedback_recovered':add('已取得新画面，前台'+(r.sameWindow?'与原来一致':'已变化'));break
      case 'visual_advice':add('决策期间画面变化 '+r.reason+'，准备随操作反馈回传');break
      case 'effect_window':add('决策 #'+r.frameId+' → 输入前 #'+r.beforeId+' → 反馈 #'+r.afterId+'，输入前样本年龄 '+r.preAgeMs+' ms');break
      case 'visual_context':add('附加视觉材料 '+r.kind+'，'+r.status);break
      case 'action_issued':add('主模型决定派发，第 '+r.requestId+' 项');break
      case 'authority_block':add('未派发，原因 '+(r.cause||r.reason));break
      case 'visual_refresh':case 'correction':case 'action_failed':case 'ocr_check':add(r.event+' '+r.reason);break
    }
  }
  if(!sent&&!aborted)lines.push('未记录到点击派发。')
  return lines.join('\r\n')+'\r\n'
}
