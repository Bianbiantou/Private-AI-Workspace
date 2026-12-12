#!/usr/bin/env bash
# Prepare the local-only file service for the current Debian user.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
[[ $EUID != 0 && $(uname -sm) == 'Linux x86_64' && -n ${XDG_RUNTIME_DIR:-} ]] || {
  echo '需要 Debian x86_64 上的普通用户和用户级 systemd。' >&2
  exit 1
}
[[ "$PWD" == "$HOME/projects/private-ai-workspace" && -x "$HOME/.local/bin/node" ]] || {
  echo '请先核对服务模板中的项目路径和 Node 路径。' >&2
  exit 1
}
unit="$HOME/.config/systemd/user/paw-private.service"
template=scripts/systemd/paw-private.service
if [[ -L "$unit" || ( -e "$unit" && ! -f "$unit" ) ]]; then
  echo '已有同名路径，请先核对。' >&2
  exit 1
fi
if [[ -f "$unit" ]] && ! cmp -s "$template" "$unit"; then
  echo '同名服务配置不同，停止安装以免覆盖。' >&2
  exit 1
fi
for tool in pnpm systemd-analyze systemctl curl; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool" >&2; exit 1; }
done
node --input-type=module -e "import {argon2} from 'node:crypto'; import {DatabaseSync} from 'node:sqlite';"
systemd-analyze --user verify "$template"
pnpm build
bash scripts/install-sandbox.sh
pnpm check:private
if [[ ! -e "$unit" ]]; then
  install -Dm600 "$template" "$unit"
  systemctl --user daemon-reload
fi
running=0
if systemctl --user is-active --quiet paw-private.service; then
  running=1
else
  systemctl --user start paw-private.service
fi
for i in {1..30}; do
  if curl --noproxy '*' --max-time 2 -fs http://127.0.0.1:14311/api/setup >/dev/null; then break; fi
  sleep 1
done
systemctl --user is-active --quiet paw-private.service
curl --noproxy '*' --max-time 2 -fsS http://127.0.0.1:14311/api/setup >/dev/null
if [[ $running == 1 ]]; then
  echo '保留了现有服务进程。更新代码后，请等待任务结束再手动重启。'
fi
echo '账号版已在本机 14311 端口响应。可用 Windows 的 Open-PAW.cmd 连接。'
