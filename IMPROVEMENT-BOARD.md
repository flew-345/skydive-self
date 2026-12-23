# Skydive Self 改进看板

> 这是长期维护的开发路线与进度单一入口。源码、聊天记录和临时测试都不能替代这里的状态更新。  
> 当前基线：本地 **0.5.16** 配置界面工作区；GitHub `main` 已推送 **0.5.15**（`1e53ee4`）。  
> 最后更新：2026-12-23（Asia/Shanghai）。  
> GitHub 跟踪 Issue：[#1 — 实时 WebRTC 全双工与代理行动架构改进看板](https://github.com/flew-345/skydive-self/issues/1)。

## 0. 目标：用户实际得到什么

产品目标不是“调用上某个大模型”，而是让 Windows 中文桌面助手同时做到：

1. **持续在场**：用户说话、模型思考、鼠标动作、应用加载或拖动期间，模型持续接收到足够新、足够清晰的画面与声音，不用用户反复说“看最新画面/再截一张”。
2. **自然打断**：用户随时开口、移动鼠标或按停止键就能接管；旧动作立即安全停止（尤其释放按住的键/鼠标），过期决策不能在新状态上执行。
3. **边做边校正**：动作执行过程中能看到进度，能根据变化中途调整或停下；至少下一步决策必须基于动作后的真实新状态，不能读旧帧假装完成。
4. **稳定完成任务**：复杂多步、同名控件、小图标、输入、滚动、拖拽、弹窗、慢加载都能闭环完成；失败能解释、能恢复，不能假报完成或重复危险动作。
5. **长期任务记忆**：任务目标、约束、成功条件、计划、尝试、失败原因与证据跨轮、跨重连、跨重启保留；模型需要时取回，而不是无限灌旧截图/旧对话。
6. **可控成本与隐私**：单模型优先、首动作前不额外调用规划模型；只上传必要数据，API Key 不落日志/不入库，用户知道何时在看/听，能随时停止。

任何改进都要回答：改善上面哪一项？用什么可复现指标验证？是否牺牲另一项（如延迟、费用、误操作风险）？

## 1. 看板维护规则（所有 AI Agent / 开发者必读）

- **状态只取**：`DONE`（有证据且达到验收）、`PARTIAL`（已有可用实现但未达验收）、`IN_PROGRESS`（正在做）、`BLOCKED`（有明确外部阻塞，写原因）、`TODO`（尚未开始）、`DROPPED`（说明原因与替代项）。
- **每次改动必须同步**：提交/合并/新实验完成后，更新相关行的状态、证据、日期；新风险立新行；不要删除历史结论，用“决策记录”保留推翻原因。
- **证据优先**：写清可复现命令/探测文件、测试数量、输入是否合成/真实、模型/版本、样本数。禁止把一次模型随机成功写成成功率；禁止把合成页面通过写成真实桌面验收。
- **不夸大**：`DONE` 必须对应本行“验收标准”；代码写了但未真机/未链路验证最多 `PARTIAL`。真实API每次小样本，遵守费用节制；不提交 API Key、业务空间真实值、真实语音、私有桌面截图。
- **模型/API事实优先官方**：官方文档/系统卡 > 本机抓包/静态分析 > 可互操作开源实现 > 经验推断。第三方协议可能变化，必须写明采集日期与提交。
- **一个总目标拆小**：每个任务有负责人/下一步（可空）、预计/实测效果。等待外部API能力时保留回退路径与探针，不凭空假设支持。
- **关联**：GitHub Issue 用固定标签（如 `area:realtime`、`area:agent`、`status:blocked`）；本地文档为总览，Issue 用于跨开发者讨论和认领。

## 2. 当前已完成能力（不要重复造轮子）

| 能力 | 状态 | 证据/位置 |
|---|---|---|
| 单实时模型语音桌面助手、语义VAD、工具调用闭环、任务清单/纠偏/遥测 | DONE（0.5.15） | `HANDOFF-0.5.15.md`、`qwen.mjs`、`task-ledger.mjs` |
| 候选区域预检、像素/光标/动画隔离、弱证据不假报完成 | DONE（0.5.15；合成验收94项/23回放） | `vision.mjs`、`screen-effect.mjs`、`task-progress.mjs`、`tests/` |
| 模型选择/业务空间配置、Key保留切换 | DONE（0.5.16本地） | `HANDOFF-0.5.16.md`、`model-config.mjs`、`tests/model-config.test.mjs` |
| Qwen3.8 Flash WebRTC 小样本技术探针（合成720p/2fps+合成语音） | DONE（探针层） | `tools/probe-webrtc.mjs`、`tools/webrtc-probe.html`、本文件 §3.1 |

## 3. 当前主线与阻塞

### 3.1 实时连续视频 + 全双工（最高优先级）

**目标效果**：用户点击开始后，持续上传音频与屏幕视频；用户说话即响应、可打断；每个动作后的模型决策都看到真实当前画面；可停止、切换、回归普通对话而不泄漏旧状态。

**已确认的官方能力（2026-12-23查证）**：

- `qwen3.8-omni-flash-realtime` 支持 WebSocket、WebRTC、AOQ；输入含流式音频、视频连续图像帧；支持语音打断、Function Calling。
- 官方 [Qwen-Omni-Realtime 文档](https://help.aliyun.com/zh/model-studio/realtime)、[WebRTC接入](https://help.aliyun.com/zh/model-studio/omni-realtime-webrtc-access)、[最佳实践](https://www.alibabacloud.com/help/en/model-studio/best-practice-webrtc-omni-realtime)：WebRTC 媒体走 RTP 轨，控制走 DataChannel；仅支持服务端VAD，不支持Manual；示例前置预览30fps，上行抽到2fps；推荐图像最大1080p。
- 官方 Function Calling：工具结果回 `function_call_output` 再 `response.create`；Realtime不支持`tool_choice`/`parallel_tool_calls`，行动层不是原生并行工具流。
- Qwen-Omni-Realtime（WebRTC）SDP：`POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/realtime?model=qwen3.8-omni-flash-realtime`，Bearer API Key，`application/sdp`。长期Key由后台持有，不能进渲染器。

| ID | 期望/需要改进 | 状态 | 完成效果与证据 | 下一步 |
|---|---|---|---|---|
| RT-01 | 验证北京业务空间 WebRTC SDP/ICE/数据通道 | DONE | 2026-12-23真实小样本：SDP HTTP200 `application/sdp` ~0.95s；ICE/data channel ~1.2–1.3s | 定期复测；写入自动化集成探针 |
| RT-02 | 720p@2fps合成画面持续送模型并确认读最新帧 | DONE | 合成语音询问按钮与实时4位数，模型答“月亮”“4765”；该数字对应speech_stopped前~0.36s帧；使用video_tokens132/audio49/text50。探针`probe-webrtc.mjs` | 扩到真实GDI桌面帧/小字号/1080p对照；测时延费用 |
| RT-03 | 持续视频在模型响应与本地动作期间不中断，动作后决策看到新帧 | **BLOCKED（公共API行为）** | 实测：WebRTC下行视频轨继续发送，但工具延迟2.5s后 `function_call_output + response.create` 的第二次响应 video_tokens与首答同为198，报告的是等待前旧帧；同轮多次视频未再累计。见§4 决策D-001 | 产品方案需处理回合提交；继续联系API能力/等待更新，不要假装原生长程刷新 |
| RT-04 | 工具结果后获得新画面的可靠近似 | PARTIAL | 仅发`function_call_output`，不调用`response.create`，播放短合成语音触发新VAD回合，video_tokens132→264，报告新回合帧。但增加合成用户轮次并等待静音判定，实测工具返回到答复约3s（含1.8s阈值、1.25s提示音） | 评估更短提示音/是否可设内部指令；真实任务对比是否优于WS回退；默认不启用 |
| RT-05 | 手动commit/文字输入强制刷新WebRTC缓冲 | BLOCKED（不支持） | `input.text.append`→`invalid_value`；`input_audio_buffer.commit`无有效语音→Error “no accepted speech”；`conversation.item.create(input_text)`虽接受但video_tokens不增，仍读旧帧 | 不再重复试错；若官方新增能力再复评 |
| RT-06 | 主应用正式接入WebRTC（生产Transport） | TODO | 探针未并入生产主链路；默认仍是WebSocket，避免盲目切换导致工具后旧帧回归 | RT-03/04有结论后设计transport接口：主进程SDP代理、渲染器PeerConnection、DataChannel事件、WS fallback |
| RT-07 | 真实屏幕作为RTP视频源并排除自有悬浮层 | TODO | 需评估GDI帧→Canvas→captureStream成本与清晰度；会议可见与模型不见自绘层的冲突尚实解 | 做独立探针比较720/1080p、2fps/自适应；不先改默认路径 |
| RT-08 | 语音打断/模型文本流式期间取消/重新进入 | PARTIAL（仅官方声明+探针事件） | 探针验证VAD开始/提交/回复/响应完成；未验证生成中二次语音打断/`response.cancel`与本地动作抢占 | 合成长回答+二次WAV，检查cancel/done/消息顺序与RTT |
| RT-09 | 本地动作执行中用户语音抢占/释放按键/清理旧工具结果 | TODO | 目前WS用客户端VAD/前台/Esc中断；RTC下若VAD自动产生新用户轮次而旧function_call仍在执行，结果可能失效/拒绝（探针两段语音曾使工具输出被拒） | 设计generation token+动作取消+丢弃过期工具结果+单执行器锁；真机验证 |
| RT-10 | 连续性/网络/UDP穿透/重连/WS回退 | TODO | 10轮小探针测试均连通本机；不代表企业代理/弱网。SDP依赖HTTPS、媒体用UDP/TCP候选 | 加ICE状态/断线重连/可配置超时/自动回退WS；记录原因码 |
| RT-11 | 成本/分辨率/帧率/隐私边界 | TODO | 探针2fps720p单次总tokens约252–808，输入有声/视频/文字；真实桌面24h常开未测。当前产品保持点击才开、不后台监听 | 活跃会话内分级采样；测真实任务总token/时长、带宽、CPU；不后台静默计费 |

### 3.2 代理行动：用软件架构弥补模型工具串行

**核心假设**：即使 Qwen Function Calling 仍是串行，也不应让“一个工具阻塞整条链路”。客户端应具备短动作、局部闭环、可中断、可合并回合的执行器，使模型看到和做的频度接近实时。

**与官方 Skydive 差距**：官方是低层 `computer.*` 命令流（移动/按住/释放/输入/滚动/confirm/ink等）+连续音视频+安全确认；Qwen公共API是高层工具，不支持并行工具调用。因此方向是“本地低层动作协议+短原子工具+任务持久化”，不照抄OpenAI私有协议。

| ID | 期望/需要改进 | 状态 | 完成效果与验收标准 | 下一步 |
|---|---|---|---|---|
| ACT-01 | 低层、可中断动作协议：相对/绝对move、pointer_path、短drag、mouse_down/up、key_down/up、type、scroll、wait、cancel | TODO | 支持按动作ID取消；取消后按键/鼠标100%释放；单步往返减少，轨迹平滑可调速度；模型不再只能“整个拖拽”一步到底 | 先枚举现有desktop_action兼容层扩展；补单元/回放、无效参数与中断测试 |
| ACT-02 | 异步/非阻塞动作回执与执行器锁 | TODO | 长动作派发后立即返回started；模型可在动作进行时继续观察或计划下一步；仍保证同一时刻仅一个写操作 | 与RT-08/09一起做；先0.5s短拖动实验，不直接用于删除/发送等敏感动作 |
| ACT-03 | 微动作/短序列打包与条件检查点 | TODO | 将可确定的短动作序列合并一次模型回合，客户端每步本地验证可见变化，失败即停；测每任务模型轮次、首动作与总时长下降 | 例：点击→等待出现→输入；只对可回滚/低风险动作；规划前先测基线 |
| ACT-04 | 本地视觉/UIA闭环控速轨迹 | IN_PROGRESS（已有guard/候选/UIA） | 鼠标向目标滑行时跟目标更新、稳定/加载检测、过期拒绝；拖拽/滑块过程用局部变化和实时状态 | 与低层动作结合：微调速度、按住期间新帧反馈；补真实桌面案例 |
| ACT-05 | 动作后状态证据更细：控件值/展开/选中/滑块、UIA属性、输入后校验 | PARTIAL（已有UIA/focus/target像素） | 完成后能证明语义结果而不只是像素改变；减少只会改变远处内容的误弱证据；输入/滚动/拖动成功可判定 | 扩展UIA只读状态工具，模型按需查询；验证敏感数据不返回 |

### 3.3 任务记忆与规划架构

| ID | 期望/需要改进 | 状态 | 完成效果与验收标准 | 下一步 |
|---|---|---|---|---|
| MEM-01 | 持久化任务账本（跨重连/重启/崩溃恢复） | TODO | 保存目标、约束、步骤stability IDs、状态、成功条件、尝试/失败原因、证据引用；启动可恢复未完成任务；版本/迁移/原子写；不含原始音视频/密钥 | 在现有TaskLedger上做纯序列化+artifact store，默认放`%APPDATA%`，加清理/大小上限；单测覆盖重启恢复与损坏降级 |
| MEM-02 | 每轮给模型最低足够上下文 | PARTIAL（每8次轮换摘要/最新截图、当前清单） | 不无限灌历史截图/长日志；新连接或新一轮只给当前状态、未完成项、相关历史/证据ID；绝不把历史截图默认重发 | RTC下取消强制8轮重连前，先用上下文压缩/摘要+持久账本；测tokens/成功率 |
| MEM-03 | 任务分解、成功条件、约束、失败路径显式化 | TODO | 计划含验收条件/不做什么/替代路径；失败后选择另一策略而非重复；长期账本可读可解释 | 扩展plan schema与normalize兼容；在任务回放中验证；不阻挡简单任务首动作 |
| MEM-04 | 请求/动作与观察事件关联ID端到端 | PARTIAL（turnId/frameId/trace已有） | 每一步能追溯“用哪帧/哪个音频/哪个结果做决定”；过期结果/旧轮动作丢弃；用于评估与排障 | 加入action/attempt/observation因果链到账本与遥测，隐私安全字段 |

### 3.5 可靠性与验收基线

| ID | 验收 | 状态 | 说明 |
|---|---|---|---|
| QA-01 | `npm run build` + `test:replay` + `test:vision` 保持通过 | DONE（最近：98/98、23 CHECK0、动态探针通过） | 每次提交须重跑；新增RTC代码需新增单测，不减少原测试 |
| QA-02 | 真实API RTC小样本可复现探针 | DONE | `tools/probe-webrtc.mjs`需配置local key/workspace；合成canvas/合成wav，默认不上传真实桌面。**不是CI/离线测试**，会产生少量费用 |
| QA-03 | 真实桌面/真实麦克风/真实应用验收 | TODO | 真实网易云、浏览器视频、表单、图标、弹窗、托盘、会议共享；合成页不能代替；需量化成功率/时延/误拦截/误报完成 |
| QA-04 | 打包版与源码一致+冒烟 | DONE（0.5.16候选包，未推送） | `release/0.5.16` 安装包/便携版/SHA256已生成、包内源码校验、打包smoke通过；RTC探针尚未打包不宣称可用 |

## 4. 决策记录（保留原因，避免反复踩坑）

### D-001 · 2026-12-23 · 不直接把生产 QwenTurn 默认切为WebRTC

- **决定**：保留 WebSocket 为默认稳定路径；WebRTC用于独立探针/后续显式实验开关，直至工具后新帧问题有验收方案。
- **理由**：Qwen3.8 Flash WebRTC确实连续收帧，但工具 `function_call_output + response.create` 续答重复旧video_tokens/旧画面；直接切会让每个动作后决策基于动作前画面，严重时重复操作或误判完成。输入缓冲提交/文字输入无法解决（实测见RT-03/05）。
- **重评条件**：Qwen更新支持工具续答绑定最新帧/手动视频提交；或我们的新回合方案（RT-04 + 低层微动作）在真实任务上证明不慢于WS、不增误操作且成本可控。

### D-002 · 2026-12-23 · 行动层优化以本地执行器/状态为主，不盲目加第二个模型

- 单Qwen实时模型仍是默认；优先低层动作/中断/本地闭环/持久账本。只有数据证明现有模型无法满足核心场景，再做双模型对照，记录延迟和费用。

### D-003 · 2026-12-23 · 探针/基准只用合成数据与假Key

- 真实API小样本仅发合成WAV/合成画面，不输出凭证/SDP正文。真实桌面上传验收必须由用户明确场景与许可，且默认不保存音视频。

## 5. 如何运行当前关键探针

### 5.1 正常构建

```powershell
cd D:\flew_skydive\skydive-self
npm.cmd run build
npm.cmd run test:replay
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm.cmd run test:vision
```

### 5.2 WebRTC 真实小样本（有费用）

在进程环境设置 `QWEN_REALTIME_API_KEY`、`SKYDIVE_QWEN_WORKSPACE_ID`（本机配置不入库）；准备48k/16bit/mono WAV，然后：

```powershell
$env:SKY_PROBE_WAV = "C:\path\to\synthetic-speech.wav"
$env:SKY_PROBE_SECONDS = "25"
.\.\node_modules\electron\dist\electron.exe tools\probe-webrtc.mjs
```

- 默认合成Canvas 1280×720@2fps、按钮“月亮”、右下角四位实时数字；模型文本只输出简短答复，无真实桌面。
- `--tool` 让模型调用 `probe_click`；`SKY_PROBE_TOOL_DELAY` 控制本地假工具等待；`SKY_PROBE_CONTINUE_WAV` 配合`SKY_PROBE_ALL_FRAMES=1`复现语音续接刷新；`SKY_PROBE_TEXT_CONTINUE`/`SKY_PROBE_COMMIT`仅用于记录失败方案。
- stdout为UTF-8；PowerShell重定向后用`Get-Content -Encoding UTF8`读取。
- 源码位于产品仓库`tools/probe-webrtc.mjs`、`tools/webrtc-probe.html`；完整调研见外部工作区`docs/openai-skydive-methods-2026-12-23.md`、`docs/skydive-self-realtime-options-2026-12-23.md`。

## 6. 下一步建议顺序（可直接认领）

1. **RT-08 / RT-09**：先测清 WebRTC 下语音打断与模型响应取消事件；设计动作 generation/cancel 与单执行器锁。没有这层，异步动作和全双工不能安全上线。
2. **RT-06**：实现隔离的正式 Transport 接口与主进程 SDP 代理，保留 WS fallback；默认关闭/实验开关，先跑合成任务。
3. **探索RT-03替代**：比较短语音续接、受控内部回合、WS续答等方案在真实工具任务中的延迟、tokens、动作成功率；不要因一个workaround就删除旧路径。
4. **ACT-01/ACT-02**：先做可中断短点击/长短路径拖动工具与本地执行器锁，在视频/画图/滚动页面测“每步延迟、总时长、误动作、取消后是否残留按键”。
5. **MEM-01/MEM-02**：把任务账本从内存升级为持久、简洁、带证据引用的档案；先离线单测和重启恢复，再接入真实RTC/WS。
6. 每完成一项更新本看板与GitHub Issue；默认不提交真实凭证/语音/截图/安装包。
