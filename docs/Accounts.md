# 账号版

账号版供管理员邀请成员使用。成员使用自己的账号、密码和动态码登录，不能取得 Codex 登录、个人版地址或系统 SSH。

成员对话使用运行服务的系统用户已经登录的 Codex。模型和额度都属于这个 Codex 账户。网页按账号区分对话记录。Codex 在每个对话的工作区内可以写文件和执行命令，服务要求关闭沙箱网络。请只邀请你信任的成员。

个人版使用独立的服务、端口和目录，网页没有登录保护，并能在对话目录中写入和交付文件。不要把个人版转发给成员。账号版不会给个人版补上登录验证。

## 首次使用

以下步骤适用于已经在 Debian 安装服务的管理员。首次安装请先看[部署](#部署)。

1. 在 Windows 双击仓库里的 [Open-PAW.cmd](../Open-PAW.cmd)。也可以在项目目录执行 `pnpm open:private`。首次连接时请核对 SSH 主机身份。在 SSH 提示时输入自己的 Debian 密码，输入不会显示。使用密钥的主机按原有 SSH 配置登录。
2. 保持窗口打开，等它显示网址。浏览器打开 [http://127.0.0.1:14311/](http://127.0.0.1:14311/)。这个地址通过本机 SSH 转发访问家里的服务器。
3. 首次安装会在启动窗口显示一次性初始化码。15 分钟内填入网页，设置账号和独立密码。账号以英文或数字开头，允许点、下划线和横线，共 3 至 32 位，登录时不区分英文大小写。密码为 12 至 128 个字符。
4. 用手机上的身份验证器扫描网页二维码，输入 6 位动态码。也可展开手动输入密钥。绑定步骤最长 10 分钟，同时受初始化码或邀请码剩余有效期限制。
5. 将 8 份恢复码保存在安全的离线位置，再进入工作台。不要在聊天、截图或工单里发送密码、验证码、二维码、初始化码、邀请码或恢复码。

后续双击启动时，已有管理员会直接看到登录提示。原窗口按 Ctrl+C 可断开转发。本机地址依赖 SSH 连接，使用期间请保留窗口。断开连接不会主动退出网页账号，共用电脑请先点击「退出登录」。下文的手机私网入口与 SSH 转发相互独立。

启动器只接受 SSH 别名或 `用户@主机`，可执行 `pnpm open:private my-debian` 指定目标。也可以在不纳入 Git 的 `runtime/debian-target.txt` 中保存一行 SSH 目标。非默认端口请在自己的 SSH 配置中使用别名。不要在文件中保存密码、密钥或代理订阅。

如需手动连接，在**浏览器所在的电脑**上执行下列命令，替换 SSH 别名。

~~~powershell
ssh -t -o ExitOnForwardFailure=yes -L 127.0.0.1:14311:127.0.0.1:14311 my-debian "bash ~/projects/private-ai-workspace/scripts/open-private.sh"
~~~

初始化码过期时，可在 **Debian 的交互式终端** 中进入项目目录，执行 `export PATH="$HOME/.local/bin:$PATH"` 和 `pnpm owner:setup`。重新生成会立即撤销旧码。只有在尚无管理员时才能初始化，重复开启启动器也会换码，请使用最新窗口。网页访问者无法自行签发初始化码。

## 同步界面更新

**本次升级包含成员对话。** 先核对[成员对话](#成员对话)的权限和服务配置，确认受邀成员可以共用服务器的 Codex 额度，并在对话目录内写文件和执行命令。更新器保留服务器已安装的 systemd 配置。旧版账号服务可沿用已配置的本机 Codex 代理。

更新器支持从 `9daf633` 及之后位于同一升级路径的版本快进。升级前请备份数据和配置，等用户上传、下载、文件任务和对话处理结束。升级会短暂停止当前正在运行的工作台服务，成功后只启动原本运行的服务。

本机应位于已发布的 `main` 分支。`docs/` 目录下未跟踪的 Markdown 文档可留在本机，不会打包。已跟踪文件的修改、暂存内容和其他未跟踪文件仍会阻止更新。在项目目录运行 `.\Update-PAW.cmd --check` 可只校验本地升级包，无需连接服务器。

1. 在 Windows 双击 [Update-PAW.cmd](../Update-PAW.cmd)。目标与 [Open-PAW.cmd](../Open-PAW.cmd) 相同。主机指纹必须已核验，连接使用系统 OpenSSH。传输和更新分别建立连接，可能各提示一次 Debian 密码。只在本机窗口输入。
2. 等窗口显示已验证的版本号。手机连接 Tailscale 后重新打开原网址，正在使用的网页刷新即可。点击左上角 PAW 标志可重播动画。
3. 如果提示有运行中的任务、服务器有未提交的修改或不满足快进条件，升级会停止。请保留现场，确认原因后再试。

升级程序只传输当前 `main` 相对基准版本的 Git 增量包，会核对本地 `origin/main` 记录和包内的提交号。服务器在原分支快进，执行离线测试并检查已运行服务的静态资源。验证失败时，如果工作树仍然干净，程序会尝试恢复原版本和服务。它不会重新安装 Docker、更新依赖、设置网络、开启自启或创建 SSH 密钥。传输中断后可能在服务器的 `.git/` 留下以 `paw-ui-` 开头的未应用包。

登录后直接进入对话。按 Ctrl+K 或 ⌘K 可搜索最近的对话标题。手机点左上角展开侧栏，查看历史记录或进入「账号安全」。

账号版只在你修改外观时保存主题和启动动画偏好。搜索词不会写入网址，认证信息和对话内容不会写入网页的本地存储。切换对话时，文字草稿按对话分别暂存在当前页面，刷新或退出后清空。登录状态仍使用服务器签发的 HttpOnly 会话 Cookie。

## 手机访问

适用于已启用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 的服务器。此入口只提供账号版。成员对话由账号服务在本机调用 Codex，不会把个人版网页暴露到私网。首次配置请见下方的[启用私网 HTTPS](#启用私网-https)。

1. 在手机安装 Tailscale，按官方的 [iPhone 和 iPad](https://tailscale.com/docs/install/ios) 或 [Android](https://tailscale.com/docs/install/android) 指引完成登录和连接。在设备列表确认能看到家里的服务器。手机上的其他 VPN 可能占用连接，详见 [Tailscale 的 VPN 共存说明](https://tailscale.com/docs/reference/faq/other-vpns)。
2. 管理员在电脑账号版打开「账号安全 → 手机访问」。用手机相机扫描**网址二维码**，用系统浏览器打开。二维码仅包含私网 HTTPS 地址。不要用身份验证器扫描它。手机不能直接使用电脑上的 `127.0.0.1` 地址。
3. 登录时填写独立工作台账号、密码和验证器里的新动态码。Tailscale 只提供网络连接。已在电脑用过的动态码需要等下一次刷新。
4. 在 iPhone 的 Safari 中选「分享 → 添加到主屏幕」，如有「作为网页 App 打开」选项请启用，详见 [Apple 指南](https://support.apple.com/zh-tw/guide/iphone/iphea86e5236/27/ios/27)。支持安装的其他浏览器可使用菜单中的安装功能。每次从主屏幕启动仍需连接 Tailscale。

网页附带[应用清单](../public/manifest.webmanifest)和[断网提示](../public/paw-worker.js)。Service Worker 只在首页导航发生网络错误时返回一张静态说明页，不缓存网页、登录响应或对话，也不会在后台重发消息。

## 成员对话

请在运行账号服务的同一个系统用户下完成 `codex login`。如需代理，账号版使用 [个人版的本机代理配置](Debian.md#可选的本机代理)。旧版 systemd 账号服务在 14311 端口启动且没有显式设置 `PAW_CODEX_PROXY` 时，会从 `~/.config/private-ai-workspace/service.env` 单独读取这一项。只接受 `http://127.0.0.1:端口`。手动启动的服务不会自动加载该文件。

账号版通过 `getAuthStatus` 检查登录方式，不请求令牌。仅当 Codex 不支持此接口时才改用 `account/read`。连接较慢时可以先查看历史和编辑草稿。登录状态或模型列表读取遇到临时内部错误时，服务会再试最多两次。连接成功后复用模型列表一分钟。点击「重新连接」会检查 Codex 状态，已发送的消息不会自动重发。

成员登录后可以新建对话、选择 Codex 返回的模型和推理强度，然后发送文字。单条消息最多 12000 字。每个对话使用独立目录，Codex 在该目录中的权限与个人版相同：可写工作区、可以执行命令，不授予网络。成员只能继续自己的对话，不能打开别人的目录，也看不到个人版的数据。对话页仅支持文字。

所有成员和管理员共用一条 Codex 队列，同一时间只跑一轮。每人最多 2 条未完成消息。默认每人每天 40 条，按 UTC+8 零点重置，取消、失败或中断不退还。管理员可在「成员管理」把每日对话改为 1 至 500。停用账号会取消排队并中断该成员正在进行的对话。

管理员可在「成员管理」查看今日对话数、待回复数量和有效邀请。Codex 没有登录，或拒绝与个人版相同的可写且无网络设置时，对话会停在失败状态。

## 账号与权限

| 操作 | 入口和效果 |
| --- | --- |
| 创建成员 | 管理员在「成员管理」生成一次性邀请码。24 小时有效，最多 8 个待用邀请，可随时撤销。成员从登录页选择「使用邀请码注册」并绑定自己的验证器 |
| 管理成员 | 「管理」可设置每日对话上限，范围为 1 至 500 条。强制退出只撤销登录，停用还会取消排队并请求中断运行。重新启用后仍要重新登录 |
| 对话调度 | 管理员可查看最近 30 条记录的成员、时间、模型和状态，也能停止排队或正在回复的对话。列表不显示消息正文 |
| 管理登录 | 「账号安全」列出登录设备，可撤销其他会话。每个会话最长 12 小时，每个账号最多保留 5 个会话。修改密码需要当前密码和新的动态码，成功后退出所有设备 |
| 恢复码遗失 | 验证器仍可用时，在「账号安全」重新生成，输入密码和新动态码。其他设备退出，整批旧恢复码立即失效 |
| 验证器遗失 | 在登录页选择「更换验证器」，使用账号、密码和任一恢复码绑定新验证器。完成后旧验证器、旧会话和整批旧恢复码失效 |

**系统边界**　邀请注册只创建工作台账号。使用手机或其他电脑的成员还需要自己的 Tailscale 身份和访问此设备 HTTPS 的权限。工作台不会自动邀请 Tailscale 用户或更改网络访问规则。测试不同账号时请使用不同的浏览器用户配置。不要把管理员的 SSH 凭据、终端、个人版地址或 Codex 登录交给成员。成员对话会消耗管理员的 Codex 额度，并在各自的对话目录里使用与个人版相同的可写权限。未启用公网、邮件找回、Passkey 或访客免登录。如果遗失密码，或同时丢失验证器和所有恢复码，目前没有自助重置流程。

## 部署

账号版网页已移除离线文件任务。升级会保留历史文件、任务记录和原有接口。现有安装脚本仍会配置和检查文件服务所需的容器。

### 新的 Debian 主机

使用 Debian 13 x86_64 的普通用户、用户级 systemd、可委派 CPU、内存和进程数限制的 cgroup v2 环境，以及 [Rootless Docker 所需的用户映射](https://docs.docker.com/engine/security/rootless/)。服务模板使用 `~/projects/private-ai-workspace` 和 `~/.local/bin/node`。先准备 Node.js 24.14 以上的 24.x、pnpm 11、Python 3、curl、tar 和 sha256sum。成员对话需要在同一个系统用户下执行 `codex login`。

系统依赖由主机管理员安装一次。已具备 `newuidmap`、`newgidmap` 和 `slirp4netns` 时可跳过。

~~~bash
sudo apt-get install --no-install-recommends uidmap slirp4netns
~~~

以下命令全部使用普通用户运行。已有仓库请先检查分支和本地修改，避免覆盖数据。

~~~bash
cd ~/projects/private-ai-workspace
export PATH="$HOME/.local/bin:$PATH"
git status -sb
pnpm install --frozen-lockfile
pnpm test
bash scripts/install-private.sh
~~~

[安装脚本](../scripts/install-private.sh)构建前端，安装专用用户级 Docker，验证容器和临时账号，再安装并启动 `paw-private.service`。遇到同名不同配置时停止。不会启用登录自启或 linger，也不会替你注册正式账号。已运行的工作台不会因重复安装而被重启。

首次部署需要联网下载固定版本的 Docker 和 Rootless Extras、Python 镜像及四个 Python 包。归档和 Python 包校验 SHA-256，镜像按摘要固定。核对安装包时可查看 [Docker 安装脚本](../scripts/install-sandbox.sh)、[镜像与运行配置](../sandbox.mjs)和[文件工具依赖](../scripts/worker-wheels.json)。本地缓存位于 `runtime/docker-paw/` 和 `runtime/paw-wheels/`，不要提交到 Git。运行任务时禁止拉取镜像。

若仅下载镜像时需要代理，可在首次安装前按需使用已获授权的本机 HTTP 代理。Docker 守护进程会读取可选的 `$XDG_RUNTIME_DIR/paw-docker-download.env`，其中只放本机代理地址，如 `HTTPS_PROXY=http://127.0.0.1:7890`。这是守护进程的下载配置，不会传入文件容器。仅在没有活动任务时重启 `paw-docker` 使配置生效。拉取成功后移除自己创建的临时文件，重启 `paw-docker` 并运行 `pnpm check:sandbox` 复查。不要在项目中保存代理订阅、账号或凭据。

### 启用私网 HTTPS

这是可选步骤。请先完成本机管理员初始化。需要 Tailscale 已登录、设备有 HTTPS 证书域名、当前用户有 Serve 操作权限。先核对现有转发，避免与其他网站冲突。以下脚本在 Tailscale 1.106.5 上通过验收。

~~~bash
cd ~/projects/private-ai-workspace
export PATH="$HOME/.local/bin:$PATH"
tailscale serve status
bash scripts/enable-tailnet.sh
pnpm check:tailnet
~~~

[启用脚本](../scripts/enable-tailnet.sh)核对服务模板、初始化状态、运行中的任务和现有路由。它把这台设备的精确 HTTPS 来源写入用户目录下的 `~/.config/private-ai-workspace/tailnet.env`，必要时重启账号服务，确认专用回环端口归属，再将私网 HTTPS 443 转到 `http://127.0.0.1:14312`。设备实际域名不会写进仓库。已有不同来源或其他转发时请先人工检查，不要直接清空 Serve 配置。

私网入口仅允许请求来自本机，要求 Host、转发主机和 HTTPS 来源匹配，并要求 Tailscale 提供登录用户身份，拒绝 Funnel 标记。工作台仍独立验证登录、会话、资源归属和写入令牌。该入口要求带用户身份的设备，不支持无用户身份的标签节点。SSH 和私网入口使用不同的浏览器 Cookie。请不要把任何入口改为监听所有网卡。

如需设备重启后和关闭 SSH 后保持可用，先确认当前系统用户的其他自启服务也适合常驻。以下命令只在明确需要时执行。个人 Codex 服务不在启用列表内。

~~~bash
systemctl --user enable --now paw-private.service
sudo loginctl enable-linger "$(id -un)"
loginctl show-user "$(id -un)" -p Linger
~~~

**暂停手机入口**时先用 `tailscale serve status` 核对 443 仅指向该工作台，再执行 `tailscale serve --https=443 off` 并再次检查。[Serve 命令参考](https://tailscale.com/docs/reference/tailscale-cli/serve)列出了各转发的关闭方法。暂停后 SSH 入口仍可使用，已配置的网址二维码也会保留。需要彻底停用时，在任务结束后把 `tailnet.env` 移到自己的安全备份位置，重启 `paw-private`，专用端口及二维码将关闭。恢复时可重新运行启用脚本。

### 日常维护

| 目的 | 在 Debian 项目目录执行 |
| --- | --- |
| 启动 | `systemctl --user start paw-private`，同时请求启动 `paw-docker` |
| 查看状态 | `systemctl --user status paw-private paw-docker --no-pager` |
| 查阅本机日志 | `journalctl --user -u paw-private -u paw-docker -n 40 --no-pager`，请勿对外发送原始日志 |
| 自检匿名入口 | `curl --noproxy '*' -fsS http://127.0.0.1:14311/api/setup`，只返回是否已初始化 |
| 独立容器验收 | `pnpm check:sandbox` |
| 临时账号与 HTTP 验收 | `pnpm check:private`，在独立临时目录使用真实容器，不改正式用户 |
| 手机连接诊断 | `pnpm check:tailnet`，检查 Serve 目标、TLS 证书、匿名访问、可见手机在线数及常驻状态。它在服务器本机测试，不代替手机端实际登录 |
| 更新工作台 | 等待任务和注册流程结束，完成代码同步及 `pnpm install --frozen-lockfile`、`pnpm build` 后运行 `systemctl --user restart paw-private` |
| 停止两项服务 | `systemctl --user stop paw-private paw-docker`，个人版另行管理 |

`pnpm start:private` 可在本机手动启动，默认端口 4311。手动进程与用户服务不能同时占用同一任务库。在 Windows 上可以验证账号页面，文件任务依赖 Debian 的隔离环境，无法通过检查时不会回退到宿主机执行。

## 保护措施与备份

- 服务仅绑定 `127.0.0.1`。检查 Host、同源请求、登录会话和写入令牌。登录 Cookie 带有 `Secure`、`HttpOnly` 和 `SameSite=Strict`。网页和下载响应使用 `no-store`。二维码由网页本地生成。
- 密码用 [Argon2id](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 加随机盐存储。动态码采用 [TOTP](https://datatracker.ietf.org/doc/html/rfc6238)，每 30 秒更新，已用时间步不能重用。登录等认证操作按账号或票据限流，每 5 分钟最多 6 次尝试，全局每分钟最多 40 次。会话、邀请和恢复码在数据库中只存摘要。
- 旧版文件接口为每个文件任务新建一个临时容器，使用非特权账号、只读根目录、无外部网络、无主机目录和 Docker Socket 挂载。CPU 上限 0.75 核，内存 384 MiB，禁用交换空间，进程数 48，临时区 96 MiB。容器内部限时 55 秒，外部限时 60 秒。每次传入文件前检查身份、网络、权限与资源限制。未通过时暂停队列，保留尚未发送的任务。
- 账号数据、任务、文件和密钥在 `data/private/` 下。验证器密钥使用 AES-256-GCM 加密，`totp.key` 应由服务用户独占。启动时校验它和账号库是否匹配。上传及结果存放在 SQLite 中，文件内容没有单独加密。应用内隔离依赖受信任的宿主机和系统管理员，不提供端到端加密。
- 备份前等待任务完成，停止 `paw-private`，将整个 `data/private/` 作为一份备份保存到受保护的加密介质。不要漏掉 `totp.key` 或遗漏 SQLite 的附属文件。备份完成后再启动。还原时先保留现有目录副本，使用同一份备份的全套文件，目录权限为 700，密钥和数据库为 600。旧备份可能包含当时有效的会话和邀请，还原后请核对并撤销。不要将备份或密钥提交到 Git。

## 遇到问题

| 现象 | 排查方向 |
| --- | --- |
| 无法打开网页 | 检查启动窗口是否仍连接、SSH 是否允许本地转发、Windows 的 14311 端口是否被占用。应打开本机的 127.0.0.1 地址 |
| 手机上网址打不开 | 先在 Debian 运行 `pnpm check:tailnet`。若没有在线手机，请核对手机 Tailscale 的连接开关、所在私网、其他 VPN 和设备列表。若已在线，检查私网 DNS 和服务器 443 的访问权限，请使用完整 HTTPS 网址 |
| 手机出现来源限制 | 使用本人已登录 Tailscale 的设备和系统浏览器。核对服务器私网域名是否更换、是否误用了 IP 或端口，保持工作台来源检查开启 |
| 输入初始化码后失败 | 使用最近一次生成的码，检查是否已过期。服务重启会清除进行中的绑定流程，需从头开始 |
| 动态码无效 | 确认手机和服务器自动对时。注册、登录和改密后等到下一次刷新再用。频繁失败时等待限流窗口结束 |
| 能打开工作台，无法读取 Codex 登录状态或模型列表 | 点击「重新连接」。若仍失败，用运行服务的用户在 Debian 检查 `codex login status` 和本机代理。个人版的 `pnpm check:codex` 会读取完整账号资料，可能与成员登录检查结果不同 |
| 消息显示连接中断、执行结果待核对 | 打开原对话核对结果。涉及写文件或执行命令时，请先确认上次操作是否已完成，以免重复执行 |
| 登录后又回到登录页 | 确认浏览器接受回环地址上的安全 Cookie，避免在多个标签页切换账号。可先用最新版 Chrome 或 Edge 测试 |
| 离线容器未就绪 | 先看两项服务状态和 `pnpm check:sandbox`，检查镜像、依赖校验、[资源限制委派](https://docs.docker.com/engine/security/rootless/tips/)和磁盘空间。修复后再次运行 `pnpm check:sandbox` |
| 提示密钥不匹配 | 停止服务，从同一备份恢复密钥和数据库。不要删除密钥或重建空库尝试登录 |

## 2026-12-13 验收记录（移除文件任务页面前）

Windows 和 Debian 均已通过 92 项自动测试及前端构建。Debian 另用真实 Rootless Docker 运行两项多账号 HTTP 验收和独立容器检查。测试使用临时账号与样例文件，正式管理员由设备持有人自行创建。

- 账号测试覆盖初始化、一次性邀请、动态码防重放、恢复码补发与重新绑定、会话撤销、限流、停用、越权拒绝和配额。
- 文件测试覆盖 CSV 汇总、XLSX 转换与前导零、公式文本处理、SHA-256、DOCX、PDF、损坏文档和中断清理。测试确认用户不能读取或删除其他人的任务，管理员接口不提供成员文件下载。
- 桌面和窄屏浏览器检查使用临时服务和模拟文件执行器，验证了选择文件、内置示例、任务进度、预览和下载入口。真实文件处理在 Debian 上通过 HTTP 和容器测试验证。
- 私网 HTTPS 实测证书有效，服务返回的登录页、安装清单、脚本和图标与构建结果一致，匿名访问工作台接口和跨来源写入被拒绝。设备持有人已确认手机登录成功。未开放公网，未进行整机重启和主屏幕安装实测。
