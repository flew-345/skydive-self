# Skydive Self 0.5.17 诊断构建交接

日期：2026-12-23（Asia/Shanghai）

平台：Windows x64

状态：**本地构建并已提交版本号/打包文档，尚未推送**。

## 本版内容

功能提交 `47192b6`（`Add opt-in diagnostics for model/executor attribution`）在 0.5.16 之上增加详细诊断日志和报告工具；本版只把版本号升至 0.5.17 并记录打包结果。模型、提示词、工具协议、动作逻辑与 0.5.16 相同。

- `SKYDIVE_DIAGNOSTICS=1` 时另写 `%APPDATA%\skydive-self\diagnostics.jsonl`；默认关闭。
- 记录每次 `model_response` 的文本、工具调用、原始参数、`status`、`usage`、`rawResponse`。
- 用同一 `responseSeq` 串联路由、计划更新、UIA 定位、动作尝试/错误/返回、证据、TaskProgress、回传 tool result、完成检查/判定、纠正原因、启动与结束。
- `npm.cmd run diagnose:report -- --last 5` 生成分命令表；`--full` 展开完整时间线；`--json` 可机读。
- 完整说明见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。日志包含敏感明文（转写、模型文本、参数等），仅限本地授权测试。

## 打包产物

目录：`release/0.5.17/`（`win-unpacked`、安装包、便携版、blockmap、`latest.yml`、`builder-debug.yml`、`SHA256SUMS.txt`）。根目录 `release/` 同步为最新 0.5.17 构建产物。

| 产物 | 大小（字节） | SHA256 |
|---|---:|---|
| `Skydive-Self-0.5.17-portable.exe` | 116,200,903 | `cb3a9c669118d30a6b843b757f76b259b03d7a32162a211d007861b8f0e74dae` |
| `Skydive-Self-0.5.17-x64.exe`（安装包） | 116,409,185 | `5babac5927ba62ad835b97a26c33338f00c3d08c8ffb47a9dbcfe0a5a459c09d` |

`release/0.5.17/SHA256SUMS.txt` 含两条对应校验和。

## 验证

- 打包前 `npm.cmd run build`：语法检查 28 个运行时文件、TypeScript 检查通过，**102/102 测试通过**。
- `npm.cmd run test:replay`：**23 条，CHECK 0**。
- 包内核对：`app.asar` 中 35 个 `src` 文件与工作区逐字节一致；包内 `package.json` 版本 `0.5.17`；包含 `task-diagnostics.mjs`、更新后的 `qwen.mjs`/`main/index.mjs`。
- 对打包 `app.asar` 运行隔离 Electron `tools/smoke.mjs`（开启 `SKYDIVE_DIAGNOSTICS=1`）：通过；写入诊断 JSONL 并可由 `summarize-diagnostics` 报告读取。
- 实际启动 `release/0.5.17/Skydive-Self-0.5.17-portable.exe`（`--user-data-dir` 指到临时隔离目录、开启 `SKYDIVE_DIAGNOSTICS=1`）：应用主窗口 `Skydive Self` 出现，生成 `diagnostics.jsonl` 首条 `run_start.version = 0.5.17`；测试后已结束进程。没有读取或改动真实用户目录的密钥。
- 本版没有新增真实千问 API 调用；真实长任务/复杂任务表现仍待用户按 `DIAGNOSTICS.md` 用真实 API 测试。
