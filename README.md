# Private AI Workspace

这个 Fork 保留了原有 Windows Dot 工作台，并增加了个人 Codex 直连和独立账号工作台。两个新入口使用各自的数据目录和服务进程，目前只监听回环地址。

| 用途 | Debian 用户服务 | 手动启动 | 权限和用量 |
| --- | --- | --- | --- |
| [个人版](docs/Debian.md) | `127.0.0.1:14310` | `pnpm start:local`，默认 4310 | 本人使用已登录的 Codex，网页没有登录保护 |
| [账号版](docs/Accounts.md) | `127.0.0.1:14311` | `pnpm start:private`，默认 4311 | 邀请注册、密码和动态码。登录后直接与 Codex 对话 |

**Windows 个人版**完成下方的本机安装后，可以双击 [Open-Personal.cmd](Open-Personal.cmd) 在浏览器打开本机工作台。启动器会复用已经运行的个人版。新启动时请保留窗口，按 Ctrl+C 停止。

**首次连接 Debian 账号版**时，在 Windows 双击 [Open-PAW.cmd](Open-PAW.cmd)，通过 SSH 登录后保持窗口打开，访问 [本机转发地址](http://127.0.0.1:14311/)。请在 15 分钟内输入启动窗口中的初始化码，设置管理员账号并绑定验证器。更多步骤见[首次使用](docs/Accounts.md#首次使用)。

**日常使用**时，手机、平板和电脑可通过 [Tailscale 私网 HTTPS](docs/Accounts.md#手机访问) 直连 Debian。配置常驻后，Windows 关机也不影响其他设备。管理员可在「账号安全 → 服务器状态」检查常驻、转发和代理，在「私网访问」复制网址或扫码。Windows 连上 Tailscale 后，可在项目目录运行 `.\Open-PAW.cmd --setup` 保存网址。此后双击优先直连，成功后窗口自动退出。

成员对话使用本机已登录的 Codex。命令默认不能联网。管理员可在「成员管理 → 管理 → 联网权限」为每个可信账号单独开启[公网访问](docs/Accounts.md#联网权限)。两种服务都没有配置公网入口。不要向成员提供个人版、系统 SSH 或 Codex 凭据。

## 启动与外观

- 点击 PAW 标志可重播启动动画。点击画面、按 Esc 或开始用键盘操作都可跳过。刷新网页、登录跳转和系统启用「减少动态效果」时会跳过自动播放。
- 右上角的半圆图标打开「外观」，可选择跟随系统、浅色或深色，切换主题色或关闭自动播放。动画和图标都由本站提供。
- 账号版全站最多同时处理 3 个不同对话，每人另可排队 2 条消息。同一对话按发送顺序回复，侧栏显示处理和排队状态。单条最多 12,000 字，无每日条数限制。侧栏「用量分析」展示近 7 天或 30 天的模型、对话、消息、Token、图片和[周额度估算](docs/Accounts.md#用量分析)。
- 账号版点输入框左下角的 **＋** 可[上传图片和文件](docs/Accounts.md#上传图片和文件)，也能拖入文件或粘贴截图。每条消息最多 12 个附件，合计 600 MiB。发送前可移除附件，上传中断后保留页面，再点发送即可继续。
- 账号版点输入框的图片图标，或在侧栏「图片」中选择「创建图片」。生成结果可以预览、下载或回到原对话。需要当前 Codex 账号和模型支持生图。
- 个人版和账号版都直接进入对话。账号版侧栏提供「账号安全」，管理员还能看到「成员管理」。手机点左上角展开侧栏，点右上角的书写图标新建对话。
- 在顶部切换模型，在输入框内选择思考强度。快捷提示只填入草稿。个人版在浏览器本地保存草稿，账号版的草稿只在当前页面内保留，刷新或退出后清空。
- 个人直连和账号版都不限制单轮对话时长，无需开启 **Persistent**。如需提前结束，个人版可在「任务记录」中点「中断」，账号版可在对话中点「停止」。
- 选择 **GPT-6.3-Astra** 后，思考强度最高可选 **Ultra**。打开 **Persistent** 开关可切换到持续推理，关闭后恢复之前的强度。
- Ctrl+K 或 ⌘K 定位到搜索框。按标题查找对话，回车打开第一项，Esc 清空搜索。Ctrl+Shift+O 或 ⌘⇧O 新建对话。文件页支持文件名搜索与状态筛选。
- 电脑按 Enter 发送，Shift+Enter 换行。触屏设备的回车默认换行，点箭头发送。已有消息时向上滚动，可点击浮动箭头回到最新消息。

已部署账号版的管理员可双击 [Update-PAW.cmd](Update-PAW.cmd) 同步新版界面和成员对话。请先阅读[升级说明](docs/Accounts.md#同步界面更新)，确认成员可以使用服务器的 Codex 额度。

## 本机直连

准备 Node.js 24、pnpm 11、Python 3 和已登录的 Codex CLI。首次安装、登录和通过 SSH 在另一台电脑上访问的步骤见 [Debian 使用说明与验收记录](docs/Debian.md)。

~~~sh
pnpm install --frozen-lockfile
pnpm build
pnpm check:codex
pnpm start:local
~~~

打开 [Private AI Workspace](http://127.0.0.1:4310/)。任务按顺序交给 Codex，网页实时更新进度。侧栏的「任务记录」可查看队列、按状态筛选、跳回原消息、取消排队、中断执行或核对结果。用量按 Codex 上报的各对话累计 Token 汇总。直连模式使用独立的 `data/app-server/`，无需 `config.json`、Dot、命名管道或 Windows 凭据服务。使用 Ctrl+C 停止服务。

运行 `pnpm test` 构建前端并执行离线测试。另有两项可选的真实验收，都会消耗当前 Codex 账户用量。`pnpm check:codex --live` 验证跨进程续聊，`pnpm check:codex --files` 验证 CSV 上传、计算及结果交付。

如需在 Debian 上运行后台服务，请参阅 [用户服务和 SSH 访问](docs/Debian.md#用户服务和-ssh-访问)。用户服务默认使用 `127.0.0.1:14310`，可与 Windows 本机版同时使用。

## 原版 Dot 网页工作台

通过浏览器把消息和附件交给 Dot，由 Dot 转交本机 Codex，再回到网页看回复和下载文件。工作台只保存从这个网页发出的请求及对应回复，客户端继续保存完整对话。

**以下说明适用于原有 Windows Dot 模式（`pnpm start`）。** 介绍视频中的 Tailscale 私网访问、访客免网页登录和访客数据隔离属于方案示意。Dot 模式没有独立登录和多用户隔离，默认只监听回环地址。请在受信任的本机环境使用。

## 能做什么

- 新建无项目对话，或选用一个自行配置的 Codex 项目中的对话。无项目列表只显示本工作台创建的会话。
- 选模型和推理强度，发送文本和附件。每个附件最多 50 MB，每条消息最多 12 个附件。
- 在网页查看 Markdown、公式、表格和图片，下载任务明确交付的文件，也能导出工作台记录。
- 在支持的网页澄清流程中回答问题，原任务收到回答后继续。Codex 客户端的原生提问和执行审批仍由客户端处理。
- 按轮次选择是否发送完成邮件，可选配置自有 SMTP 账户。

## 本机启动

需要 Windows、已登录的 Codex 桌面客户端、Node.js 24、pnpm 11 以上和 Python 3。安装依赖、构建前端并复制公开示例配置。

~~~powershell
git clone https://github.com/zxshm/dot-web-workbench.git
cd dot-web-workbench
pnpm install --frozen-lockfile
pnpm build
Copy-Item config.example.json config.json
pnpm start
~~~

打开 [本机网页](http://127.0.0.1:4190)。空白示例配置可启动网页。待连接 Codex 和 Dot 后，队列里的请求才能实际执行。

| 配置 | 填写内容 |
| --- | --- |
| callerThreadId | 本机 Codex 调用来源对话 ID。可从一条自己的本机对话链接取得对话编号。 |
| pipePrefix | 桌面工具命名管道的前缀。默认查找唯一以 codex-app-tools- 开头的管道。配置了 CODEX_APP_TOOLS_PIPE_PATH 时优先使用。 |
| projectId、projectName | 可选。从 Codex 项目列表取得项目 ID，并设置网页显示名称。两项留空使用无项目模式。 |
| port、mcpPort | 网页和 MCP 的本机端口。默认分别为 4190 和 4191。 |
| tunnel.id、tunnel.organizationId、tunnel.clientPath | 自建 Secure MCP Tunnel 的隧道 ID、组织 ID 和官方客户端绝对路径。 |
| tunnel.proxy | 可选。留空使用直连。已有本机 HTTP 代理时可填回环代理地址。 |

项目通过 Windows 桌面工具的命名管道连接 Codex，依赖客户端提供相应工具。这个接口可能随客户端版本变更。客户端或账户暂时没有桌面工具、Dot 或 Secure MCP Tunnel 能力时，网页和本地记录仍可使用。

## 连接自己的 Dot

1. 在你的账户创建私有插件和独立的 Secure MCP Tunnel，使用官方客户端。工作台的本机 MCP 地址默认为 http://127.0.0.1:4191/mcp。
2. 在 config.json 填写隧道信息，重启工作台，在「设置 → 连接说明」填入该隧道的运行密钥。程序在当前 Windows 用户下加密保存运行密钥和本机 MCP 凭据。
3. 隧道启动后完成插件的工具发现及安装。把 [Dot 接入指令](docs/Dot接入.md) 发给自己的 Dot，建立事件订阅。
4. 在工作台检查「Dot 已连接」，再新建一个只包含样例数据的对话，核对发送、转交和回复。

MCP 工具支持列队、读取、派发和检查连接。工作台先验证回调挑战，再保存订阅。续订时沿用原订阅，派发按请求 ID 幂等。

[MCP Events 文档](https://developers.openai.com/plugins/build/mcp-events)

## 通知与数据

可选配置 config.json 中的 smtp.host、smtp.port 和 smtp.username。程序使用 SMTP over TLS。在交互式 PowerShell 执行 python mail.py --setup，按隐藏输入提示填写 SMTP 授权码。完成后在网页编辑收件地址并勾选通知。取消勾选的请求不会发完成邮件。邮件正文可能包含任务回复，由你决定是否启用。

SQLite 记录和附件位于 data/。运行密钥和 MCP 凭据在当前 Windows 用户的 LocalAppData/DotWebWorkbench 下按安装位置隔离。SMTP 授权码以 DPAPI 密文保存于 data/。请勿把真实 config.json、数据目录或凭据上传到公共仓库。

网页和 MCP 都只监听回环地址。Secure MCP Tunnel 的用途是连接自己私有插件的 MCP 接口。管理员网页包含会话、文件和通知设置，当前版本适合单用户使用。

## 开发和许可证

修改富文本前端后重新运行 pnpm build。运行 pnpm test 执行附件、请求状态、回调、提问、邮件和渲染相关测试。测试用模拟客户端及样例数据，避免派发实际 Codex 任务或发送邮件。

仓库源码按 MIT 许可发布。依赖按各自许可证发布，前端构建生成的 KaTeX 字体和其他依赖资产来自锁定的 npm 包。
