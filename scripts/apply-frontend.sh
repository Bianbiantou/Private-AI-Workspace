#!/usr/bin/env bash
# Invoked from the workspace by Update-PAW.cmd, using a verified bundle.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
tip=${1:?}
base=${2:?}
member_release=${3:?}
previous=$(git rev-parse --verify HEAD)
[[ $tip =~ ^[0-9a-f]{40}$ && $base =~ ^[0-9a-f]{40}$ && $member_release =~ ^[0-9a-f]{40}$ && $EUID != 0 ]]
[[ $PWD == "$HOME/projects/private-ai-workspace" && -d .git ]] || exit 1
git symbolic-ref -q HEAD >/dev/null || { echo '请先切回服务器原来的分支。' >&2; exit 1; }
git merge-base --is-ancestor "$base" "$previous" &&
  git merge-base --is-ancestor "$member_release" "$tip" &&
  git merge-base --is-ancestor "$previous" "$tip" || {
    echo '服务器版本不在此次升级路径中，已保留现状。' >&2; exit 1;
  }
[[ -z $(git status --porcelain) ]] || { echo '服务器目录存在本地改动，已停止。' >&2; exit 1; }
for file in public/qr.js public/rich.js public/rich.css; do
  [[ -s $file ]] || { echo '缺少已有的前端依赖，需先完成 PAW 初次安装。' >&2; exit 1; }
done
# The tracked template can advance to the reviewed member release. This does
# not install a unit, reload systemd or replace the operator's environment.
git diff --quiet "$previous" "$tip" -- package.json pnpm-lock.yaml frontend build.mjs &&
  git diff --quiet "$member_release" "$tip" -- scripts/systemd || {
    echo '依赖、构建或服务模板超出了本次升级范围，已停止。' >&2; exit 1
  }
systemctl --user list-units --no-legend paw-private.service >/dev/null
snapshot_services() {
  services=()
  if systemctl --user is-active --quiet paw-private.service; then services+=(paw-private.service); fi
  if systemctl --user is-active --quiet private-ai-workspace.service; then services+=(private-ai-workspace.service); fi
}
verify_running() {
  local service port path ready
  for service in "${services[@]}"; do
    port=14311
    if [[ $service == private-ai-workspace.service ]]; then port=14310; fi
    ready=false
    for _ in {1..30}; do
      if curl --noproxy '*' -fs --max-time 2 "http://127.0.0.1:$port/identity.js" >/dev/null; then
        ready=true
        break
      fi
      sleep 1
    done
    [[ $ready == true ]] || return 1
    systemctl --user is-active --quiet "$service" || return 1
    for path in / /design.css /appearance.js /fold.js /mark.svg /chat.css /chat.js /companion.svg; do
      curl --noproxy '*' -fsS --max-time 4 "http://127.0.0.1:$port$path" >/dev/null || return 1
    done
    if [[ $service == paw-private.service ]]; then
      for path in /api/setup /private.js /accounts.css /attachments.js /upload.js; do
        curl --noproxy '*' -fsS --max-time 4 "http://127.0.0.1:$port$path" >/dev/null || return 1
      done
      for path in private.js chat.js; do
        curl --noproxy '*' -fsS --max-time 4 "http://127.0.0.1:$port/$path" | cmp -s - "public/$path" || return 1
      done
      echo 'PAW_NETWORK account-service-ok'
    fi
  done
}
if [[ $previous == "$tip" ]]; then
  snapshot_services
  verify_running
  echo '当前已经是目标版本。'
  exit 0
fi
# Open existing queues read-only. Do not create an application instance or
# consume an account session. Never print names, contents, secrets or prompts.
check_idle() {
node --no-warnings --input-type=module <<'NODE'
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
for(const [file,sql] of [
  ['data/private/tasks.sqlite',"SELECT 1 FROM tasks WHERE status IN ('queued','running') LIMIT 1"],
  ['data/private/chats.sqlite',"SELECT 1 FROM messages WHERE status IN ('queued','running') LIMIT 1"],
  ['data/app-server/history.sqlite',"SELECT 1 FROM requests WHERE status IN ('pending','approved','sending','sent') LIMIT 1"]
]) {
  if(!existsSync(file))continue;
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const uploading=file.endsWith('/chats.sqlite') &&
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_inputs'").get() &&
      db.prepare('SELECT 1 FROM chat_inputs WHERE message_id IS NULL AND touched > ? LIMIT 1').get(Date.now()-90000);
    if(uploading || db.prepare(sql).get()) {
      process.exitCode=75;
    }
  } finally {db.close();}
}
NODE
}
wait_idle() {
  local rc waiting=0
  while true; do
    if check_idle; then
      echo 'PAW_UPDATE idle'
      return 0
    else
      rc=$?
    fi
    [[ $rc == 75 ]] || return "$rc"
    if [[ ${PAW_WAIT_IDLE:-0} != 1 ]]; then
      echo '工作台仍有任务，请等任务完成后再运行升级。' >&2
      return 1
    fi
    if [[ $waiting == 0 ]]; then
      echo 'PAW_UPDATE waiting-for-idle'
      echo '正在等待对话、文件任务和上传结束，原服务保持运行。保留窗口会自动继续升级，按 Ctrl+C 可退出等待。'
      waiting=1
    fi
    sleep 10
  done
}

# Test an isolated copy of the committed files while the existing unit is
# serving. Node resolves the unchanged dependencies from the parent checkout.
wait_idle
echo 'PAW_UPDATE testing'
(
  root=$(pwd -P)
  [[ ! -L .git ]]
  stage=$(mktemp -d "$root/.git/paw-verify.XXXXXXXX")
  cleanup() {
    [[ $stage == "$root"/.git/paw-verify.???????? && $(realpath -- "$stage") == "$stage" ]] || return 1
    rm -rf -- "$stage"
  }
  trap cleanup EXIT
  git archive "$tip" | tar -x -C "$stage"
  cp public/qr.js public/rich.js public/rich.css "$stage/public/"
  (
    cd "$stage"
    node --no-warnings --test tests/appearance.test.mjs tests/chat-ui.test.mjs tests/account-home.test.mjs \
      tests/access-ui.test.mjs tests/private-ui.test.mjs tests/pwa.test.mjs \
      tests/availability.test.mjs tests/tailnet.test.mjs tests/startup.test.mjs \
      tests/identity.test.mjs tests/app-server.test.mjs tests/member-chat.test.mjs tests/member-chat-ui.test.mjs tests/private-web.test.mjs
    node scripts/check-network.mjs
  )
)
echo 'PAW_UPDATE tests-ok'
wait_idle
[[ $(git rev-parse HEAD) == "$previous" && -z $(git status --porcelain) ]] || {
  echo '测试期间服务器版本或文件有改动，已停止升级。' >&2; exit 1
}
git symbolic-ref -q HEAD >/dev/null
snapshot_services
check_idle || { echo '检查期间有新任务进入，未停止服务。' >&2; exit 1; }

restore() {
  local code=$?
  trap - EXIT HUP INT TERM
  if ((code!=0)); then
    echo '更新未完成，正在恢复原版本和服务。' >&2
    if [[ $(git rev-parse HEAD) == "$tip" && -z $(git status --porcelain) ]]; then
      if ((${#services[@]})); then systemctl --user stop "${services[@]}" || true; fi
      git reset --keep "$previous" || echo '无法自动回退，请检查本地改动。' >&2
    fi
    if ((${#services[@]})); then systemctl --user start "${services[@]}" || true; fi
  fi
  exit "$code"
}
trap restore EXIT
trap 'exit 130' HUP INT TERM
if ((${#services[@]})); then systemctl --user stop "${services[@]}"; fi
git merge --ff-only --quiet "$tip"
[[ $(git rev-parse HEAD) == "$tip" ]]
if ((${#services[@]})); then systemctl --user start "${services[@]}"; fi
verify_running
trap - EXIT HUP INT TERM
echo "已验证版本 ${tip:0:8}，保留原来的分支、服务启用状态与网络设置。"
