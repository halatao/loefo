#!/usr/bin/env bash
set -euo pipefail
umask 022
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
[[ "$(uname -s)-$(uname -m)" == Linux-x86_64 ]] || { echo 'Packaging requires Linux x86_64.' >&2; exit 1; }
version=$(node -p "require('./package.json').version")
name="loefo-desktop-$version-linux-x64"
out="${1:-$root/release}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
cache="${LOEFO_DOWNLOAD_CACHE:-$root/.test-state/linux-downloads}"
mkdir -p "$cache"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
pkg="$work/$name"
mkdir -p "$pkg"/{bin,lib,runtime,licenses,skills}

fetch_pinned() {
  local name=$1 hash=$2 url=$3
  if ! echo "$hash  $cache/$name" | sha256sum --check --status; then
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$work/$name"
    echo "$hash  $work/$name" | sha256sum --check --status
    mv -f -- "$work/$name" "$cache/$name"
  fi
}
node_archive=node-v22.24.0-linux-x64.tar.xz
fetch_pinned "$node_archive" d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 "https://nodejs.org/dist/v22.24.0/$node_archive"
driver=computer-use-linux-x86_64-unknown-linux-gnu
fetch_pinned "$driver" 133535be00516a8ed22dcbc552acc0958167a298d0ac6bed598dfee0e513895d "https://github.com/agent-sh/computer-use-linux/releases/download/v0.7.68/$driver"
fetch_pinned computer-use-linux-LICENSE 865367984df228c2bbf9df7e790b26c3b083376b705375db36a8a032daa03a25 "https://raw.githubusercontent.com/agent-sh/computer-use-linux/701622d1b2867c18527b4a19361640c398181999/LICENSE"
tar -xJOf "$cache/$node_archive" node-v22.24.0-linux-x64/bin/node > "$pkg/runtime/node"
tar -xJOf "$cache/$node_archive" node-v22.24.0-linux-x64/LICENSE > "$pkg/licenses/Node.txt"
install -m 755 "$cache/$driver" "$pkg/bin/computer-use-linux"
install -m 755 desktop/bin/loefo-desktop "$pkg/bin/"
install -m 755 desktop/install.sh "$pkg/install.sh"
chmod 755 "$pkg/runtime/node"
install -m 644 desktop/install.mjs dist/desktop/cli.mjs "$pkg/lib/"
install -m 644 LICENSE "$pkg/LICENSE"
install -m 644 "$cache/computer-use-linux-LICENSE" "$pkg/licenses/computer-use-linux.txt"
install -m 644 dist/desktop/THIRD-PARTY-NOTICES.txt "$pkg/licenses/"
install -d -m 755 "$pkg/skills/loefo-desktop"
install -m 644 skills/loefo-desktop/SKILL.md "$pkg/skills/loefo-desktop/"
printf '{"name":"loefo-desktop","version":"%s","type":"module"}\n' "$version" > "$pkg/package.json"
tar --sort=name --numeric-owner --owner=0 --group=0 --mtime='@0' -czf "$out/$name.tar.gz.tmp" -C "$work" "$name"
mv "$out/$name.tar.gz.tmp" "$out/$name.tar.gz"
(cd "$out" && sha256sum "$name.tar.gz" > SHA256SUMS-linux)
echo "Packaged $out/$name.tar.gz"
