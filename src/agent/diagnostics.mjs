const errors=new Map([
  ['User takeover','cursor_drift'],['Control panel','panel_overlap'],['Control panel moved','panel_moved'],['Other display','other_display'],
  ['Stale target','stale_target'],['Uncertain target','uncertain_target'],['Speech interruption','speech_interrupt'],
  ['没有可操作的前台窗口','no_foreground'],['前台窗口已切换，操作已停止','driver_focus'],
  ['Windows 未接受输入，动作已取消','input_rejected'],['Windows 未接受鼠标移动','move_rejected'],
  ['鼠标松开失败','release_failed'],['不支持这个按键组合','unsupported_key'],
  ['Outside screen','outside_screen'],['Invalid stroke','invalid_stroke'],['Empty stroke','invalid_stroke'],
  ['Stroke interrupted','stroke_interrupted'],['Unsupported action','unsupported_action'],
  ['Focus changed','capture_focus'],['No frame','capture_empty'],['Frame too large','capture_size']
])
export function faultCode(error){
  return errors.get(error?.message)??(error?.name==='AbortError'?'aborted':'unknown_error')
}
const reasons={
  sensitive_control:'需要用户本人操作',
  auth:'模型鉴权或权限异常',parameter:'接口参数错误',arrears:'模型账户欠费',invalid_stroke:'无效轨迹',stroke_interrupted:'绘制过程被打断',unsupported_action:'不支持的操作',
  panel_overlap:'目标或路径进入悬浮条范围',panel_focus:'悬浮条取得焦点',panel_moved:'操作中悬浮条位置变化',
  scale_changed:'屏幕缩放变化',bounds_changed:'屏幕范围变化',display_changed:'主显示器变化',other_display:'窗口位于其他屏幕',
  frame_expired:'参考画面超过 20 秒',focus_changed:'前台窗口和参考画面不一致',no_foreground:'没有前台窗口',
  driver_focus:'输入前驱动发现窗口变化',input_rejected:'Windows 未完整接收输入',move_rejected:'Windows 未接受鼠标移动',
  release_failed:'鼠标松开失败',unsupported_key:'按键组合不支持',cursor_drift:'光标偏离预定位置',
  no_point:'定位复核未返回位置',outside_screen:'位置超出屏幕',uncertain_target:'目标位置未确认',
  speech_interrupt:'语音打断',speech_pause:'语音触发暂停',speech_cancel:'语音取消',speech_check:'插话判断未完成',
  voice_handoff:'语音修改无法接续',speech_early:'语音提前结束',transcript_missing:'缺少转写',
  capture_empty:'未取得画面',capture_size:'截图压缩后仍过大',capture_focus:'截图期间切换窗口',
  capture_failed:'获取画面失败',unknown_error:'尚未分类的异常',aborted:'操作被取消',
  retry_limit:'纠错后仍未恢复',tool_invalid:'工具请求异常',session_limit:'会话轮换缺少目标信息',
  timeout:'响应等待超时',connection_lost:'实时连接中断',provider_error:'模型服务返回错误',provider_http:'模型连接请求失败',
  provider_payload:'模型消息处理异常',provider_incomplete:'模型回答中断',quota:'额度或请求频率限制',
  reconnect_failed:'重连失败',vad:'语音模式切换失败',launch_failed:'应用启动未确认',
  launch_limit:'单次启动数量超限',launch_focus:'应用启动时窗口变化',launch_missing:'未找到应用',
  model_ask:'主模型提出问题',result_unclear:'结果尚未确认',no_progress:'未取得新进展',no_action:'主模型未给出下一步操作',
  voice_unclear:'需要确认语音要求',no_summary:'无法恢复语音目标',missing_goal:'未确定任务目标',wrong_context:'未能关联对话',
  previous_uncertain:'上次操作结果不确定',pending_input:'上次输入仍待核实',focus:'窗口或屏幕变化',resume_blocked:'当前无法恢复任务',
  escape:'按下 Escape',mic_button:'麦克风按钮停止',device:'麦克风异常',power:'锁屏或休眠',display:'显示器变化',
  pause_button:'点击暂停按钮',manual:'手动停止',interrupt:'新输入打断',user_pause:'用户要求暂停',user_cancel:'用户取消'
}
export const reasonName=code=>reasons[code]||code||'未记录'
const phases={prepare:'准备',glide:'移动鼠标',refine:'悬停复核',precommit:'点击前检查',final_move:'最终移动',press:'按下鼠标',keyboard:'键盘输入',drag:'拖动',scroll:'滚动',complete:'执行结束',settling:'操作后等待'}
const delivery={not_sent:'主动作未派发',attempted:'已尝试，是否送达不确定',partial:'部分派发',sent:'已派发，不代表目标达成'}
export function inputDescription(r){
  const parts=[phases[r.inputPhase]||r.inputPhase,delivery[r.delivery]]
  if(r.committed)parts.push('最终确定前 '+r.prepareMs+' ms，确定至派发 '+r.sendMs+' ms')
  if(r.reason)parts.push(reasonName(r.reason))
  if(r.startX!==undefined)parts.push('移动起点 ('+r.startX+', '+r.startY+')')
  if(r.cursorReread)parts.push('首次读到上一个移动点 ('+r.echoX+', '+r.echoY+')，预期 ('+r.expectedX+', '+r.expectedY+')，'+
    (r.recheckX===undefined?'复读中断':'复读 ('+r.recheckX+', '+r.recheckY+') '+(r.cursorCaughtUp?'已对齐':'不一致，停止')))
  if(r.cursorDX!==undefined)parts.push('预期 ('+r.plannedX+', '+r.plannedY+')，实测 ('+r.actualX+', '+r.actualY+')，偏差 ('+r.cursorDX+', '+r.cursorDY+')')
  if(r.sameWindow!==undefined)parts.push('前台一致 '+(r.sameWindow?'是':'否'))
  if(r.frameAge!==undefined)parts.push('画面年龄 '+r.frameAge+' ms')
  if(r.scale!==undefined)parts.push('缩放 '+r.scale+' → '+(r.liveScale??'未知'))
  if(r.panelX!==undefined)parts.push('检查点 ('+r.checkedX+', '+r.checkedY+')，悬浮条左上 ('+r.panelX+', '+r.panelY+')，宽高 '+r.panelW+' × '+r.panelH+'，'+(r.panelHit===undefined?'无法确定':r.panelHit?'在范围内':'在范围外'))
  if(r.packetsRequested!==undefined)parts.push('系统接收输入包 '+r.packetsSent+'/'+r.packetsRequested)
  return parts.filter(Boolean).join('，')
}
function requestDescription(r){
  if(!r.request)return ''
  const source={voice:'原声',revision:'追加原声',history:'历史原声',silence:'静音',none:'无音频'}[r.audioSource]
  return [r.matched===false?'最近发送（未确认关联）':r.matched?'已关联':'',r.request,'#'+r.requestId,
    source,r.audioMs+' ms',r.images+' 张图',r.elapsed!=null?'发送后 '+r.elapsed+' ms':''].filter(Boolean).join(' ')
}
const events={voice_routing:'后台判断语音相关性',voice_queued:'原声等待主会话',voice_handoff:'交给主会话听取',review_returned:'将事实交还主模型判断',region_comparison:'对照历史与当前局部外观',speech_pending_at_end:'正在听取结束前已开始的插话',visual_context:'准备补图',context_appended:'已附加画面',effect_window:'比较派发前后',conditional_inspect:'按模型要求先看新图',revision_unsummarized:'插话未生成修改摘要',feedback_retry:'重取操作后画面',feedback_recovered:'已取得稳定画面',authority_block:'未派发',action_issued:'接受主模型动作',visual_advice:'画面变化提示',memory_pinned:'保留参考图',memory_carried:'交接参考图',handoff_memory:'交接工作记忆',voice_hold:'等待完整语音',voice_review:'交主模型听取原声',duplicate_response:'丢弃已处理回复',completion_decision:'任务收尾',reconnect_wait:'退避等待',reconnect:'自动重连',reconnect_ready:'恢复画面已确认',link_restored:'任务恢复进展',media_commit:'提交画面与音频',socket_closed:'服务连接关闭',socket_error:'网络错误',timeout_expired:'等待超时',input_result:'输入结果',action_failed:'执行失败',observed:'画面反馈',speech_barrier:'等待插话判断结束',
  context_rebuilt:'重建观察上下文',context_kept:'保留原声上下文',voice_delivery:'接收待处理原声',
  voice_transfer:'移交未结束语音',voice_ack:'主会话已响应',voice_retry:'恢复未处理原声',
  voice_supplement:'后台补记结果',voice_gap:'未能确认原声',speech_discard:'放弃未完整语音',
  intent_decision:'插话判断',control_applied:'应用控制指令',probe_end:'插话识别结束',correction:'请求纠正',
  advisor_start:'咨询顾问',advisor_result:'顾问返回',advisor_skip:'顾问不可用',advisor_discard:'顾问结果过期',
  advisor_followup:'千问后续决定',review:'核对结果',
  review_unresolved:'分歧未解决',context_rebuild:'重建会话',rotate:'轮换会话',transport_lost:'连接中断',
  service_error:'服务异常',capture_failure:'截图异常',progress_continue:'继续执行',recovery:'恢复策略',
  desktop_retry:'主控重新取图',desktop_recovered:'主控重试收到回复',desktop_error:'主控请求错误',
  click_prepare:'准备点击',dispatch:'操作请求',visual_refresh:'刷新画面',response:'收到模型回复',waiting_answer:'等待回答',end:'停止'}
export function describeStop(rows){
  const last=rows.at(-1)
  const history=rows.filter(r=>events[r.event]).slice(-22)
  const lines=[(last.event==='waiting_answer'?'等待用户回答':'执行停止')+'  '+last.time+' UTC',
    '原因  '+reasonName(last.cause||last.reason)+'  ['+(last.cause||last.reason)+']',
    '运行 '+last.run+'  连接 '+last.turn+'  任务 '+(last.job??'未建立')+'  步骤 '+last.step+'  阶段 '+last.phase,
    '执行信息  待处理要求 '+(last.pending??'未知')+'  停滞 '+(last.stalled??'未知')+'  等待语音 '+(last.holding?'是':'否')+'  正在咨询或观察 '+(last.inReview?'是':'否'),
    '此前事件（UTC，坐标为桌面逻辑像素）']
  for(const r of history)lines.push([r.time.slice(11,23),'#'+r.seq,events[r.event],r.action,
    r.event==='input_result'?inputDescription(r):[r.intent,r.status,r.effect,r.reason,r.strategy,
      r.event==='probe_end'?(r.stage==='prefix'?'句首':r.stage==='whole'?'整段':''):'',
      r.probeId!=null?'采集 '+r.probeId:'',r.speechId!=null?'交付 '+r.speechId:'',
      r.errorGroup!=null?'错误分组 '+r.errorGroup:'',r.retryable?'可恢复':'',
      r.event?.startsWith('desktop_')?[r.stage,r.elapsed!=null?r.elapsed+' ms':''].filter(Boolean).join(' '):'',
      ['visual_context','context_appended','context_rebuilt','context_kept'].includes(r.event)?r.kind:'',
      r.event==='context_rebuilt'?'历史 '+(r.previousId??'不可用')+' → 当前 '+r.latestId:'',
      r.event==='desktop_request'&&r.tile1!=null?'历史 '+[r.tile1,r.tile2,r.tile3,r.tile4].filter(Number.isFinite).join('、')+' → 当前 '+r.frameId:'',
      r.event==='effect_window'?'帧 '+[r.frameId,r.beforeId,r.afterId].join(' → '):'',r.httpStatus,r.closeCode,r.providerCode,r.detail,requestDescription(r)].filter(Boolean).join(' '),
    r.duration!=null?r.duration+' ms':r.event==='speech_barrier'?r.ms+' ms':''].filter(Boolean).join(' '))
  return lines.join('\r\n')+'\r\n'
}
