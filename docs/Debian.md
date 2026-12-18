# Private AI Workspace · Debian 使用说明与验收记录

本文介绍仅供本人使用的直连模式。在 Debian 和 Windows 上通过标准输入输出启动 Codex App Server。原来的 Windows Dot 模式仍可使用，两者分别存储历史记录。需要独立登录、成员管理和成员对话时，请看[账号版](Accounts.md)。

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
- 第三条在 [127.0.0.1:4310](http://127.0.0.1:4310/) 启动网页，用 Ctrl+C 停止。即使未登录也能启动和查看已有记录。授权后点击侧栏「刷新」重新连接。直连模式会独占数据目录，同一目录的第二个实例即使使用其他端口也无法启动。
- 可选的 `pnpm check:codex --files` 会消耗一轮真实用量。在独立临时数据库中上传包含两个随机整数的 CSV，让 Codex 用 Python 求和并交付 `total.csv`，然后校验文件内容并清理临时工作目录。Codex 可能保留测试线程。
- 如浏览器与 Debian 分属两台电脑，可通过可信 SSH 连接做本地转发。Host 和 Origin 校验要求两侧端口一致。若本机 4310 已被占用，请在 Debian 上改用 `PAW_PORT=14310 pnpm start:local` 启动唯一实例，再在浏览器所在电脑上执行下方命令。将 `my-debian` 替换成自己的 SSH 别名，保持连接，打开 [127.0.0.1:14310](http://127.0.0.1:14310/)。若使用默认端口，将两处 14310 和访问地址都改为 4310。

~~~bash
ssh -N -L 127.0.0.1:14310:127.0.0.1:14310 my-debian
~~~

## 用户服务和 SSH 访问

如已安装服务，可从 Windows 的 PowerShell 运行以下命令。将 `my-debian` 换成自己的 SSH 别名或 `用户名@服务器地址`。命令会启动用户服务并保留一个交互式 SSH 会话。登录后打开 [Debian 工作台](http://127.0.0.1:14310/)。关闭窗口或输入 `exit` 会结束转发。

~~~powershell
ssh -t -o ExitOnForwardFailure=yes -L 127.0.0.1:14310:127.0.0.1:14310 my-debian "systemctl --user start private-ai-workspace && exec bash -l"
~~~

两台机器的历史及文件各自独立。服务只监听 Debian 的回环地址，不需要开放防火墙端口。未启用 linger 时，最后一个登录会话退出后，用户服务也可能停止。执行任务时请保持 SSH 会话。

### 首次安装用户服务

先按下文完成依赖安装和构建。模板假设仓库在 `~/projects/private-ai-workspace`，Node 和 Codex 在 `~/.local/bin`。若实际路径不同，请先调整模板。以下命令在 Debian 仓库根目录执行，遇到同名服务文件会停止。

~~~bash
(
  set -eu
  unit="$HOME/.config/systemd/user/private-ai-workspace.service"
  test ! -e "$unit" && test ! -L "$unit" || exit 1
  systemd-analyze --user verify scripts/systemd/private-ai-workspace.service
  install -Dm600 scripts/systemd/private-ai-workspace.service "$unit"
  systemctl --user daemon-reload
  systemctl --user start private-ai-workspace
)
~~~

| 操作 | Debian 命令 |
| --- | --- |
| 查询 | `systemctl --user status private-ai-workspace --no-pager` |
| 查看最近日志 | `journalctl --user -u private-ai-workspace -n 30 --no-pager` |
| 启动 / 停止 | `systemctl --user start private-ai-workspace` / `systemctl --user stop private-ai-workspace` |
| 更新代码、完成构建或调整服务环境后重启 | `systemctl --user restart private-ai-workspace` |
| 可选的登录自启 / 取消自启 | `systemctl --user enable private-ai-workspace` / `systemctl --user disable private-ai-workspace` |

### 可选的本机代理

在服务支持范围和账户授权允许的环境中，如果已配置 [本机 HTTP 代理](../scripts/mihomo/README.md)，可用 `PAW_CODEX_PROXY=http://127.0.0.1:7890 pnpm check:codex` 验证连接。该选项只接受 `http://127.0.0.1:端口`。工作台在启动 Codex 子进程时设置代理变量，系统路由和浏览器设置保持原样。

用户服务读取可选文件 `~/.config/private-ai-workspace/service.env`。需使用本机代理时，在这个文件中写一行 `PAW_CODEX_PROXY=http://127.0.0.1:7890`，权限设为 `600`，然后重启工作台。删除该行并重启可恢复默认行为。不要在此处填写订阅地址或账户凭据。若收到 403，请核实服务支持范围、账户权限和网络环境。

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
- 对话记录、上传文件、工作目录位于 `data/app-server/`。工作台只恢复自己建立的对话。网页通过 SSE 接收变更信号，再请求最新状态。事件流不传递正文、文件或标识符。断开时通过轮询继续更新。
- 侧栏中的「任务记录」显示全部未结束和待核对任务，以及最近 30 条已结束任务。点击标题可定位到原消息。可在面板中取消排队、请求中断或只读核对。汇总数字统计整个工作台，筛选只作用于当前列表。
- 用量按每个对话最新的累计 Token 值求和，重复通知只更新该对话的记录。没有任何用量报告时显示「—」。早期任务或中断时可能缺少上报，请勿将这一数字用于计费或判断账户剩余额度。
- 工作台使用 `workspace-write`，检查沙箱类型和网络访问设置，拒绝额外的执行和文件权限请求。只读校验脚本使用 `read-only`。对话目录共享同一个系统账户，不能作为多用户安全隔离。
- 启动轮次等 RPC 请求的响应超时为 30 秒。收到轮次编号后，PAW 不限制该轮执行时长。运行期间会跳过定时账号和模型刷新。如需提前结束，可在「任务记录」中点「中断」。
- 服务重启后继续处理未发送的排队请求。已经发送或发送途中断开的请求只读核对历史，按轮次编号或消息开头的工作台请求编号匹配。没有足够证据时保持待核对，不会自动重发。原任务进程不保证存活。

## 2026-12-13 个人版阶段验收记录

基线提交为 `c3aa203`，直连功能和回归测试验证至 `2681373`。

| 检查项 | Debian 13.8 x86_64 | Windows |
| --- | --- | --- |
| Node.js / npm | 24.24.0 / 11.21.3 | 24.14.1 / 11.11.0 |
| pnpm / Python | 11.25.0 / 3.13.5 | 11.25.0 / 3.14.3 |
| Codex CLI | 0.167.2 | 0.167.2 |
| 原版首次测试 | 8 通过、29 失败 | 36 通过、1 失败 |
| 原版构建后复测 | 14 通过、28 失败 | 42 通过 |
| 修复后测试 / 构建 | 63 通过 / 成功 | 63 通过 / 成功 |
| 真实 App Server | ChatGPT 已登录，8 个模型，跨进程续聊成功 | ChatGPT 已登录，8 个模型，跨进程续聊成功 |
| Web 验收 | 用户服务、实时事件、CSV 上传下载、用量及重启恢复通过 | 浏览器任务面板、消息定位、CSV 上传下载及重启恢复通过 |

原始首次测试缺少未提交的 `public/rich.js`。构建后 Debian 上有 27 项测试依赖个人模型缓存，还有 1 项调用了不存在的 `python`。测试现使用固定样例，非 Windows 平台调用 `python3`，保留原测试断言。

Debian 最初申请设备码时收到 HTTP 403，之后由账户本人完成授权。在已获授权的环境中，通过本机代理完成了真实验收。两个系统都用 `gpt-6.2-sol` 完成了两轮推理、进程重启、历史读取和上下文校验。另在 Debian 的临时工作区用随机数据验证了文件交付。

两端的网页接口均通过样例 CSV 验收。上传 6 和 17，下载 `total.csv`，实际内容为列名 `total` 和结果 23。Debian 实测收到任务变更信号，任务依次进入排队、执行、完成状态。重启用户服务后，原记录、文件和用量仍然可读，任务总数保持为 1。两端均拒绝错误的 Host、跨来源请求和缺少 CSRF 令牌的写入。Debian 使用普通用户服务，仅在回环地址 14310 端口提供网页，未开启工作台登录自启或 linger。

## 待完成

直连模式暂不提供项目导入、邮件、Dot 派发或执行中网页问答。原 Windows Dot 模式保留 MCP 事件机制，Linux 直连版本没有接入依赖 Windows DPAPI 的隧道凭据存储。

邀请注册、TOTP、会话撤销、成员对话、用户文件和容器隔离、任务配额与管理控制台在[独立账号服务](Accounts.md)中提供。成员对话使用本机 Codex 登录，并在各自的对话目录里使用与个人版相同的可写权限。账号服务不会为个人版或 Dot 入口加上登录保护。请继续将这些入口限于可信的本机环境，不要把个人版转发给他人或接入 Funnel。
