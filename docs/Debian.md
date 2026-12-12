# Private AI Workspace · Debian 使用说明与验收记录

本阶段只供一位管理员在可信主机上使用。直连模式在 Debian 和 Windows 上通过标准输入输出启动 Codex App Server。保留原来的 Windows Dot 模式，两者分别存储历史记录。

## 已经装好工具的主机

在仓库根目录用普通用户运行以下命令。登录和启动服务必须使用同一个系统用户。

~~~bash
export PATH="$HOME/.local/bin:$PATH"
git status -sb
node --version
pnpm --version
codex --version
codex login status
~~~

如果尚未登录，先核对 [服务支持范围](https://help.openai.com/en/articles/7947663-chatgpt-supported-countries) 和 [Codex 官方认证指南](https://developers.openai.com/codex/auth/)。在受支持的环境中使用 `codex login`。无桌面的主机可在账户或工作区允许设备码登录时运行 `codex login --device-auth`，由账户本人完成浏览器授权。由 Codex 管理凭据和刷新，不要把验证码、登录文件、密钥或原始日志发给其他人。

~~~bash
pnpm check:codex
pnpm check:codex --live
pnpm start:local
~~~

- 第一条检查连接、登录类型及可见模型数量，未登录时返回非零退出码。
- 第二条可选，会消耗账户用量。在临时目录中发送随机校验码，重启子进程、读取历史、恢复同一对话并要求模型复述校验码。执行后 Codex 可能保留这段测试对话。
- 第三条在 [127.0.0.1:4310](http://127.0.0.1:4310/) 启动网页，用 Ctrl+C 停止。即使未登录也能启动和查看已有记录。授权后点击侧栏「刷新」重新连接。请勿在同一数据目录同时启动多个实例。
- 如浏览器与 Debian 分属两台电脑，可通过可信 SSH 连接做本地转发。Host 和 Origin 校验要求两侧端口一致。若本机 4310 已被占用，请在 Debian 上改用 `PAW_PORT=14310 pnpm start:local` 启动唯一实例，再在浏览器所在电脑上执行下方命令。将 `my-debian` 替换成自己的 SSH 别名，保持连接，打开 [127.0.0.1:14310](http://127.0.0.1:14310/)。若使用默认端口，将两处 14310 和访问地址都改为 4310。

~~~bash
ssh -N -L 127.0.0.1:14310:127.0.0.1:14310 my-debian
~~~

## 新主机首次安装

在已有仓库中操作，建议先检查分支、远端和本地修改。已有 Node.js 24、pnpm 11 和 Codex CLI 的环境可跳过安装脚本。脚本适用于有 Bash、curl、tar、xz、sha256sum 和 Python 3 的 Debian 13 x86_64。它校验 Node.js 包的 SHA-256，把工具装到当前用户的 `~/.local/share/paw/` 并链接到 `~/.local/bin/`。如果同名命令已经存在且指向其他安装，脚本会停止。

~~~bash
git status -sb
git remote -v
git log -1 --oneline
bash scripts/install-debian.sh
export PATH="$HOME/.local/bin:$PATH"
pnpm install --frozen-lockfile
pnpm test
pnpm build
~~~

`pnpm test` 自动构建前端，使用样例模型目录和模拟 App Server，无需 Codex 账户。若更换 Codex CLI 版本，可用 `codex app-server generate-ts --out runtime/protocol` 生成对应的协议类型，再与 [官方 App Server 文档](https://developers.openai.com/codex/app-server/) 核对。

## 执行和恢复

- 网页只监听 IPv4 回环地址，校验 Host、Origin 和 POST 的 CSRF 令牌。直连不读取 Dot 配置，不启动 MCP、隧道、SMTP 或 Windows 凭据服务。
- 任务串行处理。开始前校验附件大小与 SHA-256，将副本放进当前对话的输入目录。每条消息最多 12 个附件，单个上限 50 MB。下载只收集回复中明确链接且符合目录或附件检查的文件。
- 对话记录、上传文件、工作目录位于 `data/app-server/`。工作台只恢复自己建立的对话。网页按周期读取状态，执行中约每 1.2 秒更新一次。
- 工作台使用 `workspace-write`，检查沙箱类型和网络访问设置，拒绝额外的执行和文件权限请求。只读校验脚本使用 `read-only`。对话目录共享同一个系统账户，不能作为多用户安全隔离。
- RPC 超时为 30 秒。收到轮次编号后，单轮最多执行 10 分钟，届时发起中断。若 5 秒内没有最终确认，关闭连接并将请求标为“结果待核对”。
- 服务重启后继续处理未发送的排队请求。已经发送或发送途中断开的请求只读核对历史，按轮次编号或消息开头的工作台请求编号匹配。没有足够证据时保持待核对，不会自动重发。原任务进程不保证存活。

## 2026-12-13 验收记录

基线提交为 `c3aa203`，直连功能和回归测试验证至 `7afefcb`。

| 检查项 | Debian 13.8 x86_64 | Windows |
| --- | --- | --- |
| Node.js / npm | 24.24.0 / 11.21.3 | 24.14.1 / 11.11.0 |
| pnpm / Python | 11.25.0 / 3.13.5 | 11.25.0 / 3.14.3 |
| Codex CLI | 0.167.2 | 0.167.2 |
| 原版首次测试 | 8 通过、29 失败 | 36 通过、1 失败 |
| 原版构建后复测 | 14 通过、28 失败 | 42 通过 |
| 修复后测试 / 构建 | 55 通过 / 成功 | 55 通过 / 成功 |
| 真实 App Server | 握手、账户查询、创建空线程成功 | 登录、模型查询、两轮推理、跨进程恢复成功 |
| Web 验收 | 页面加载、未登录提示、回环监听和请求校验通过 | 页面展示、CSV 上传、模型求和、下载并校验成功 |

原始首次测试缺少未提交的 `public/rich.js`。构建后 Debian 上有 27 项测试依赖个人模型缓存，还有 1 项调用了不存在的 `python`。测试现使用固定样例，非 Windows 平台调用 `python3`，保留原测试断言。

Debian 申请设备码时返回 HTTP 403，未能完成授权。已验证创建空线程，不代表已取得推理权限。请结合支持地区、设备码设置和网络环境排查。Windows 实测使用 ChatGPT 登录，目录可见 8 个模型，其中 `gpt-6.2-sol` 通过校验。两轮均收到 4 段增量输出。网页使用样例 CSV 的 6 和 17 得到 23，下载的文件内容一致。

## 待完成

尚未验证 Debian 真实推理和文件交付。直连模式暂不提供项目导入、邮件、Dot 派发或执行中网页问答。邀请注册、TOTP、会话撤销、用户数据与容器隔离、用量配额、管理控制台、PWA 和公网访问仍待开发。在完成认证、隔离和相关验收之前，勿将网页接入 Funnel，勿向其他用户开放。
