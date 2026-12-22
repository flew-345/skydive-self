# Windows x64 交付

当前源码版本为 0.5.12。交付机器上的便携版为 `release/0.5.12/Skydive-Self-0.5.12-portable.exe`，安装包为 `release/0.5.12/Skydive-Self-0.5.12-x64.exe`。0.5.1 至 0.5.11 的原始包已保留。

release 目录受 .gitignore 排除，克隆源码后需自行构建。全新克隆可在 Windows x64 上运行以下命令。若当前工作区已有旧版打包对照，请按[交接说明](HANDOFF.md#构建与归档)使用独立输出目录，避免覆盖。

~~~powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:replay
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-dist.ps1
~~~

构建脚本生成本地 `release/SHA256SUMS.txt`。下表为本次原始交付包的 SHA-256，重新构建的二进制可能不同。

| 文件 | SHA-256 |
|---|---|
| Skydive-Self-0.5.12-portable.exe | `1d157b05f5d83661960495f7018b91e91fceaeb9d80b210bf7667e46ee7e5e11` |
| Skydive-Self-0.5.12-x64.exe | `d30831e7f16e4b7a98fa38d69784b0a462670a1148612b87738490049db83f02` |

0.5.12 归档已通过模拟界面冒烟测试，包含任务清单渲染检查；65 项单元测试和 23 条故障回放通过。安装程序未执行。0.5.3 的历史实测基于 `qwen3.5-omni-plus-realtime`，详见 [使用说明](README.md)、[千问实测](BENCHMARK-0.5.3.md) 和 [后续计划](ROADMAP.md)。
