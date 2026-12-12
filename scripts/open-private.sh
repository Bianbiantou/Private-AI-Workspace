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
echo '请保持此窗口打开。按 Ctrl+C 可断开转发。'
exec sleep infinity
