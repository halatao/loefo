#!/bin/sh
set -eu
case "${1:-}" in
  codex|claude|both|none) ;;
  *) printf '%s\n' 'Usage: ./install.sh codex|claude|both|none' >&2; exit 2 ;;
esac
[ "$#" -eq 1 ] || { printf '%s\n' 'Expected one client selection.' >&2; exit 2; }
package=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
exec "$package/runtime/node" "$package/lib/install.mjs" install "$1"
