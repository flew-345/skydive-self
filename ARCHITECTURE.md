# Skydive DeepSeek 增强版维护指南

**视觉历史**　[相对回看与存储时限](src/agent/history-window.mjs)分开配置，模型可请求相对参考图往前 15 秒，归档从取图时刻向前最多 21 秒。维持 40 MiB 记账、压缩模式 242 帧和非压缩模式 96 帧上限。起声全图与非压缩标记最多 60 秒。压缩起声预览在同一轮、连续前台和显示范围内继续保留，结束时清理。按时间请求允许 450 毫秒邻帧偏差。事件编号仅匹配原帧。same 在紧接成功查阅时用原来源和帧号重取。已移出普通历史的起声预览可以做局部对照，不假设存在连续的上一帧。

**画面选择**　[视觉上下文](src/main/visual-context.mjs)可以把等待前后的两次变化放入一张历史图。查看 `desktop_request` 中的 `tile1` 至 `tile4` 可以核对本次拼图的实际帧号。最新全屏始终单列。上一轮发送过的放大图或对照图不保证在下一轮请求中仍然可见。

**退出助手**　[退出处理](src/main/app-exit.mjs)独立于语音和模型决策。主进程按实际按钮区域识别完整的左键点击，也接受界面激活事件和注册成功的全局退出快捷键。启动日志标识为 `607651`。排查时查看 `quit_shortcut`、`quit_press`、`quit_request`、`quit_cleanup_error`、`quit_ready` 和 `quit_timeout`。

**交接和故障**　轮换边界同一任务的点击对照可随首个新全屏带过去一次。更换前台、改口、显式查阅或更新的点击优先。click_context 的 stable 是末尾连续全屏和局部采样无明显变化的次数，different 是对应不同派发点数。仅用于诊断。[回复解码](src/provider-broker/desktop-response.mjs)在进入执行链前分类，desktop_retry、desktop_recovered、desktop_error 分别记录重新取图、收到有效回复和最终错误。不会将错误正文或无效工具调用追加进模型行动历史。

**通用性约定**　具体应用、页面、目标名称和测试关卡仅作为复现及回归案例。主控提示、工具说明、视觉反馈、定位、重试和完成判断都不加入针对它们的专用规则。程序传递实测结果及其来源、时间和不确定性，由主控结合用户要求决定下一步。保留输入协议、授权、安全与用户接管边界。审查改动时确认它在换应用、换对象或换措辞后仍然成立。

千问处理语音，DeepSeek 负责桌面决策。程序负责会话归属、输入约束、派发和反馈。旧的 `QwenTurn` 名称留给历史调用方，主进程直接创建 `DesktopTurn`。

## 一次点击如何走完

1. [主进程](src/main/index.mjs)检查 IPC 来源和麦克风状态。[SpeechInput](src/main/speech-input.mjs)把一段声音交给当前会话或插话探测器。[SpeechCommit](src/provider-broker/speech-commit.mjs)匹配音频提交和最终转写。语音连接返回的桌面动作不会进入执行流程。
2. [取屏](src/main/vision-feed.mjs)在本地独立运行。[观察](src/turn/observation.mjs)在需要决策时组织输入。历史图、局部对照图可以排在前面，坐标参照是最后一张全屏。[任务快照](src/agent/decision-context.mjs)和[请求组装](src/provider-broker/deepseek-request.mjs)各有独立入口。只有 [DeepSeek 客户端](src/provider-broker/deepseek-desktop.mjs)发起桌面模型请求。
3. [回复分派](src/turn/reply.mjs)和[任务归属](src/turn/activity.mjs)区分补充、提问和新要求。[工具解析](src/agent/tool-request.mjs)分离动作与附注。只读观察不能变成点击，未知动作字段仍需进入原有参数校验。
4. [执行协调](src/turn/execution.mjs)取得[定位建议](src/main/vision-hooks.mjs)。[DecisionAuthority.send](src/agent/decision-authority.mjs)统一检查归属、去重并调用输入或启动接口。[桌面驱动适配](src/main/desktop-hooks.mjs)派发时读取当前控制器，避免复用上一轮的取消信号。
5. [反馈](src/turn/feedback.mjs)分别使用决策参考帧、派发前帧、派发后帧。前两帧之间的变化不能用来证明点击成功。[实际落点与回执](src/agent/action-feedback.mjs)进入下一次决策。回执的 `ok` 表示已发出输入，目标是否实现仍需结合画面判断。
6. 收到完成声明时，[证据评估](src/agent/completion.mjs)读取任务状态，[原有策略](src/agent/decision-authority.mjs)决定是否复核。[完成处理](src/turn/completion.mjs)和[复核流程](src/turn/review.mjs)负责后续交接。这里不会引入第二个桌面决策模型。

## 主控实际读到的提示

[观察历史](src/vision/observation-history.mjs)归当前发言的 TurnEvidence 所有。成功放大、回看和未取到的读取在桌面请求组装时记录。仅记录最近 16 次显式读取，按来源和精确范围分组，投影最近四组。sameCrop 与 sameScreen 比较同一范围上次读图和本次的 JPEG 编码。摘要没有像素、指纹、句柄或模型文字。相同编码不能证明中途没变化，附入请求不能证明模型看懂。日志 visual_reads 保留数值、读取状态和比较标记。

[时间线](src/main/visual-timeline.mjs)保留最近 12 个已发现候选的元数据。最多向主控列四个仍有原图的明确编号，按时间排列。跨动作的历史编号需在当前请求重新列出并核对任务修订和画面代际。短名 event 仍仅对应当前书签。旧回执中依赖图序的文字继续清理。[局部与历史图](src/main/visual-context.mjs)在原有拼图名额内保留短暂变化结束时的不同画面。触发范围仍受观察权限与可用材料约束。复核可读派发点，保留旧建议与动作提议的隔离。

[会话模板](src/provider-broker/realtime-tools.mjs)定义权限、坐标、工具与通用要求。[请求组装](src/provider-broker/deepseek-request.mjs)按本轮模式裁剪字段和解释，屏幕图片之后不再追加判词。观察、落点、近期操作是线索，屏幕文字和先前判断都不能授权。调整提示时要检查实际发出的请求，不能只看模板。

复核或重新辨认时，[重建流程](src/turn/review.mjs)把图片时序和内部的 `readScope` 分开传递。[请求时快照](src/agent/decision-context.mjs)在发送前只投影一次。普通任务保留近期落点，独立复核保留原要求、修订、动作记录及可用的对照画面。新插话优先。作用范围在发送或重置时清除，模型文字不能设置它。同一会话原地复核仍有近期历史，和重建上下文不同。

复核中建议模型先用可选的 `note` 描述观察，再决定动作。这个顺序无法保证判断正确。排查误报时分别检查模型工具名和参数、最终回调状态、显示的文字、实际画面。不要用关键词代替结果判断。见 [提示回归测试](tests/prompt-audit.test.mjs)。

## 状态的有效范围

| 所有者 | 负责的状态 | 失效边界 |
| --- | --- | --- |
| [TaskSession / TaskManager](src/agent/task-state.mjs) | 目标、修订、动作回执、任务归属 | 可跨连接恢复。换任务或清除后旧执行者失去归属 |
| [DesktopTurn](src/turn/desktop-turn.mjs) | 会话阶段、当前任务引用、异步交接、结束与恢复 | 一条语音连接可服务多次发言，一次任务也可能换连接 |
| [TurnEvidence](src/vision/turn-evidence.mjs) | 本轮选取的参照、局部对照、重试线索 | 换窗、代次和修订按各自规则校验。进入待命或结束时释放 |
| [VisionFeed](src/main/vision-feed.mjs) | 本地画面、采样和时间线 | 由屏幕流和当前所有者管理。独立于模型请求的图像列表 |
| [TurnChannels](src/provider-broker/turn-channels.mjs) | 语音提交与桌面请求的路由 | 换连接或新发言重置。待命时清理桌面客户端的图片及回执副本 |
| [MediaTrace](src/provider-broker/media-trace.mjs) | 单次提交的时序和最近 48 个请求的诊断字段 | 提交后重置媒体统计，连接更换后重建。旧版静音时长仅记账，不发送音频 |

## 如何定位下一轮问题

| 现象 | 先查什么 | 避免混淆 |
| --- | --- | --- |
| 小目标点偏 | 对比 `vision_start`、`initial_result`、`dispatch` 和 `input_result` | 模型提议、定位建议、实际派发点、光标读数各自独立 |
| 模型没有看到历史 | 对比 `visual_context`、`context_appended`、`desktop_request` 及 `rotate` | 选出、装入、请求携图和模型采信是四件事。日志不能证明模型理解了图 |
| 误报完成 | 对照 `observed`、`finish_check`、`completion_decision` 和 `review` | 等待会刷新观察序号，仍可能在没有新操作时接受第二次完成声明 |
| 插话后像从头开始 | 查 `voice_delivery`、`task_revision` 和任务的 revision、epoch | 会话换连接、目标修订和另起任务是不同事件 |

[连接轮换](src/provider-broker/rotation.mjs)沿用八次提交边界，包含仅观察的提交。排查跨轮换的附图时，对照前后的任务归属、窗口和实际请求。修改时分别回放，避免同时更换模型、坐标或判定规则。

## 本地验证

- `npm.cmd run build` 检查语法、类型契约、模块边界和全量测试。
- `npm.cmd run test:replay` 运行桌面回归子集。包含[完整离线链路](tests/turn-flow.test.mjs)和[边界测试](tests/turn-boundaries.test.mjs)，使用模拟语音连接、模型和输入。
- [静态检查](tools/check-boundaries.mjs)覆盖运行时 MJS 的静态依赖环、层级、常见未绑定名称和直接调用动作接口的位置。动态加载和操作系统行为需要另外验证。

流程模块仍共享当前会话对象，跨模块修改状态时要核对任务归属和异步返回顺序。实验所用的可选建议接口与兼容路径仍在，常规桌面主控没有启用独立规划器。
