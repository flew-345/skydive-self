# Skydive Self 0.5.14 交接

本地候选版在 release/0.5.14，便携版、安装包和 SHA256SUMS.txt 已生成。包内 src 已逐文件对齐。工作区包括此前 0.5.13 的未提交改动，未推送。用户要求停止追加测试，当前不能宣称全部验收通过。

## 已实现

- src/native/frame-worker.mjs 和 frame-source.mjs 负责本地原始像素采集，异常回退 Electron。src/main/vision.mjs 管理分阶段采样、短期缩略图、按需编码、原像素裁剪、稳定检测、旧帧检查。主屏限定。打断时取消观察。
- src/main/observation-tools.mjs 注册 observe_screen、zoom_region、inspect_point、list_windows、inspect_window、wait_for_change。窗口发现用 Win32，详情用 UIA。定位失败或重试强制重抓并刷新 UIA。有有效坐标或候选区域时追加同帧放大图，缺少区域时只发全屏。模型省略局部坐标空间时丢弃歧义坐标，只允许唯一精确的低风险标签解析。
- src/provider-broker/qwen.mjs 负责图片发送、纠错提交、工具结果和任务清单。保留同模型和原有会话策略。src/main/desktop.mjs 在实际鼠标按下前再复核。删除、发送、支付、授权等高风险标签暂停交给用户确认处理。UIA 和视觉均可能漏识别。
- 查看 README 的诊断小节。trace.jsonl 中按 turnId、frame_id 查 frame_sent、proposal、ground、frame_check、correction、observation、reobserve、action。node tools/summarize-trace.mjs 提供概览。默认不落盘截图。SKYDIVE_VISION_DEBUG=1 启动后可在监听空闲时按 Ctrl+Shift+F8 临时看最后一组发图。

## 证据与限制

npm run build 通过 86 项测试，npm run test:replay 通过 23 例。npm run test:vision 在隔离窗口通过延迟按钮、悬停菜单、视频播放暂停和控制栏隐藏、拖动进度条、慢加载、思考期间移动目标、重试时加载、二级窗口和弹窗检查。实际托盘只验证可枚举，未点击。打包代码通过模拟语音冒烟。2880×1800 原生采集探针测得说话 3、思考 4、移动 9.5、加载 9.5、拖拽 13.4 FPS。无真实桌面上传。

[38 条脱敏记录](bench-0.5.14.jsonl) 包含开发中的失败与复测。只用 qwen3.8-omni-flash-realtime。使用合成语音、受控页面和渲染器输入，真实 API 测试不调用系统鼠标，也禁用桌面枚举与全局 FromPoint。dev 是迭代中的源码，v514 是打包版，v513 是上版。ok 是页面结果，result 是助手报告。first 从录音有效末尾到进入执行钩子，不含鼠标移动。不可把不同批次拼成一轮成功率。

- vision-final 同轮小按钮和密集按钮首动作分别为 1940、2168 ms，v513 为 2227、2254 ms。dev 小按钮有一次误点。打包版 package-short 小按钮 2325 ms，密集按钮发生冲突并恢复，4091 ms。正常首动作无额外模型请求，速度样本不足以断言稳定提升。
- vision-long 表单 6/6。vision-final 八城 8/8，向导 9/9，均正常结束。十六城原始音频多次 VAD_NO_SPEECH，加 400 ms 前导静音后 vision-suite 有一次 16/16，但 package-extended 请求补充信息，短句加静音也曾失效。没有修改全局语音策略。
- package-conflict 注入冲突后由帧 2 更新至帧 20，发送新全屏和局部，实际一次命中。vision-stale2 正确拦截目标移动并重观察。**package-stale 出现漏拦并误报完成**。模型给出 (500,900)，偏离真实按钮，该点未发生变化。注入分支刻意跳过正常 UIA 纠偏。此例对视觉兜底仍有参考价值。

## 下次优先做

1. 先复现 package-stale。在 tools/live-bench.mjs 的 --move-target 分支把原坐标正确和原坐标已偏离分开计数。加上基于已有目标候选区域的位移检查，避免全屏阈值漏掉小目标。无命中证据时加严完成核对，同时验证视频和光标动画不会持续误拦。
2. 运行 npm run test:vision、npm run build、npm run test:replay。用 node_modules/electron/dist/electron.exe 运行 tools/probe-vision.mjs 或 tools/smoke.mjs，附参数 release/0.5.14/win-unpacked/resources/app.asar 可测打包代码。探针仅输出数值。
3. 需要真实 API 时用已有环境配置 QWEN_REALTIME_API_KEY、SKYDIVE_QWEN_WORKSPACE_ID。使用 Electron 运行 tools/live-bench.mjs v514:small --move-target --diagnose 或把 --move-target 换成 --conflict。合成音频缺失时先用 Windows PowerShell 运行 tools/make-bench-voice.ps1。单独统计 VAD 未提交、主动询问、实际完成和误报。后续仅同模型比较。
