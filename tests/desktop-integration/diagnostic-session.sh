#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} != --session ]]; then
  # cli executable, bundled fixture JS, fixed output JSON
  [[ $# == 3 && $(id -u) != 0 ]]
  temp=$(mktemp -d)
  trap 'rm -rf -- "$temp"' EXIT
  export HOME="$temp/home" XDG_RUNTIME_DIR="$temp/runtime"
  mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
  unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS AT_SPI_BUS_ADDRESS XAUTHORITY
  export XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 NO_AT_BRIDGE=0 LC_ALL=C.UTF-8
  xvfb-run -a -s '-screen 0 1280x900x24 -nolisten tcp' dbus-run-session -- bash "$0" --session "$@"
  exit
fi

shift
gsettings set org.gnome.desktop.interface toolkit-accessibility true
openbox >/dev/null 2>&1 &
wm=$!
echo 'Loefo fixture' > "$HOME/loefo-report-fixture.txt"
mousepad --disable-server "$HOME/loefo-report-fixture.txt" >/dev/null 2>&1 &
editor=$!
trap 'kill "$editor" "$wm" 2>/dev/null || true' EXIT
node "$2" "$1" "$3"
