# Debian 上使用 Clash 订阅

这是可选的本机代理，与工作台、SSH 和 Tailscale 分开运行。Mihomo 运行在普通用户的 systemd 服务中。没有开启 TUN、DNS 劫持、局域网共享或 TCP 管理端口。只有明确指定此代理的程序会使用它。请遵守网络、订阅和目标服务的使用条件。

## 已安装的服务器

在自己的交互式 Debian 终端执行以下命令，按提示粘贴服务商提供的 Clash HTTPS 订阅链接，输入时不会回显。回车后按编号选择节点。

~~~bash
~/.local/bin/paw-proxy import
~~~

导入时通过当前网络直连订阅服务，校验 TLS，不依赖已经可用的代理。导入工具不单独保存订阅 URL。节点文件可能包含密码、密钥或原始订阅信息。不要把它或订阅地址发到聊天、工单、代码库或第三方在线转换网站。

| 需求 | 命令 |
| --- | --- |
| 查看当前选择 | `~/.local/bin/paw-proxy status` |
| 更换节点 | `~/.local/bin/paw-proxy choose` |
| 更新订阅 | `~/.local/bin/paw-proxy import` |
| 从 Debian 本机文件导入 | `~/.local/bin/paw-proxy file` |
| 拒绝新代理请求 | `~/.local/bin/paw-proxy pause` |
| 测试 HTTPS 连接 | `curl --noproxy '' --proxy http://127.0.0.1:7890 --max-time 20 -IsS https://example.com/` |
| 启动或停止服务 | `systemctl --user start mihomo` 或 `systemctl --user stop mihomo` |
| 关闭登录自启并停止 | `systemctl --user disable --now mihomo` |

代理地址为 `http://127.0.0.1:7890` 或 `socks5h://127.0.0.1:7890`。HTTP 测试需确认目标网页也返回成功状态，单独的 CONNECT 成功只代表隧道建立。若没有选择节点，代理组默认拒绝连接。暂停不会断开已有长连接，需立即断开时停止服务。

服务跟随当前用户的 systemd 实例，登录时启动。未启用 linger 时，最后一个会话退出后服务可能随之停止。没有修改默认路由、系统代理、登录配置或工作台启动命令。

## 从头安装

在 Debian 13 amd64 上已验证 [Mihomo v1.19.35](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35) 的 Linux amd64 compatible 版本。以下命令从仓库根目录运行，仅适用于尚无同名配置和程序的普通用户，依赖 Bash、Python 3、curl、gzip、sha256sum 和用户级 systemd。

~~~bash
(
  set -eu
  umask 077
  test "$(id -u)" != 0
  test "$(uname -m)" = x86_64
  for path in ~/.config/mihomo ~/.local/bin/mihomo ~/.local/bin/paw-proxy ~/.config/systemd/user/mihomo.service; do
    if [[ -e "$path" || -L "$path" ]]; then echo "已有 $path，停止安装"; exit 1; fi
  done
  work=$(mktemp -d)
  trap 'rm -f -- "$work/mihomo.gz" "$work/mihomo"; rmdir "$work"' EXIT
  curl --proto '=https' -fsSL https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-linux-amd64-compatible-v1.19.35.gz -o "$work/mihomo.gz"
  echo "798912cbd19709af3851cfa774870c60750f6475d78dbf3379b56c68cd81ed6f  $work/mihomo.gz" | sha256sum -c -
  gzip -dc "$work/mihomo.gz" > "$work/mihomo"
  mkdir -p ~/.local/bin ~/.config/mihomo ~/.config/systemd/user
  install -m 700 "$work/mihomo" scripts/mihomo/paw-proxy ~/.local/bin/
  install -m 600 scripts/mihomo/config.yaml ~/.config/mihomo/
  install -m 600 scripts/mihomo/mihomo.service ~/.config/systemd/user/
  printf '%s\n' 'proxies:' '  - {name: "No subscription", type: reject}' > ~/.config/mihomo/nodes.yaml
  ~/.local/bin/mihomo -t -d "$HOME/.config/mihomo"
  systemctl --user daemon-reload
  systemctl --user enable --now mihomo
)
~~~

## 配置说明

- [Mihomo 代理集合](https://wiki.metacubex.one/config/proxy-providers/content/) 支持 Clash YAML、URI 和部分 Base64 节点列表。仅使用订阅中的节点，服务商的全局路由、监听器和面板配置不会生效。导入大小上限 8 MiB，按需手动更新。
- 管理接口使用 [Unix 套接字](https://wiki.metacubex.one/config/general/)，不设 TCP 控制端口。保持 `~/.config/mihomo/` 权限为 700，节点文件为 600。同一系统用户运行的其他程序仍可能读到节点配置。回环代理对本机其他进程可见，仅适合可信的单用户主机。
- 本工具不会自动把工作台切换到代理，也不会向代理服务上传工作台历史或账户凭据。除正常代理所需信息外，请勿将敏感数据交给不可信节点。
