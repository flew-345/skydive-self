# Skydive Self 0.5.19 指令复盘版交接

日期：2026-12-23（Asia/Shanghai）

平台：Windows x64

状态：**已提交并推送到 `origin/main`**（发布提交 `b494e02`）。

## 本版改动

0.5.18 已把详细诊断改为默认开启。0.5.19 在其上补全“每一句用户指令”的独立证据：

- 默认（仍可直接双击启动）在 `%APPDATA%\skydive-self\` 下同时写：
  - `diagnostics.jsonl`：模型原文/工具参数与执行链路的完整时间线；新增 `command_draft` 识别增量。
  - `commands.jsonl`：每句语音指令一条紧凑记录，`type:"user_command"`，含 `at/runId/taskId/turnId/commandSeq/model/version/text/final/source`。
- ASR 定稿到达时记 `final:true, source:"asr-final"`，即使定稿在 response/complete 之后迟到也能记入（旧逻辑在 phase=ready 或 transcribed 后直接丢弃转写事件）。
- 若本轮在 ASR 定稿前就 `complete()` 或 `end()`，会把最新识别草稿记为 `final:false, source:"asr-draft"`，保证指令不凭空消失；随后如收到定稿，同一 `turnId` 再追加一条 `final:true`。回看时优先取 `final:true`。
- `commands.jsonl` 上限约 4 MB，轮换为 `.1`；关闭开关仍是 `SKYDIVE_DIAGNOSTICS=0/false/off`（同时关闭详细日志和指令日志）。
- 这些文件包含用户语音转写等敏感明文，只留本地测试机，测试后清理。

完整字段及用法见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。

## 打包产物

目录：`release/0.5.19/`（`win-unpacked`、安装包、便携版、blockmap、`latest.yml`、`builder-debug.yml`、`SHA256SUMS.txt`）。根目录 `release/` 同步为 0.5.19。

| 产物 | 大小（字节） | SHA256 |
|---|---:|---|
| `Skydive-Self-0.5.19-portable.exe` | 116,201,463 | `e1da1cdda074b4aeb76fb82dbf7b6a22da5b53c8a726643df2a73fcee24485bc` |
| `Skydive-Self-0.5.19-x64.exe`（安装包） | 116,409,748 | `8d0d42d5a7c81026ef2aa06567214eb0735c7befb4d272b2f11423b8c1318727` |

## 验证

- `npm.cmd run build`：语法检查 28 个运行时文件、TypeScript 通过，**103/103 测试通过**（新增“定稿前 complete 时记指令草稿、迟到定稿仍被记录”测试）。
- `npm.cmd run test:replay`：23 条，CHECK 0。
- 包内核对：`app.asar` 35 个 `src` 文件与工作区逐字节一致；包内 `package.json` 版本 `0.5.19`。
- 打包 asar 的隔离 smoke 在未设置任何 `SKYDIVE_*` 环境变量时通过，并自动写出 `diagnostics.jsonl`。
- 实际启动 `release/0.5.19/Skydive-Self-0.5.19-portable.exe`（临时隔离 user-data-dir，未设置环境变量）：出现 `Skydive Self` 窗口，自动生成 `diagnostics.jsonl`，首条 `run_start.version=0.5.19`。
- 本次未调用真实千问 API；真实语音转写后的 `commands.jsonl` 需要在 0.5.19 中实测，单元测试已覆盖定稿/迟到定稿/草稿回退三条路径。
