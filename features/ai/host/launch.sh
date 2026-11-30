#!/bin/sh
set -eu
case "$0" in
  /*) host_dir=${0%/*} ;;
  *) host_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) ;;
esac
if [ "$#" -eq 1 ] && [ "$1" = 'chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/' ] \
  && [ -x "$host_dir/breezer-local-host" ]; then
  exec "$host_dir/breezer-local-host" "$@"
fi
node_path="$host_dir/../runtime/node"
if [ ! -x "$node_path" ]; then
  echo 'Breezer AI bundled Node.js runtime is missing. Reinstall Breezer.' >&2
  exit 1
fi
PATH="$host_dir/../runtime:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
unset NODE_OPTIONS NODE_PATH
exec "$node_path" "$host_dir/main.mjs" "$@"
