# Windows x64 交付

当前源码版本为 0.5.3。交付机器上的便携版为 `release/Skydive-Self-0.5.3-portable.exe`，安装包为 `release/Skydive-Self-0.5.3-x64.exe`。0.5.1 和 0.5.2 的原始包已保留。0.5.3-rc.1 仅为中间实验构建。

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
| Skydive-Self-0.5.3-portable.exe | `d82b4d92bb8b8d74bf5b7f25cf8a8088e430c55dca61bf0980bac60f90221df1` |
| Skydive-Self-0.5.3-x64.exe | `0c9701c561882b599fdc57fdebcf6a03486c9baf4e636e6cbcdc5139dfe6ddb6` |

已用独立数据目录启动并关闭便携版。已验证便携版实际解压的 app.asar 与通过模拟界面测试的归档哈希相同。安装程序未执行。详见 [使用说明](README.md)、[千问实测](BENCHMARK-0.5.3.md) 和 [后续计划](ROADMAP.md)。
