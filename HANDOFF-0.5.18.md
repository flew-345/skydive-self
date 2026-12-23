# Skydive Self 0.5.18 默认诊断版交接

日期：2026-12-23（Asia/Shanghai）

平台：Windows x64

状态：**本地构建并已提交版本号/文档，尚未推送**。

## 本版改动

0.5.17 的详细诊断日志需要显式带 `SKYDIVE_DIAGNOSTICS=1` 才开启；直接双击便携版只会写旧的 `trace.jsonl`。测试时本轮因此缺少模型原文和执行细节。

0.5.18 将详细诊断改为**默认开启**：直接启动应用或双击便携版就会写 `%APPDATA%\skydive-self\diagnostics.jsonl`；需要关闭时，在启动前设 `SKYDIVE_DIAGNOSTICS=0`（也接受 `false` / `off`）。日志包含命令转写、模型原文/工具参数、定位/守卫/执行/证据细节，属于本地敏感明文，测试后请自行清理。

模型、提示词、工具协议和动作逻辑与 0.5.17 相同。完整用法和字段说明见 [DIAGNOSTICS.md](DIAGNOSTICS.md)。

## 打包产物

目录：`release/0.5.18/`（`win-unpacked`、安装包、便携版、blockmap、`latest.yml`、`builder-debug.yml`、`SHA256SUMS.txt`）。根目录 `release/` 同步为 0.5.18。

| 产物 | 大小（字节） | SHA256 |
|---|---:|---|
| `Skydive-Self-0.5.18-portable.exe` | 116,200,892 | `74d8333703b9dddedaa44ad01000eeb483871f98d836a0b290d53e0010da124d` |
| `Skydive-Self-0.5.18-x64.exe`（安装包） | 116,409,185 | `d8d9ddf1e5185a536c4a1098c4c342537bda907cedca4245c56f9fc5bc7ba441` |

## 验证

- `npm.cmd run build`：语法检查 28 个运行时文件通过，TypeScript 通过，**102/102 测试通过**。
- 包内核对：`app.asar` 35 个 `src` 文件与工作区逐字节一致；包内 `package.json` 版本 `0.5.18`。
- 打包 asar 的隔离 smoke 在**未设置 `SKYDIVE_DIAGNOSTICS`** 时通过，并实际写出 `diagnostics.jsonl`。
- 实际启动 `release/0.5.18/Skydive-Self-0.5.18-portable.exe`（临时隔离 user-data-dir，**未设置任何 SKYDIVE 环境变量**）：出现 `Skydive Self` 窗口，自动生成 `diagnostics.jsonl`，首条 `run_start.version=0.5.18`。测试后已结束进程。
- 没有新增真实千问 API 调用。0.5.17 测试期间丢失的模型原文无法从旧 trace 恢复，需要 0.5.18 重跑才有。
