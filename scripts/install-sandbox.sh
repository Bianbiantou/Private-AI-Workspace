#!/usr/bin/env bash
# Install an isolated per-user daemon. No root service, default context, published port or system changes.
set -euo pipefail
umask 077
[[ $EUID != 0 && $(uname -sm) == 'Linux x86_64' && -n ${XDG_RUNTIME_DIR:-} ]] || {
  echo '需要 Debian x86_64 上的普通用户和用户级 systemd。' >&2
  exit 1
}
cd "$(dirname "$0")/.."
for cmd in python3 node curl tar sha256sum newuidmap newgidmap slirp4netns systemctl systemd-analyze; do
  command -v "$cmd" >/dev/null || { echo "缺少 $cmd" >&2; exit 1; }
done
version=29.10.2
dir="$HOME/.local/share/paw/docker-$version"
unit="$HOME/.config/systemd/user/paw-docker.service"
cache="$PWD/runtime/docker-paw"
mkdir -p "$HOME/.local/share/paw" "$cache"
if [[ ! -e "$dir" && ! -L "$dir" ]]; then
  fetch() (
    local file="$cache/$1" digest="$2" temp
    if [[ -f "$file" && ! -L "$file" ]] && printf '%s  %s\n' "$digest" "$file" | sha256sum --check --status; then
      echo "$1 cached, verified"
      exit 0
    fi
    temp=$(mktemp "$cache/.$1.XXXXXXXX")
    trap 'rm -f -- "$temp"' EXIT
    curl --proto '=https' --proto-redir '=https' --retry 2 --max-time 300 -fsSL \
      "https://download.docker.com/linux/static/stable/x86_64/$1" -o "$temp"
    printf '%s  %s\n' "$digest" "$temp" | sha256sum --check -
    mv -T -- "$temp" "$file"
  )
  fetch docker-$version.tgz 6813af07af22b513006ef8c5a06ce9de8e19342274fdd300999ebd11ef5501d9
  fetch docker-rootless-extras-$version.tgz 6d5c1ca19b94d47a7fe07af0156fb1a228728880d2a45baaa013afa39bf2d200
  work=$(mktemp -d "$HOME/.local/share/paw/.docker.XXXXXXXX")
  for file in "docker-$version.tgz" "docker-rootless-extras-$version.tgz"; do
    tar -xzf "$cache/$file" -C "$work" --strip-components=1 --no-same-owner
  done
  mv -T "$work" "$dir"
fi
export PATH="$dir:$PATH"
export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/paw-docker.sock"
[[ -x "$dir/docker" && ! -L "$dir" ]]
if [[ -L "$unit" || ( -e "$unit" && ! -f "$unit" ) ]]; then
  echo '已有同名路径，请先核对。' >&2
  exit 1
elif [[ -f "$unit" ]]; then
  cmp scripts/systemd/paw-docker.service "$unit" || { echo '同名服务已存在，请先核对。' >&2; exit 1; }
else
  systemd-analyze --user verify scripts/systemd/paw-docker.service
  install -Dm600 scripts/systemd/paw-docker.service "$unit"
  systemctl --user daemon-reload
fi
systemctl --user start paw-docker
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=rootless'
image=$(node --input-type=module -e "import {image} from './sandbox.mjs';console.log(image)")
if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker pull "$image"
fi
python3 -I scripts/prepare-wheels.py
node scripts/check-sandbox.mjs
