# Windows x64 交付

当前源码版本为 0.5.4。交付机器上的便携版为 `release/0.5.4/Skydive-Self-0.5.4-portable.exe`，安装包为 `release/0.5.4/Skydive-Self-0.5.4-x64.exe`。0.5.1、0.5.2、0.5.3 的原始包已保留。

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
| Skydive-Self-0.5.4-portable.exe | `d59705ee7fa1cbcf0ebf07001c81b77f43a39d30b1fecd4e7d7780cc94474932` |
| Skydive-Self-0.5.4-x64.exe | `036b0a56dae4d9a8aae95fc6ff26de3eea354100d0c77cd1a9c261aebdf75c91` |

0.5.4 归档已通过模拟界面冒烟测试；并用本机 App 已保存的密钥对 `qwen3.8-omni-flash-realtime` 的北京业务空间绑定地址完成 `session.created` 握手（未发送音频、未生成内容）。安装程序未执行。0.5.3 的历史实测基于 `qwen3.5-omni-plus-realtime`，详见 [使用说明](README.md)、[千问实测](BENCHMARK-0.5.3.md) 和 [后续计划](ROADMAP.md)。
