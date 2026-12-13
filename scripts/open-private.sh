#!/usr/bin/env bash
# Run in an interactive SSH session with loopback port forwarding.
set -eu
[[ $EUID != 0 && -t 0 && -t 1 ]] || { echo '请使用 ssh -t 和普通用户连接。' >&2; exit 1; }
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
systemctl --user start paw-private.service
for i in {1..30}; do
  if curl --noproxy '*' --max-time 2 --fail -s http://127.0.0.1:14311/api/setup >/dev/null; then break; fi
  sleep 1
done
systemctl --user is-active --quiet paw-private.service
curl --noproxy '*' --max-time 2 --fail -sS http://127.0.0.1:14311/api/setup >/dev/null
node scripts/setup-owner.mjs --if-needed
echo
echo '本机浏览器请打开 http://127.0.0.1:14311/'
echo '本机地址需要保持此窗口打开。按 Ctrl+C 只会断开 SSH 转发。'
if [[ $(loginctl show-user "$EUID" -p Linger --value 2>/dev/null) == yes &&
      $(systemctl --user is-enabled paw-private.service 2>/dev/null) == enabled ]]; then
  echo 'Debian 已配置账号服务常驻。私网访问无需保持这个窗口，可在「账号安全 → 服务器状态」检查。'
else
  echo '尚未确认 Debian 常驻设置。最后一个登录会话退出或服务器重启后，工作台可能不可用。'
fi
exec sleep infinity
