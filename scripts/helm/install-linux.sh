#!/bin/sh
set -eu

case "$(uname -s)" in
  Linux|FreeBSD) ;;
  *) printf '%s\n' 'Use the installer for the current host platform.' >&2; exit 2 ;;
esac
if [ "$#" -lt 2 ]; then
  printf '%s\n' 'Usage: install-linux.sh <bundle-dir> <project-dir> [launcher arguments...]' >&2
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
