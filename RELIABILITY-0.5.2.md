# Skydive Self 0.5.2 开发与验收记录

基线为 0.5.1 / 65efeaf。Windows x64。0.5.2 便携版和安装包位于 release 根目录，配套归档和构建元数据保存在 release/0.5.2。原 release/win-unpacked 仍是 0.5.1，复测请指定版本号。

## 设计取舍

核对了 DS 的交接文档和 [Freefall 67d3757](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71) 的本机只读副本。本次 GitHub 远端 HEAD 查询未成功，未假设它是最新版本。

- 参考 [完成检查](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/src/freefall/brain/loop.py#L2301) 将普通回复与 done 送入同一个本地检查。保留明确询问的 ask 路径。按单轮语音在内存中记录操作类别、顺序、剩余步骤、重试和画面信号。首次发现异常要求复核，重复声明没有新证据时返回暂未确认。保留实时语音、手动续轮和语义 VAD 恢复。没有引入第二个决策模型。
- 参考 [分层定位](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/src/freefall/live/resolve.py#L254) 优先找邻近且文字相符的 Windows 控件。默认深度 14，预算 220 ms，辅助进程超时 320 ms。无标签只吸附单一紧凑、名称已知且不属于敏感词的候选。若冲突要求重新定位。UIA 不可用时，普通目标仍可回退坐标。
- 参考 [画面差异判断](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/src/freefall/capture/gate.py#L47) 在内存中比较 160×90 缩略图，点击时区分局部变化和远处小动画。正常路径不额外提交截图。怀疑慢加载时在收尾阶段补抓一帧，结果明显变化才补发给千问核对。
- 启动未确认或目标句柄与新画面不一致时终止本轮。空输入和未指定滚动量会被拒绝。每次有效进展后重置参数纠错次数，单轮上限仍为 60 步。对连续无效果的操作、等待和移动设置暂停条件。

## 验收

| 项目 | 结果 |
|---|---|
| npm.cmd run build | 语法、类型检查和 41 项测试通过。更新原来期待第二次 done 直接放行的旧测试 |
| npm.cmd run test:replay | 23 个构造场景全部满足检查。0.5.1 基线为 22 项中 12 项需处理。原无标签偏移用例拆为普通按钮应吸附和保存按钮不应凭距离吸附两项，标签冲突加强为零派发 |
| 独立窗口 UIA | 主屏 1440×900 DIP，200% 缩放。默认深度能找到第 9 层按钮。偏出 10 DIP 的无标签详情和有标签保存均命中。另存为与保存冲突时未派发点击。角落 8×8 色块变化未计为点击有效变化 |
| 应用打包 | app.asar 的 22 个 src 文件逐字节比对通过。归档加载模拟音频、密钥保存、字幕、停止与 Esc 注册/注销通过 |
| 便携程序 | 隔离用户目录启动，窗口响应正常，进程正常关闭。运行时解压归档与上述测试归档哈希一致。未运行安装程序 |

回放使用模拟 WebSocket。独立窗口测试通过 Windows UIA 获取控件，仅向测试窗口派发 Electron 鼠标事件，不向用户桌面注入真实输入。未使用真实千问 API 或用户的密钥、语音和桌面。测试结果不能外推为线上成功率、延迟或费用。

## 范围和后续计划

1. 本版只能识别常见中文动作与顺序。画面变化、操作类别均无法证明实际内容正确。单击生效但页面不变可能提示暂未确认。复杂动画也可能产生假阳性。下一版优先用 UIA 读取焦点、所选标签、窗口和输入区的局部状态，尤其检查点击后准备输入的位置。
2. 为复杂任务加入可选的结构化子目标和各自成立条件。只在当前步骤持续卡住时重新规划。当前打断、断线后不会自动续跑，也没有额外常驻服务。
3. 真实对照建议固定短命令、跨应用搜索、两段文字输入、慢页面、语音中断五组口令，各版本重复运行。记录最终完整成功、误报、错窗输入、打断后迟到动作、首动作延迟中位数与 P95、调用次数。应先用合成语音和测试画面控制成本与隐私。对于高影响动作继续保留人工确认，不能依赖按钮名称猜测。

## 复测命令

~~~powershell
npm.cmd run build
npm.cmd run test:replay
.\node_modules\electron\dist\electron.exe tools/probe-controls.mjs
.\node_modules\electron\dist\electron.exe tools/smoke.mjs "$PWD\release\0.5.2\win-unpacked\resources\app.asar"
~~~
