# 长任务/复杂任务诊断日志

目标：对每一条语音命令，把 **用户指令原文、Qwen3.8 Flash 实际返回的原文/工具调用** 与 **本地程序对它的每一步处理** 放在同一条可对照的时间线上，用于判断问题来自模型决策还是执行/感知/守卫程序。

这是一份详细日志，和始终写入的脱敏 `trace.jsonl` 相互独立。**0.5.19 起默认开启**，直接运行便携版就会记录；同时维护一份紧凑的**逐句指令日志 `commands.jsonl`**。

0.5.19 对应便携版是 `release/0.5.19/Skydive-Self-0.5.19-portable.exe`。0.5.17 及更早需要设置 `SKYDIVE_DIAGNOSTICS=1` 才开启。

## 1. 开启 / 关闭

0.5.19 起直接双击或正常启动即可，无需设置环境变量。需要关闭时，在启动终端里设 `SKYDIVE_DIAGNOSTICS=0`：

```powershell
$env:SKYDIVE_DIAGNOSTICS = '0'
npm.cmd start
```

不设置时默认开启；应用运行时在控制台打印 `Skydive verbose diagnostics enabled: ...`。

日志位置：`%APPDATA%\skydive-self\diagnostics.jsonl`（和 `trace.jsonl` 同目录）。单文件上限约 **32 MB**，超过后轮换为 `diagnostics.jsonl.1`。

**逐句指令日志**：同目录 `commands.jsonl`（4 MB 轮换到 `.1`）。每收到一句用户语音的 ASR 最终转写，就追加一条 `type:"user_command"` 记录：`at / runId / taskId / turnId / commandSeq / model / version / text / final / source`。如果这一轮在 ASR 定稿前就结束或被打断，`complete()`/`end()` 会把当时最新的识别草稿记为 `final:false, source:"asr-draft"`，避免整句丢失；迟到的 ASR 定稿随后会再记一条 `final:true, source:"asr-final"`。回看时同一 `turnId` 取 `final:true` 的记录；只有草稿时也能看到用户实际说了什么。`diagnostics.jsonl` 中同时保留每个识别增量 `command_draft` 与定稿 `command_text`。

> **隐私警告**：`diagnostics.jsonl` 和 `commands.jsonl` 是本地明文，包含用户语音的最终转写文本（以及未定稿时的识别草稿）、模型返回文本、工具参数（可能含输入的文字/控件标签）、UIA/定位原因文本和执行坐标。**不会**写入 API Key、业务空间 ID、原始音频或截图图像；它也**不分片上传**。请仅在授权测试的机器上使用，测试结束后可设 `SKYDIVE_DIAGNOSTICS=0` 关闭并自行清理日志，不要提交到 Git 或发给第三方。模型 API 没有返回的隐藏内部推理内容仍无法记录；`model_response.rawResponse` 保存的是接口实际返回的完整 `response` 对象。

`trace.jsonl` 仍会正常写入，可用 `taskId`/`turnId` 与 `diagnostics.jsonl` 互相 JOIN；`diagnostics.jsonl` 中也带一份 `kind:"trace"` 的原有紧凑事件副本，单看详细文件也能还原完整链路。

## 2. 生成可读报告

用仓库自带分析器读取（默认读 `%APPDATA%\skydive-self\diagnostics.jsonl` 及轮换文件 `.1`）：

```powershell
# 总览 + 每条命令的“模型发出 → 本地处理”表
npm.cmd run diagnose:report -- --last 5

# 最近 3 条命令的完整时间线，输出到 Markdown
npm.cmd run diagnose:report -- --last 3 --full --out .\diagnostics-report.md

# 只看某条命令（turnId 或 taskId 前缀均可）
npm.cmd run diagnose:report -- --turn 1a2b3c4d --full

# 机器可读（含原始事件）
npm.cmd run diagnose:report -- --json --out .\diagnostics-report.json
```

也可直接传文件路径：`node tools/summarize-diagnostics.mjs D:\path\diagnostics.jsonl --full`。参数：`--last N`、`--turn <id前缀>`、`--command N`（该进程运行内的第 N 条语音）、`--full`、`--json`、`--out <文件>`。

默认表列：**响应序号、时间、模型发出、本地处理**。看到感兴趣的响应号后，用 `--full` 查看该回合完整时间线（含 tool result 原文、定位 reason、证据与守卫错误）。

## 3. 每条命令怎么被串联

- 每条语音命令（`utterance`）拥有新的 `turnId`，并按进程内顺序递增 `commandSeq`；同一个未完成任务跨多句命令共享 `taskId`；每次启动应用生成新的 `runId`。`inherited:true` 表示本命令继承了之前的未完成清单。
- `seq` 是单个应用进程内的全局递增序号，`t` 是相对该命令 `/turn_start` 的毫秒数，`at` 是 ISO 时间。
- `kind:"detail"` 是新增的详细证据；`kind:"trace"` 是原有脱敏 trace 的副本（`frame_check`、`window_check`、`observation`、`reobserve`、`focus_verified`、`first_action` 等仍在这里）。
- 每次模型回复有递增的 `responseSeq`。该回复引起的 `plan_update`、`route_decision`、`ground_result`、`action_attempt`、`action_error`、`action_performed`、`action_evidence`、`correction_decision`、`tool_result`、`completion_check` 等 detail 事件都带同一个 `responseSeq`，可以直接按它串起来。
- 每次发给模型的新观察、工具结果、纠正原因都发生在下一个 `model_response` 之前；`tool_result` 记录实际写入 `function_call_output` 的 JSON。

## 4. 关键事件对照

| 事件（`type`） | 记录内容 / 用途 |
|---|---|
| `turn_context` | 该轮使用的模型、`autoVad`、工具清单、是否继承、开始时的 TaskLedger 快照 |
| `command_draft` | 每个 ASR 增量文本（只在尚未收到定稿时记录；用于恢复中断前的指令草稿） |
| `command_text` | **用户指令原文**：`text`、`final`（`true`=ASR 定稿；`false`=未等定稿时的草稿回退）、`source`（`asr-final` / `asr-draft`）；`commands.jsonl` 同步追加一条 |
| `audio_committed` / `model_generation_started` | 音频提交（自动或手动）和模型开始生成的时刻 |
| `model_response` | **模型实际返回**：`text`、每条 `calls[].name`/`callId`/`arguments`（原始 JSON 字符串）、`status`、`usage`、原始 `rawResponse`、当时的 `steps`/`frameId` |
| `calls_parsed` | 本地把 `arguments` JSON.parse 后的调用；可看 JSON 是否坏、`plan` 是否被提取、`launch` 是否识别成功 |
| `route_decision` | 路由结果：`observation`、`launch_sequence`、`desktop_action`、`ask`、`done_request`、`rejected_unknown_tool` 等 |
| `plan_update` | 模型提交的 `plan`、是否接受/拒绝及 reason、合并标记、更新后的完整清单快照 |
| `ground_result` / `ground_error` | UIA 定位的 `via`、`blocked`、`code`、`reason`、修正后 action、候选区 `region`、候选摘要；这是判断“模型目标合理但本地吸附/拦截有问题”的关键 |
| `action_attempt` | 真正要执行前的最终 action（含 target、坐标、typed text）、原始规范化动作 `proposed`、从哪个 `frameId` 决策、`grounding`、`regions` |
| `action_error` | 执行前守卫或输入失败：`STALE_FRAME`、`FOCUS_CHECK`、`INPUT_FAILED` 等的 `code`/`kind`/`reason`/`detail`/`region` |
| `action_performed` | `hooks.act` 返回结果（含焦点校验结果等） |
| `action_evidence` | 动作后的完整 `screenEvidence`、`effect`/`scope`、前后帧、`TaskProgress` 的 `last/stalled/idle/warned`、`remaining` 和最新清单 |
| `tool_result` | **真正回给模型**的 `function_call_output` JSON（`ok:false` 的原因、`pending`、`hint` 都在这里） |
| `correction_decision` | 本地为何要求重试：纠正 `code`、最终发给模型的原因、累计计数、定位冲突计数 |
| `completion_check` / `completion_recheck*` / `completion_decision` | `done`/文本收尾的完整验收：清单、窗口、TaskProgress issue、复核新帧证据、通过/退回/`unverified` |
| `completion` / `end_detail` | 本轮的最终 `status`/`message` 或异常停止码 |

## 5. 判读办法（先看证据，再归因）

- **模型侧线索**：`model_response.calls[].arguments` 本身格式坏、工具名/坐标/按键不合法、缺失必要信息、计划步骤 ID 非法；或者画面证据充分却反复点错目标/提前 `done`。
- **执行/感知侧线索**：模型调用合法且目标文本合理，却在 `ground_result` 被错误吸附、被 `blocked`/冲突，或 `action_error` 因 `STALE_FRAME`/焦点/输入失败，或 `action_attempt` 的动作与模型原意发生偏移。
- **完成判定冲突**：`completion_check` 里是 `ledgerPending`（看 `plan_update` 的清单状态）、`windowIssue`（窗口核对）、`taskIssue`（动作轨迹/证据）还是 `doubtful` 复核；再看 `tool_result` 告诉模型的 `ok:false` 原因。这样能区分“模型没更新清单/提前 done”与“本地证据误判导致正常操作被驳回”。
- **时延相关**：用 `t` 比较从 `audio_committed`/`tool_result` 到下一个 `model_response` 的间隔，以及 `action_error` 的 `STALE_FRAME` 前是否等待过久。执行器慢、截图结算慢、纠错退回过久都会在这里显现。
- 报告里的总览只是统计；具体归因要结合同一条 `responseSeq` 下的原始调用、本地动作和证据。一个 `STALE_FRAME` 可能是守卫正确拦截，也可能是本地处理太慢造成的误拦，需要看时间与当时画面。
