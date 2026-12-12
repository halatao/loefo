#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ ${1:-} != --session ]]; then
  [[ $# == 1 ]] || { echo "Usage: bash smoke.sh path/to/loefo-desktop.tar.gz" >&2; exit 2; }
  [[ $(id -u) != 0 ]] || { echo "Run the desktop smoke test as an ordinary user." >&2; exit 2; }
  uid=$(id -u)
  if compgen -G "/tmp/loefo-desktop-$uid/*.json" >/dev/null || compgen -G "/run/user/$uid/loefo-desktop-$uid/*.json" >/dev/null; then
    echo "Use a dedicated test user. Uninstall revokes all desktop grants for the user's UID." >&2
    exit 2
  fi
  command -v xprop >/dev/null || { echo 'Install x11-utils for X11 focus verification.' >&2; exit 2; }
  archive=$(realpath -- "$1")
  temp=$(mktemp -d)
  trap 'rm -rf -- "$temp"' EXIT
  export HOME="$temp/home" XDG_RUNTIME_DIR="$temp/runtime"
  export XDG_DATA_HOME="$HOME/.local/share" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
  mkdir -m 700 -p "$HOME" "$XDG_RUNTIME_DIR"
  unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS AT_SPI_BUS_ADDRESS XAUTHORITY
  export XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 NO_AT_BRIDGE=0 LC_ALL=C.UTF-8
  xvfb-run -a -s '-screen 0 1280x900x24 -nolisten tcp' dbus-run-session -- bash "$root/smoke.sh" --session "$temp" "$archive"
  exit
fi

temp=$2
archive=$3
mkdir "$temp/package"
tar -xzf "$archive" -C "$temp/package"
mapfile -t installers < <(find "$temp/package" -type f -name install.sh)
[[ ${#installers[@]} == 1 ]]
(cd "$(dirname -- "${installers[0]}")" && bash ./install.sh none)
cli="$HOME/.local/bin/loefo-desktop"
gsettings set org.gnome.desktop.interface toolkit-accessibility true
openbox >"$temp/openbox.log" 2>&1 &
wm=$!
python3 "$root/fixture.py" editor "$temp" >"$temp/editor.log" 2>&1 &
editor=$!
python3 "$root/fixture.py" visual "$temp" >"$temp/visual.log" 2>&1 &
visual=$!
trap 'kill "$visual" "$editor" "$wm" 2>/dev/null || true' EXIT
for i in {1..100}; do
  [[ $(wmctrl -l | grep -c 'Loefo QA') == 2 ]] && break
  sleep .1
done
if ! node "$root/smoke.mjs" "$cli" "$temp" "${installers[0]}"; then
  wmctrl -lp >&2 || true
  xprop -root _NET_ACTIVE_WINDOW >&2 || true
  cat "$temp/openbox.log" "$temp/editor.log" "$temp/visual.log" >&2
  driver="$(dirname -- "${installers[0]}")/bin/computer-use-linux"
  timeout 12s python3 "$root/diagnose.py" "$driver" >&2 || true
  exit 1
fi
"$cli" uninstall
[[ -s "$temp/document.txt" && ! -e "$cli" ]]
bash "${installers[0]}" none
[[ $("$cli" reporting status) == '{"enabled":false}' ]]
"$cli" uninstall
