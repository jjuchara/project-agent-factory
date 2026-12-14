#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ] || [ "$#" -lt 2 ]; then
  printf '%s\n' 'Usage on macOS: install-macos.sh <bundle-dir> <project-dir> [launcher arguments...]' >&2
  exit 2
fi

bundle=$(CDPATH= cd -- "$1" && pwd -P)
project=$(CDPATH= cd -- "$2" && pwd -P)
shift 2
if [ "$#" -eq 0 ]; then
  set -- project install preflight
fi
cd -- "$project"
exec "$bundle/helm-project" "$@"
