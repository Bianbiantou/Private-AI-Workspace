#!/usr/bin/env bash
# Debian 13 amd64, per-user installation. Do not touch system packages or shell rc files.
set -euo pipefail
[[ $EUID != 0 && $(uname -sm) == 'Linux x86_64' ]] || { echo '需要普通用户及 Linux x86_64。' >&2; exit 1; }
umask 077
node_dir=node-v24.24.0-linux-x64
sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
base="$HOME/.local/share/paw"
bin="$HOME/.local/bin"
mkdir -p "$base" "$bin"
for tool in node npm npx codex pnpm; do
  if [[ -e "$bin/$tool" || -L "$bin/$tool" ]]; then
    [[ $(readlink "$bin/$tool" || true) == "$base/$node_dir/bin/$tool" ]] || {
      echo "已有 $bin/$tool，停止安装以免覆盖。" >&2
      exit 1
    }
  fi
done
if [[ ! -d "$base/$node_dir" ]]; then
  work=$(mktemp -d "$base/install.XXXXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  curl --proto '=https' -fsSL --retry 2 --max-time 300 "https://nodejs.org/dist/v24.24.0/$node_dir.tar.xz" -o "$work/node.tar.xz"
  echo "$sha  $work/node.tar.xz" | sha256sum -c -
  tar -xJf "$work/node.tar.xz" -C "$work"
  mv -T "$work/$node_dir" "$base/$node_dir"
fi
export PATH="$base/$node_dir/bin:$PATH"
npm install --global --prefix "$base/$node_dir" --no-audit --no-fund --fetch-retries=2 pnpm@11.25.0 @openai/codex@0.167.2
for tool in node npm npx codex pnpm; do
  [[ -L "$bin/$tool" ]] || ln -s "$base/$node_dir/bin/$tool" "$bin/$tool"
  "$bin/$tool" --version
done
python3 --version
echo '本次终端可执行 export PATH="$HOME/.local/bin:$PATH"。'
