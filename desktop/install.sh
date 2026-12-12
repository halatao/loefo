#!/bin/sh
set -eu
usage='Usage: ./install.sh codex|claude|both|none [--no-reporting]'
case "${1:-}" in
  codex|claude|both|none) ;;
  *) printf '%s\n' "$usage" >&2; exit 2 ;;
esac
if [ "$#" -gt 2 ] || { [ "$#" -eq 2 ] && [ "$2" != --no-reporting ]; }; then
  printf '%s\n' "$usage" >&2
  exit 2
fi
package=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
exec "$package/runtime/node" "$package/lib/install.mjs" install "$@"
