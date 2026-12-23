# Skydive Self 0.5.16 配置功能与验证交接

更新：2026-12-23 · Windows x64 · 已提交并推送至 `main`（`fbffac4`）。

后续进度统一维护在仓库根目录 `IMPROVEMENT-BOARD.md`，并同步到 [GitHub Issue #1](https://github.com/flew-345/skydive-self/issues/1)。2026-12-23 已加入真实 Qwen3.8 Flash WebRTC 合成探针 `tools/probe-webrtc.mjs`；探针确认连续音视频和 VAD 对话可用，同时发现工具 `function_call_output + response.create` 续答不会带入等待期间的新视频帧，因此 0.5.16 默认主链路仍保留 WebSocket，详细证据与升级决策见工作区 `docs/skydive-self-realtime-options-2026-12-23.md`。

本版在已推送的 0.5.15（`1e53ee4`）之后，只增加模型选择与业务空间配置，不修改实时对话、视觉预检或完成证据逻辑。

## 1. 功能与行为

- 悬浮条从 224×66 调整为 284×66，在状态文字与钥匙图标之间新增当前模型徽标（`3.8 Flash`、`3.5 Plus`，自定义环境变量模型显示“自定义”）。点徽标或钥匙打开同一配置面板；对话进行中徽标与钥匙禁用，避免中途切换模型。
- 配置面板从 348×244 调整为 360×350，新增强制选择：
  - `Qwen 3.8 Flash（推荐）` → `qwen3.8-omni-flash-realtime`
  - `Qwen 3.5 Plus（旧版）` → `qwen3.5-omni-plus-realtime`
- 业务空间输入框与模型联动：
  - 选择 3.8 Flash：输入框启用且必填；显示 `3.8 Flash 必填`，校验为 3–65 位字母数字/连字符且不能以连字符开头，接受 `llm-…`（默认空间）或 `ws-…`（子空间）形式。
  - 选择 3.5 Plus：输入框禁用、不需要填写；显示 `3.5 Plus 不需要`。已有的有效业务空间值仍随表单保留，便于切回 Flash。
- 业务空间是什么：阿里云百炼中用来隔离模型、应用、成员、权限与额度的业务容器，不是第二个密钥。`Workspace ID` 是它的唯一标识，也是北京地域部分模型专用域名的一部分。官方说明：[获取 APP ID 和 Workspace ID](https://help.aliyun.com/zh/model-studio/obtain-the-app-id-and-workspace-id)。
- 怎么看自己的 ID：
  1. 登录[百炼控制台（北京）](https://bailian.console.aliyun.com/cn-beijing)，页面右上角当前业务空间对话框可直接查看、复制业务空间 ID。
  2. 需要查看全部业务空间：用主账号或获授权子账号进入“业务空间管理”，在 Workspace ID 列复制；官方示例为 `llm-xxxxxxxxxxxxxxxx`（默认）或 `ws-xxxxxxxxxxxxxxxx`（子空间）。
  3. 已安装百炼 CLI 时可运行 `bl workspace list`；OpenAPI 为 ListWorkspaces。
  - API Key 应与目标业务空间匹配，并具备目标模型权限与额度；保存配置只做本地格式校验，不在保存时请求百炼。
- 新装/未保存 Key 的默认界面选 3.8 Flash（推荐），要求先填业务空间；旧版仅有 Key 的配置打开时显示 3.5 Plus，仍可运行，不会被悄悄改名成 Flash；旧版只有 `qwen.workspace` 的配置继续解释为隐式 Flash。

## 2. 保存语义与兼容性

- 新纯配置模块 `src/agent/model-config.mjs`：集中定义模型常量、标签、业务空间/模型规范化、有效运行时解析与界面默认选择。`qwen.mjs` 共用模型常量。
- 首次保存写入：
  - `%APPDATA%\skydive-self\qwen.key`：仍用 Windows `safeStorage` 加密，明文不写盘、不进日志。
  - `qwen.model`：标准模型 ID。
  - `qwen.workspace`：合法业务空间 ID；Plus 留空时移除旧 workspace 文件，已有有效值则保留。
- 已保存 Key 后再次打开面板：Key 输入框清空且非必填；API Key 留空保存只更新模型/业务空间，原密文逐字节不变；填新 Key 才重新加密替换。保存按钮文案为“保存设置”，新装为“保存配置”。
- 保存 IPC 从字符串改为 `{key, model, workspace}` 对象，`src/preload/index.cjs` 原样转交。主进程对模型白名单、业务空间格式/必填、API Key 格式与保存上下文（可信渲染器、面板打开、非对话中、未退出）全部复核后才写入；失败返回错误码。`workspace_required`、`workspace_invalid` 等错误在面板内显示并聚焦对应输入框。
- 运行时 `resolveQwenConfig`：
  - Flash + 有效空间 → 业务空间绑定地址、Flash；
  - 显式 Plus → 旧通用地址、Plus；即使文件里仍保留业务空间，也不会把 Plus 拼到业务空间专用域名；
  - 旧安装无模型选择但有空间 → Flash；无空间 → Plus；
  - 环境变量 `SKYDIVE_QWEN_MODEL`、`SKYDIVE_QWEN_WORKSPACE_ID` 仍优先于文件；徽标显示实际生效模型，界面提示被环境变量覆盖，保存文件后需移除覆盖才生效。
- 不保存 Key 到 Git；不把本机业务空间 ID 或任何真实凭证写入源码、文档、测试夹具。测试使用 `ws-demo-12345` 等纯虚构值。

## 3. 验证

- `npm.cmd run build`：语法/类型检查通过，**98 项测试全部通过**（原 94 + 4 项模型配置）。
- 新增 `tests/model-config.test.mjs`：验证业务空间裁剪/允许格式/非法格式、新装默认 Flash、旧仅 Key 默认 Plus、Flash 必填空间、显式 Plus 走旧地址、旧 workspace-only 兼容、环境变量优先级和自定义模型兼容。
- `npm.cmd run test:replay`：23 条 CHECK 0。
- `npm.cmd run test:vision`：原有隔离动态视觉探针全部通过。
- 开发版与打包版 `tools/smoke.mjs` 均通过。隔离用户目录下实际走 UI：
  - 初始默认 Flash，业务空间输入启用必填；
  - 只填假 Key 不填空间保存 → 显示业务空间错误，`qwen.key`/`qwen.model` 未写入；
  - 填带空格非法值 → 显示格式错误，仍不写文件；
  - 填虚构 `ws-demo-12345` + 假 Key → 保存成功，Key 密文不含假明文，`qwen.model` 为 Flash，`qwen.workspace` 正确，徽标 `3.8 Flash`；
  - 假 WebSocket 捕获实际连接为 `wss://ws-demo-12345.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime`（未联网）；
  - 重开设置 Key 为空、非必填，模型/空间回填；切 Plus 后空间控件禁用，不填 Key 保存成功，Key 密文不变，模型文件变 Plus、空间保留、徽标 `3.5 Plus`；
  - 从徽标重开，切回 Flash 清空空间保存被拒且旧配置不变；补回空间后不填 Key 保存成功，模型回 Flash、徽标恢复；反复取消不改变 Key 密文。
- 打包：`release/0.5.16/` 含 `win-unpacked`、安装包、便携版、blockmap、yml、`SHA256SUMS.txt`。包内版本 0.5.16；修改的 README、`src` 文件与工作区 SHA256 一致（构建器会重写精简 `package.json`，其哈希自然不同）；打包版 smoke 通过。
  - 便携版 SHA256：`46bd40a0b6abe0cf953b719f64244b27f59a9529078a0fe231476139cb58c623`
  - 安装包 SHA256：`0d5d98d8c02376749fd0f69f5c267a83fd1c397e4887024627285c30ae796a98`
- 界面截图已人工查看：新装的 Flash 表单、Plus 禁用空间状态、紧凑悬浮条徽标均无截断；截图仅保存在系统临时目录，不进入仓库。

## 4. 未验证与后续

- 本轮未使用真实 API Key 做保存后实连，也没有验证用户账号的 Key 是否属于填写的业务空间、是否已开通 Flash、余额/额度是否足够；真实连接时百炼仍可能以鉴权、配额或模型不可用拒绝。
- 保存只做格式校验，不做在线握手或付费探测；若需更友好的首次配置，可后续加“测试连接”按钮，但必须明确会产生少量的请求/额度。
- 没有在另一台干净 Windows 机器上手工安装验证；打包版只在隔离 Electron 冒烟中用假凭证/假 WebSocket 验证。
- 旧的 Plus 模型价格/能力差异未改；用户主动选择 Plus 才使用旧模型。官方控制台菜单可能随阿里云更新，本交接记录的是 2026-12-23 官方帮助文档路径。
- 本版已提交并推送至 `main`（`fbffac4`）；`release/` 继续由 `.gitignore` 排除。提交说明已列出模型选择/空间配置行为、Key 保留与隐私影响、98 项测试/23 回放/视觉探针/打包 smoke 结果，以及未实连和未干净机验证项。
