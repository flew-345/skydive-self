# Skydive DeepSeek 增强版

Windows x64 语音桌面助手。千问处理语音和插话，DeepSeek V4.1 Flash 根据转写、屏幕画面及近期操作记录决定下一步和是否完成。两个模型共用阿里云百炼北京地域的 API Key。

增强版在 [DeepSeek 版](https://github.com/flew-345/skydive-self/tree/skydive-self-deepseek) 的基础上改进了视觉记忆和操作反馈。主控能回看近期画面、比较点击前后的局部变化，并在需要时重新放大观察。悬浮条新增独立的退出通道。

## 运行

安装 Node.js 22.12 或更高版本，在 Windows PowerShell 中运行以下命令。

```powershell
npm.cmd ci
npm.cmd start
```

1. 如果已有其他版本运行，请先退出。点击悬浮条的钥匙图标填写 API Key，确认该 Key 可调用语音和桌面主控两个模型。
2. 选择千问 3.8 Flash 时请填写北京地域的 `ws-…` 业务空间 ID。千问 3.5 Plus 路径使用默认接入点。环境变量 `SKYDIVE_QWEN_MODEL` 和 `SKYDIVE_QWEN_WORKSPACE_ID` 可覆盖保存的语音设置。
3. 点击麦克风，看到“正在听”后说出任务。可在悬浮条查看进度、暂停或继续。按 **Esc** 停止当前会话。
4. 点击悬浮条右侧的 **×** 退出助手。若按钮提示中显示 **Ctrl + Shift + F11**，也可以使用这个全局快捷键退出。

## 执行和反馈

- [会话协调](src/turn/desktop-turn.mjs)管理发言、交接与生命周期。[语音分流](src/main/speech-input.mjs)和[桌面决策](src/provider-broker/deepseek-desktop.mjs)使用不同通道。历史脚本仍可从 `qwen.mjs` 导入 `QwenTurn`。
- [坐标换算](src/provider-broker/desktop-coordinates.mjs)读取实际发送的最新全屏 JPEG 宽高，分别说明横纵坐标如何换算到 0～1000。局部放大图和历史图仅供参考。桌面请求日志记录帧号、发送尺寸和显示缩放比例，便于排查落点偏差。
- [本地视觉](src/main/vision-feed.mjs)采集主屏，维护近期画面，支持局部放大、回看事件和比较操作前后。点击、滚动等动作后会短暂观察页面变化，再挑选反馈画面。
- [观察记录](src/vision/observation-history.mjs)区分曾放大过的范围、局部与全屏的编码变化以及取图失败。主控可请求决策参考图前 15 秒内的画面。普通缓存保留上限 21 秒，仍受内存、帧数和前台窗口变化影响。默认 Windows x64 压缩模式中，开口附近的一张高分辨率参考图最多保留 60 秒，之后仅保留这张图的压缩预览，直到本轮结束、前台窗口或显示环境改变。主控可以请求回看。图片只在内存暂存。非压缩模式的起声图仍为 60 秒。
- 主控收到可恢复的网络错误或无效回复时，可在原响应期限内重新取屏并请求一次，可能增加一次 API 用量。不会重放已派发的操作。认证、额度、限流等错误不自动重试。
- [最近操作记录](src/agent/turn-context.mjs)包含点击落点和前台窗口切换线索。证据不足时，同一个 DeepSeek 主控可能重新核对结果。

**请在可撤销的任务上试用，操作时保持在场。** 隐藏按钮、页面重排、相似窗口和弹窗都可能导致误点、重复操作或误报完成。请核对实际界面，尤其是关闭、删除和提交等操作。

## 数据与费用

开启会话后，语音会发送到千问，任务转写、屏幕画面和相关操作信息会发送到 DeepSeek，云端调用会产生费用。请避开含敏感信息的界面。API Key 使用 Electron 的 `safeStorage` 加密后保存在本机。

设置中可定位本地任务日志。勾选“本机明文记录对话”后会写入 `dialogue.jsonl`，取消勾选后已有记录仍会保留。不要公开密钥、对话或未经检查的诊断文件。

## 检查与打包

源码仓库的[维护地图](ARCHITECTURE.md)列出了点击链路、状态归属、日志排查入口和已知限制。

```powershell
npm.cmd run build
npm.cmd run test:replay
.\build-dist.ps1
```

`build` 运行语法、类型、模块依赖检查和离线测试。`test:replay` 单独运行使用模拟语音、画面和模型响应的桌面回归测试，无需 API Key。打包脚本生成 x64 安装版、便携版及校验文件，输出到 `release`。仓库中 0.5.x 的交接文档、基准数据和旧版测试工具仅供历史参考。
