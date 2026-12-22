# Skydive Self 0.5.3 开发交接

> 最新版本（0.5.12）的详细状态、四大平面评估、已知限制与下一步计划见 [0.5.12 交接与优化计划](HANDOFF-0.5.12.md)。本文件保留 0.5.3 的原始交接内容。

**接手后的第一项工作是复现“目标窗口正确，但输入焦点错误”。** 先用隔离窗口验证焦点判断，再碰真实应用。具体用例和验收标准见 [下一阶段计划](ROADMAP.md)。

## 当前基线

这是 Windows x64、以中文语音控制主屏的 Electron 应用。用户重视简洁悬浮条、双行字幕、虚拟光标、开口打断、低延迟。默认直接连接千问实时模型。后续优先做本地核对，避免让每条短口令额外经过 ASR 或规划模型。

| 版本 | 如何找到 | 交接重点 |
|---|---|---|
| 0.5.1 | [65efeaf](https://github.com/flew-345/skydive-self/commit/65efeaf2e08a775b57353a58fadafc52e970bf77) · [诊断](RELIABILITY-0.5.1.md) | 原始回归基线。连续纠错没有随进展清零，普通文字收尾可能绕过检查 |
| 0.5.2 | 本地发行归档 · [改进记录](RELIABILITY-0.5.2.md) | 本地进度与完成检查、控件定位、限制错误窗口输入。没有独立 Git 提交 |
| 0.5.3 | 本次主分支源码 · [实测报告](BENCHMARK-0.5.3.md) · [18 条数据](bench-0.5.3.jsonl) | 增加会话切换、按唯一按钮名定位、语音期间静态帧去重和错误分类 |

两个历史报告描述当时的行为。0.5.3 已修改转写的用途和跨会话逻辑。此前参考了 [Freefall 的完成检查与定位设计](RELIABILITY-0.5.2.md#设计取舍)，本项目使用自己的 Windows UIA 和千问链路。

**0.5.4 默认模型切换：** 主进程优先读取本机用户目录的 `qwen.workspace`（或环境变量 `SKYDIVE_QWEN_WORKSPACE_ID`），有北京业务空间 ID 时默认使用 `qwen3.8-omni-flash-realtime` 的业务空间绑定地址；没有业务空间配置时回退到 `qwen3.5-omni-plus-realtime` 的旧地址。可用 `qwen.model` 或 `SKYDIVE_QWEN_MODEL` 覆盖模型，便于回退。0.5.3 的真实测试数据仍是基于 `qwen3.5-omni-plus-realtime` 的历史基线。

**0.5.5 任务清单与遥测：** `desktop_action` / `open_apps` 支持可选 `plan` 元数据（`goal`、`steps`、`active`、`done`）；`TaskLedger` 保存版本化清单并驱动右上角只读清单窗口。用户中途打断时，旧清单会作为背景上下文带入新连接，模型可修订后继续；新任务会重置清单。`TaskTelemetry` 把隐私安全的动作类/效果/停止码写入用户目录 `trace.jsonl`。真实场景的失败分类、证据模型和恢复策略仍是下一步。

**0.5.6 观测与共享修复：** 清单窗口可拖动；纠正日志增加 `MULTIPLE_CALLS / INVALID_ACTION / LABEL_UNRESOLVED / INVALID_PARAMS / GROUNDING_BLOCKED / TARGET_REQUIRED / REPEATED_UNCHANGED` 等原因码；输入派发异常记录动作和异常摘要；连接中止区分 `USER_CANCEL / INTERRUPTED_BY_USER / APP_QUIT`。窗口内容保护默认关闭并可用 `SKYDIVE_CONTENT_PROTECTION=1` 开启，以解决腾讯会议看不到字幕悬浮层与虚拟光标的问题；关闭后模型截图可能看到自己的悬浮层，这是后续要单独处理的捕获隔离问题。

**0.5.7 回归修复：** `finishReply` 增加任务账本完整性检查，`done` 在清单仍有未完成步骤时会被驳回；继承任务提示改为默认保留并合并旧步骤，只有用户明确取消或另起任务才替换。`SpeechGate` 在 busy 状态要求至少 5 个连续高阈值块（约 500ms），降低音乐/环境声/回音导致的误打断。API 错误现在记录 `api_error.code/message`；长任务第 8 步轮换后的错误下次可直接从 trace 看到服务端错误码。

**0.5.8 清单持久化与 VAD 恢复：** 主进程只在清单完成、明确取消或明确更改时替换/清空 `TaskLedger`；未完成清单在用户插话、追加要求、模型轮换后仍保留。`TaskLedger.updatePlan` 默认合并旧未完成步骤并保留旧目标，只有检测到明确更改/取消词或新任务时才替换。`complete()` 不再向已追加音频的实时连接发送 semantic_vad 的 `session.update`（服务端会报 `turn_detection.silence_duration_ms cannot change after audio append`）；任务结束后下一次语音用新连接重新启用语义 VAD。**0.5.8 仍需真实测试清单持久化和长任务完成后的新语句行为。**

**0.5.9 故障上下文与计划兼容：** `TaskTelemetry` 在 `end / correction / plan_invalid / api_error / input_failed / capture_failed / guard / complete` 事件里自动附带最近 8 条前序事件；纠错记录增加 `detail`，计划无效记录 `reason` 和 `planShape`，捕获失败记录异常摘要。`normalizePlan` 兼容对象步骤（`text/title/name/description`）、`completed/current`、目标别名和 JSON 字符串。真实日志显示 0.5.8 仍有大量 `GROUNDING_BLOCKED / LABEL_UNRESOLVED / TARGET_REQUIRED` 和 `plan_invalid`；地面/定位容错和清单为何被清空（如取消词命中）还需用新日志确认。

**0.5.10 输入焦点校验：** `uia-helper.ps1` 增加只读 `focus` 命令（不读取字段值，只返回控件类型、位置、密码/只读/焦点状态）；`UiaBridge.verifyFocus` 在派发 `type`/`CTRL+V` 前检查焦点，带点击锚点时要求焦点控件包含落点，最多重试约 360ms；`perform` 在输入派发前抛出 `FOCUS_CHECK`，`QwenTurn` 收到后把原因返回模型并清掉重复动作保护，让模型重新点击目标输入框。UIA 定位增加具体阻断码并按 `SNAP_TYPES` 支持唯一列表项/菜单项标签定位。下一步仍需处理真实日志中的 `GROUNDING_BLOCKED` 策略级恢复和富证据。

**0.5.11 恢复预算与焦点证据：** `perform` 在输入后返回 `focus` 校验结果，`QwenTurn` 把 `focusVerified/focusType` 放入工具结果并写入 `focus_verified` trace。纠错预算改为按失败动作签名（忽略 `plan` 元数据）分别计数：同一失败动作最多 3 次，但换目标/换动作/换参数会开启新的恢复尝试；总纠错上限 12 次。`correction` trace 增加 `total` 字段。真实桌面上的定位候选、隐藏菜单、托盘和结果语义证据仍是下一步。

**0.5.12 窗口存在性与字幕遮挡：** `uia-helper` 增加只读 `windows` 命令，`UiaBridge.windows` 和 `QwenTurn.windowIssue` 对“关闭/退出某应用”检查目标窗口是否仍存在，对“打开/启动某应用”检查目标窗口是否出现；只记录 `window_check` 的匹配数量。字幕悬浮层背景降低不透明度、尺寸缩小；收到语音提交进入执行时主进程隐藏 overlay，显示点击/指针时隐藏字幕盒，避免遮挡操作目标或污染模型截图。仍需真实测试窗口标题匹配、隐藏托盘应用和字幕在会议共享中的表现。

## 从一条语音跟到执行结果

| 环节 | 代码与调试入口 | 需要保留的行为 |
|---|---|---|
| 拾音、字幕、打断 | [UI](src/ui/app.mjs)、[SpeechGate](src/agent/speech-gate.mjs)、[主进程](src/main/index.mjs) 的 beginUtterance、cancel | 本地检测起声并保留开头。说话打断应取消旧动作，Esc、锁屏和休眠都要停止。停止后迟到回包不能操作桌面 |
| 会话 | [QwenTurn](src/provider-broker/qwen.mjs) 的 receive、respond、observe、complete | 首轮由服务端 semantic_vad 自动提交。工具执行后临时切到手动模式，用静音 PCM 和新画面提交续轮，完成后恢复 VAD。不要为首次自动提交再发一次 response.create |
| 参数和启动 | [动作规范化](src/agent/model-action.mjs)、[校验](src/agent/action-validator.mjs)、[启动请求](src/agent/launch-request.mjs)、[启动器](src/main/launcher.mjs) | 保留字段和快捷键白名单，启动未确认即暂停。模型提供的应用名称不能当命令或路径执行 |
| 点击 | [UIA](src/native/uia.mjs)、[辅助进程](src/native/uia-helper.ps1)、[桌面动作](src/main/desktop.mjs)、[Windows 输入](src/native/windows-input.mjs) | 模型坐标为 0–1000，Electron 窗口坐标为 DIP，UIA 为物理像素。只有标签时用新鲜完整快照查找唯一同名、启用、非敏感的小按钮。重名、截断和单轴缺失均不能猜 |
| 完成检查 | [任务进度](src/agent/task-progress.mjs)、[画面变化](src/agent/screen-effect.mjs)、QwenTurn.finishReply | 区分动作已发出、局部变化、用户目标达成。普通收尾与 done 共用检查。ask 可直接询问。弱证据下避免重复输入或提交 |

### 最容易回归的会话边界

实测第九个输入提交曾返回 `Turn queue overflow: capacity=8`。8 是本次接口观察值，和本地单任务最多 60 个动作是两个计数。语音与动作后的手动提交都占输入轮次。纯参数纠正的 response.create 不等于新提交。

1. 在工具边界达到容量时，保留本轮状态并切换连接。旧连接的迟到事件应忽略。缺少完整转写或转写超过 1200 字符时会暂停。
2. 新连接先进入手动模式。复查显示器和前台句柄，重新抓图。交接内容包括完整语音转写、步骤数、最近至多 16 条操作摘要和未完成类别。不会重传原始语音或单独复制 type 的内容。语音转写、控件名称和画面仍可能含用户信息。
3. 根据新画面继续或结束。不要仅因切换就重发上一次动作。限额、认证失败、断网、用户打断不属于自动续跑条件。正常对话在输入轮次耗尽后可能失去之前的聊天上下文。
4. 修改前后检查 [会话测试](tests/qwen-vad.test.mjs) 和 [动作测试](tests/qwen.test.mjs)。特别关注切换期间打断、焦点变化、旧连接关闭和第二次切换。

## 建立可复现环境

在 Windows x64 的仓库根目录运行。使用 Node.js 22.12+，本次本机为 24.16.0。全新克隆先运行 npm.cmd ci，已有可用依赖时可直接测试。以下均为离线检查，后两个窗口测试需要交互式桌面。

~~~powershell
npm.cmd run build
npm.cmd run test:replay
node tools/summarize-bench.mjs bench-0.5.3.jsonl
.\node_modules\electron\dist\electron.exe tools/smoke.mjs
.\node_modules\electron\dist\electron.exe tools/probe-controls.mjs
~~~

0.5.3 基准为 50 项测试、23 条故障回放，CHECK 为零。smoke 使用临时用户目录、模拟音频和模拟 WebSocket，检查设置、字幕、停止和 Esc。probe-controls 使用真实 UIA，只向独立测试页面派发事件。窗口测试不要设置 ELECTRON_RUN_AS_NODE。

### 真实 API 测试与费用

[测试窗口](tools/bench-window.html) 与 [评测器](tools/live-bench.mjs) 只使用合成音频和测试页。生成语音需要 Windows PowerShell 5.1、System.Speech 和中文语音包。离线模式也读取生成的 WAV 文件。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\make-bench-voice.ps1
.\node_modules\electron\dist\electron.exe tools/live-bench.mjs dev:route --offline-replay
~~~

**去掉 --offline-replay 就会调用计费接口。** 评测器从进程环境读取 QWEN_REALTIME_API_KEY，桌面应用则通过 Electron safeStorage 读取本机 qwen.key。不要把密钥写进脚本、命令历史、文档或提交。要跑真实测试时先确认额度和本次测试范围，先跑一项，再按需串行扩展。

~~~powershell
.\node_modules\electron\dist\electron.exe tools/live-bench.mjs dev:small
.\node_modules\electron\dist\electron.exe tools/live-bench.mjs dev:dense,dev:small,dev:route,dev:form,dev:wizard,dev:extended
~~~

各场景为密集按钮、小按钮、8 城市、活动表单、9 步向导和 16 城市。评测器有 20 步和 85 秒的单项限制。对比时分开统计未接收语音的连接失败、已派发点击命中、页面达标、正常回复和停声到首动作。工具可能在配额受限时提前结束，必须核对输出条数。0.5.3 的 4/4 长任务达标只来自四个受控场景，每项一条有效记录。真实全屏捕获与系统输入仍待验证。

## 构建与归档

Git 忽略 release/、tools/live-data/、本地密钥和日志。新克隆可直接测 dev。v51、v52、v53 依赖本机已有的完整打包目录，包括 app.asar.unpacked。v51 读取 release/win-unpacked，v52 和 v53 分别读取 release/0.5.2/win-unpacked、release/0.5.3/win-unpacked。旧的 rc 是中间实验包。

**保留 v51 对照时不要直接执行默认 build-dist.ps1**，它会重建 release/win-unpacked。下面的命令用独立目录打包，先确认目标目录未被占用。替换目录名后可为下一版本沿用。

~~~powershell
$env:SKYDIVE_ELECTRON_DIST = (Resolve-Path node_modules\electron\dist).Path
npm.cmd run dist:win -- --config.directories.output=release/check-build
.\node_modules\electron\dist\electron.exe tools/smoke.mjs "$PWD\release\check-build\win-unpacked\resources\app.asar"
Get-FileHash release\check-build\*.exe -Algorithm SHA256
~~~

交付时核对 package.json、package-lock.json、README、[交付清单](DELIVERY.md) 和实际文件名。仓库源代码推送与发布 GitHub Release 是两项独立操作。
