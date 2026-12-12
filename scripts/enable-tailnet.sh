#!/usr/bin/env bash
# Explicit opt-in to Serve. Never run Funnel or reset another application's configuration.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
[[ $EUID != 0 && ${XDG_RUNTIME_DIR:-} == "/run/user/$EUID" ]] || {
  echo '请使用已登录的普通 Debian 用户。' >&2
  exit 1
}
unit="$HOME/.config/systemd/user/paw-private.service"
template=scripts/systemd/paw-private.service
cmp -s "$unit" "$template" || { echo '请先核对并安装最新版账号服务模板。' >&2; exit 1; }
origin=$(tailscale status --json | node --input-type=module -e '
  import {readFileSync} from "node:fs";
  import {validateOrigin} from "./tailnet.mjs";
  const s = JSON.parse(readFileSync(0,"utf8"));
  const name = s.Self?.DNSName?.replace(/\.$/,"");
  if (s.BackendState !== "Running" || !s.CertDomains?.includes(name)) {
    console.error("请先确认 Tailscale 已连接，并为这台设备启用 HTTPS。");
    process.exit(1);
  }
  console.log(validateOrigin("https://" + name));
')
target=http://127.0.0.1:14312
directory="$HOME/.config/private-ai-workspace"
config="$directory/tailnet.env"
mode() {
  tailscale serve status --json | node --input-type=module -e '
    import {readFileSync} from "node:fs";
    const cfg = JSON.parse(readFileSync(0,"utf8")) || {};
    const [origin,target] = process.argv.slice(1);
    const host = new URL(origin).host + ":443";
    if (!Object.keys(cfg).length) console.log("empty");
    else if (cfg.TCP?.["443"]?.HTTPS && cfg.Web?.[host]?.Handlers?.["/"]?.Proxy === target &&
      !Object.values(cfg.AllowFunnel || {}).some(Boolean)) console.log("ours");
    else { console.error("已有其他 Tailscale 转发配置，请先核对，未修改。"); process.exit(1); }
  ' "$origin" "$target"
}
before=$(mode)
[[ "$before" == "empty" || "$before" == "ours" ]]
systemctl --user start paw-private
for i in {1..20}; do
  if curl --noproxy '*' --max-time 2 -fs http://127.0.0.1:14311/api/setup >/dev/null; then break; fi
  sleep 1
done
node --input-type=module <<'JS'
import {DatabaseSync} from 'node:sqlite';
const res = await fetch('http://127.0.0.1:14311/api/setup');
if (!res.ok || !(await res.json()).initialized) {
  console.error('请先通过本机或 SSH 完成管理员初始化。');
  process.exit(1);
}
const db = new DatabaseSync('data/private/tasks.sqlite',{readOnly:true});
const busy = db.prepare("SELECT 1 FROM tasks WHERE status IN ('queued','running') LIMIT 1").get();
db.close();
if (busy) {
  console.error('仍有未结束的任务。请等任务结束再启用私网入口。');
  process.exit(1);
}
JS
[[ ! -L "$directory" && ! -L "$config" ]] || { echo '配置路径异常，已停止。' >&2; exit 1; }
mkdir -p "$directory"
if [[ -e "$config" ]]; then
  [[ -f "$config" ]] && printf 'PAW_TAILNET_ORIGIN=%s\n' "$origin" | cmp -s - "$config" || {
    echo '已有不同的私网配置，请先核对，未覆盖。' >&2
    exit 1
  }
else
  (set -o noclobber; printf 'PAW_TAILNET_ORIGIN=%s\n' "$origin" > "$config")
fi
own_listener() {
  local pid
  pid=$(systemctl --user show paw-private -p MainPID --value)
  [[ $pid != 0 ]] && ss -H -ltnp '( sport = :14312 )' | grep -F '127.0.0.1:14312' | grep -Fq "pid=$pid,"
}
if ! own_listener; then
  if [[ -n $(ss -H -ltn '( sport = :14312 )') ]]; then
    echo '14312 端口已被其他服务使用，停止配置。' >&2
    exit 1
  fi
  systemctl --user daemon-reload
  systemctl --user restart paw-private
  for i in {1..20}; do
    own_listener && break
    sleep 1
  done
fi
own_listener
# Without a private-network identity the dedicated listener must refuse all pages.
[[ $(curl --max-time 3 --noproxy '*' -sS -o /dev/null -w '%{http_code}' "$target/") == 403 ]]
if [[ "$before" == empty ]]; then
  [[ $(mode) == empty ]]
  tailscale serve --bg --https=443 "$target"
fi
[[ $(mode) == ours ]]
printf '账号版私网入口 %s/\n' "$origin"
echo '在已登录 Tailscale 且有权限的设备上访问。工作台仍需密码与动态码。'
