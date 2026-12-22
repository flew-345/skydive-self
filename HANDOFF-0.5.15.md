# Skydive Self 0.5.15 开发与验证交接

更新：2026-12-23 · Windows x64 · 默认实时模型仍为 `qwen3.8-omni-flash-realtime`。

本版在 0.5.13/0.5.14 的未提交改动上继续，源码版本号已改为 **0.5.15**，属于本地候选版，未提交、未推送。已额外生成归档到 `release/0.5.15/` 的安装包和便携版。没有覆盖或清理 0.5.14 的源码、历史交接和归档包。本版只处理 `package-stale` 所暴露的视觉预检与完成证据问题，并补上可重复的故障注入验证；没有修改全局语音/VAD 策略。

## 1. 本版改了什么

### 1.1 候选控件区域参与预检

- `UiaBridge.groundClick` 在匹配到控件、返回 `via:'label'/'nearby'/'unique-label'/'plan-label'` 时附带 `region`：该控件的 DPI 校正后全屏 0..1000 标准化边界。
- `QwenTurn` 把 `region` 通过 `beforeAction` 和 `act` 的上下文传给 `VisualObserver.guard`，执行前检查与鼠标滑到目标后的再次检查都会比较候选区域。没有修改 `desktop_action` 给模型的参数协议。
- `guard` 接受 `{force, candidates}`，仍兼容旧的布尔 `force` 调用。若 `guard` 因候选区域变化抛出 `STALE_FRAME`，错误附带该候选区域；Qwen 用它更新纠错放大图锚点。
- `observationHooks.inspect('retry')` 在收到 `target` 时优先用刚刷新的 UIA 同名控件边界生成放大区域，不再让已经偏移的旧坐标决定裁剪位置。
- 限制：UIA 不可用、或普通坐标回退没有匹配控件时，没有可信候选区域；小目标移动仍可能在预点击阶段漏过。本版不会把这种情况当成成功，见 1.3 的完成证据。

### 1.2 小目标位移检测与动画隔离

- `vision.mjs` 新增 `normalizeRegion`、`regionDiff`。`regionDiff` 对原生原始像素只裁剪候选矩形后比较，必要时等比缩小到不超过 160×90；没有原生帧时用 160×90 缩略样本的候选范围比较。全屏场景阈值不再是小按钮位移的唯一防线。
- 候选区域和局部动作点都会忽略已知自绘光标/字幕覆盖像素；`screen-effect.mjs` 的 `ignoreOwnOverlays` 还会从效果证据排除清单和面板区域。遮罩统一使用 after 帧像素，避免光标移动、淡出或悬浮层动画被算成应用变化。
- `changed()` 对带坐标的动作或带候选区域的动作只按对应局部/候选像素判定；全屏 >24% 场景阈值只用于没有局部锚点的键盘/启动等动作。因此页面某处持续播放视频，不会每帧把另一处稳定按钮的点击当成 `STALE_FRAME`。如果视频/弹窗实际盖住或改变了点击点、目标候选或焦点控件，局部检查仍会拦下。
- 粗略遮罩无法完美分离叠在目标上的逐像素动画；没有 UIA 候选的自绘画布仍依赖动作点附近像素。这些需要真实应用数据继续调阈值。

### 1.3 动作后证据与完成核对

- `screenEvidence(before, after, action, {candidates})` 返回 `{effect:'changed'|'unchanged'|'unknown', scope:'window'|'target'|'scene'|'none'|'unknown'}`。`target` 表示动作点/目标候选区域变化；`window` 表示前台或帧几何变化；`scene` 表示只有远处全屏变化。对带候选的点击，只有候选区域反应才算 `target`，在其他位置点中别的按钮不算命中目标证据。
- `QwenTurn` 改用该结构化证据，工具结果增加 `evidence`，`action` trace 增加同名隐私安全字段。仅 `scene` 的点击仍把 `screenChanged` 告知模型，但会附上“未确认点击命中目标”的提示，不清零同动作纠错计数，顺序点击历史也不把它记成已确认。
- `TaskProgress` 把 `scope:'scene'` 的点击标记为弱证据：`done` 不成立；`wait` 只有在目标/窗口变化时才解除未确认状态，单纯远处动画的 `wait` 不再使弱证据通过。未知的点击效果在用户确有操作请求时也会警告，而不仅限“打开/进入/关闭/切换”。成功的 `target/window` 证据和等待后的强证据可正常完成。
- `finishReply` 对未确认、未知或弱证据的点击补抓一次；只有新帧在目标/窗口范围出现强证据才升级为重观察，不把另一次远处动画当成延迟成功。第一次重复 `done` 提醒并重观察；第二次仍缺证据时以 `unverified` 结束，回复“暂时无法确认完成”，不再因为模型再次调用 `done` 就放行。
- 合法操作若只更新远处内容、完全不在点击点/候选区域留下变化，本版会保守地报告未确认；真实应用需要继续收集这类样本，不能仅凭合成页面放宽。输入/键盘动作仍未全部纳入同等强度的完成证明。

### 1.4 基准与离线故障注入

- `tools/live-bench.mjs` 的 `rawClicks/rawHits` 现在在 `ground` 看到页面的那一刻、注入位移之前计算，避免把“原坐标正确、按钮随后移动”误算成原坐标已偏离。`--move-target` 记录 `rawAtMove: 'on-target'|'off-target'`。
- 注入分支仍刻意丢弃正常 UIA 中心纠偏，但保留当时查询到的候选边界作为输入（`--no-candidate` 可去掉它，模拟无 UIA 证据）。日志增加脱敏的 `effects`（动作、效果、证据范围、前后帧、执行坐标）和 `guards`。
- `--offline-replay` 控制器在动作被纠错后按当前位置重试同一目标，使移动目标/冲突恢复可重复；`--off-target-raw` 把第一次脚本点击改为偏离坐标；`--centered` 可让第一次脚本坐标落在原目标中心。真实 API 不使用这些重放控制器。
- `tools/summarize-bench.mjs` 汇总原始提议命中数及注入时原坐标落在目标内/外的次数。注意 `rawHits` 统计的是提议坐标在注入前是否正确，不等于最终执行坐标或任务成功率。

## 2. 验证结果

### 2.1 自动化

- `npm.cmd run build`：语法检查 26 个运行时文件、TypeScript 检查通过，**94 项测试全部通过**（0.5.14 为 86 项，本版新增 8 项）。
- `npm.cmd run test:replay`：**23 条，CHECK 0**。
- `npm.cmd run test:vision`（Electron，隔离窗口，无真实麦克风和系统输入）：通过延迟按钮、悬停菜单、**播放中的动画视频不否决稳定目标**、暂停后控制条消失被拦、进度条拖动、慢加载、思考中目标移动、重试时目标出现、独立弹窗/二级窗口/前台切换。原有探针中的视频由静态色块改成持续变色的 400×170 画布，使“动画期间复核稳定目标”实际发生。
- 新增单元测试覆盖：小候选区域变化被候选检查捕获而全屏阈值漏掉；带坐标动作不受远处大块视频变化阻断，但 `screenEvidence` 只给弱场景证据；光标移动在缩略样本、原生原始像素、预检与效果证据中均被遮罩；目标外变化不能把失败点击变成完成；`wait` 的弱场景证据不能解除未确认；UIA 结果附带正确的 DPI 归一化区域；候选区域传入预检和最终复核。

### 2.2 确定性复现 `package-stale`

用 Electron 运行离线控制器，不联网，不上传真实桌面：

```powershell
electron tools/live-bench.mjs v514:small --offline-replay --move-target --off-target-raw --no-candidate --diagnose
electron tools/live-bench.mjs dev:small --offline-replay --move-target --off-target-raw --no-candidate --diagnose
electron tools/live-bench.mjs dev:small --offline-replay --move-target --off-target-raw --diagnose
electron tools/live-bench.mjs dev:small --offline-replay --move-target --centered --diagnose
electron tools/live-bench.mjs dev:small --offline-replay --conflict --off-target-raw --diagnose
```

结果记录见 [regression-0.5.15.jsonl](regression-0.5.15.jsonl)：

| 场景 | 打包 0.5.14 / 新 dev | 页面结果 | 误报完成 | 关键证据 |
|---|---|---|---|---|
| UIA 无候选、原始落点偏移、目标移动后点击 | v514 | 点击 1 次、命中 0 | **1**：`status=reply, result=done` | `checks=[stable,stable]`、执行坐标 (500,900) |
| 同上，dev 新证据 | dev | 未命中，最终 `unverified` | **0** | 先因弱场景证据提醒，第二次 `done` 触发 `DONE_UNVERIFIED` |
| 保留候选区域，原始落点偏移或正确 | dev | 恢复后命中 1 次，`done` | 0 | 先 `STALE_FRAME`、`checks` 含 `target`，再 `unique-label` 命中 |
| 候选冲突后重试 | dev | 命中 1 次，`done` | 0 | `LABEL_CONFLICT` 后恢复，动作证据 `target` |

第一行与历史 `package-stale` 的失败签名一致：`miss/stable-only clicks=1 hits=0 status=reply result=done`，说明该失败可重复构造，不再只能等模型偶发给出错误坐标。第三行说明只要 UIA 候选证据仍在，预点击就能拦下；第二行说明候选证据缺失时仍会派发一次可能落空的点击，但完成阶段不再把它说成已完成。

归档后的 **v515 打包代码** 也通过同一个离线驱动复测：保留候选时先 `STALE_FRAME`、恢复命中并 `done`（页面 `ok=true`）；去掉候选时仍只有一次 miss，但最终 `unverified`、`DONE_UNVERIFIED`。这两条记录也保存在回归记录中（`v515-candidate-recovery`、`v515-no-candidate-refusal`）。

### 2.3 真实 API 小样本

仅 `qwen3.8-omni-flash-realtime`，Windows 合成语音，封闭 Electron 测试页，真实 API 用量很小；两次均为开发源码，记录见 [bench-0.5.15.jsonl](bench-0.5.15.jsonl)。

- `dev:small --move-target --diagnose`：原始提议 (500,571) 在按钮原位置内（`rawAtMove=on-target`）；首次 ground 后按钮被注入下移 45px，guard 报 `STALE_FRAME`（候选 target），未执行旧点击。模型重试后用唯一标签命中，`effect=changed, evidence=target`，页面 `ok=true`，正常 `done`。首动作计时 4696ms，总耗时 7006ms。
- `dev:dense --diagnose`：模型第一次给出错误坐标 (950,500)，ground 未能纠正（`via=coordinates`），点击未命中；新证据为 `effect=unchanged, evidence=none`，工具提示未确认。模型随后自行重试正确按钮（label，674,500），`effect=changed, evidence=target`，页面达标并正常结束。首动作 2051ms，总耗时 6297ms。
- 本轮开始时也用旧打包 0.5.14 对 `small --move-target` 连续运行 4 次，4 次都恢复命中；这与历史失败不矛盾，说明模型原始坐标/时序有随机性。它们不并入 0.5.15 的成功率。两次新 dev 小样本也不足以估计总体成功率、延迟提升或误拦率；本轮未重新跑完整语音/长任务套件。

构建与运行备注：真实 API 测试从本地受忽略的配置加载 `QWEN_REALTIME_API_KEY` 与 `SKYDIVE_QWEN_WORKSPACE_ID`，不打印值，不写入记录；桌面执行 `electron.exe` 时清掉 `ELECTRON_RUN_AS_NODE`，用 `Start-Process -Wait -RedirectStandardOutput` 收集 stdout。离线汇总示例：

```powershell
node tools/summarize-bench.mjs bench-0.5.15.jsonl regression-0.5.15.jsonl
```

### 2.4 打包与包内核对

- 直接执行与 `build-dist.ps1` 等价的命令（当前 shell 禁用了脚本执行）：设置 `SKYDIVE_ELECTRON_DIST` 为 `node_modules\electron\dist` 后运行 `npm.cmd run dist:win`。已将 `win-unpacked`、安装包、便携版、blockmap、`builder-debug.yml`、`latest.yml`、`SHA256SUMS.txt` 归档到 `release/0.5.15/`；`release/` 被 Git 忽略。
- 包内 `package.json` 版本为 0.5.15；`README.md`、本版修改的全部 `src` 文件及解包的 `uia-helper.ps1`、`frame-worker.mjs` 与工作区逐文件 SHA256 一致（构建器会重写包内精简 `package.json`，其哈希本来不同）。
- 打包版 `tools/smoke.mjs <app.asar>` 通过（模拟媒体设备、假 WebSocket，不请求真实 API）；打包版 `tools/probe-vision.mjs <app.asar>` 通过：2880×1800、backend=`gdi`、JPEG 162951 B、crop 806×540；speech 3.0、thinking 4.0、moving 9.5、loading 9.5、drag 13.5 FPS。只验证采集/UI，不是实际上传或真实应用可靠性。
- `SHA256SUMS.txt`：便携版 `ac12b9e454185121497369edea1dc9a3fbcaad598101af4fdf4fb78e60d3cf81`；安装包 `c844d933bd497633a6bfe60df8497dbaaff97ec93ae5c71e48aba0ef2dbc97d6`。
- 真实 API 的两次新验证使用 `dev` 源码；**打包版尚未重新付费实调**。`tools/live-bench.mjs` 已加入 `v515` 映射，后续可直接用 `v515:small --move-target --diagnose`。

## 3. 尚未验证 / 不要过度解读

- 未做真实桌面鼠标/键盘、真实麦克风、托盘点击、会议共享或真实应用（网易云、浏览器播放器、画图站点）验收；新证据逻辑尚未在真实桌面长任务里累计成功率。
- 仍未解决原始长语音多次 `VAD_NO_SPEECH` 的起音问题；本版没有改语音门限、VAD 参数或自动重放策略。
- 光标/字幕遮罩是已知矩形近似，不是对 GDI 截图逐像素的完整自绘层分离；截图本身仍可能包含处于默认未保护模式的自有浮层。
- 候选区域依赖 UIA；无候选时预点击仍可能漏拦小目标移动。完成证据是启发式，不能证明模型改了正确的语义内容（例如点中了另一个同尺寸按钮的局部变化），也不能替代真实的成功条件/UIA 状态证据。
- 无可见结果操作（如复制）、只改变远处内容的合法操作可能被保守标成未确认；需真实遥测决定是否增加结构化控件状态或更细的证据类型。仍保持单实时模型、首动作前不追加模型调用、不强制清理服务端历史。

## 4. 建议下一步

1. 先在真实桌面（小目标按钮、视频暂停/进度条、同名按钮、输入框连续输入）做小规模试验，按 `turnId/frame_id/evidence` 查 `frame_check`、`action`、`guard`、`complete`，区分合法弱证据误拦与真实漏点；不要把合成页面 2/2 当成真实验收。
2. 为 UIA 没有候选的自绘界面补独立候选：例如保留最近一次可信目标区域、结合局部变化连通域或模型返回的候选框；只有在新鲜画面与无遮挡证据足够时才做预点击硬拦截。
3. 逐步把 `type`、`scroll`、`drag`、复制/保存等有独立状态的控件也纳入候选区域或 UIA 属性证据，补齐“成功条件 / 约束 / 失败路径”的账本，而不是单纯放宽重试或全局阈值。
4. 继续用真实麦克风复测起音和误打断；用同模型、同合成语音做配对多样本，单独报告 `VAD_NO_SPEECH`、主动提问、实际页面达标、误报完成、首动作延迟与弱证据误拦。

## 5. 提交约定

本轮没有提交或推送。后续若提交，`commit body` 必须列出：候选区域/结构化证据的改动、用户可见行为、隐私与兼容性影响、94 项测试/23 条回放/动态视觉/真实 API 小样本与未验证项；不要把本机配置、安装包、真机截图或原始用户语音提交入库。
