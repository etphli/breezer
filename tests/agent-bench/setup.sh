#!/bin/sh
set -eu
cd "$(dirname "$0")"
cache=$PWD/.cache
mkdir -p "$cache/dist"
export npm_config_cache="$cache/npm" UV_CACHE_DIR="$cache/uv" UV_PYTHON_INSTALL_DIR="$cache/python" BUN_INSTALL_CACHE_DIR="$cache/buncache"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$cache/browsers}"
cp package.json package-lock.json "$cache/"
npm ci --prefix "$cache" --no-audit --no-fund
export PATH="$cache/node_modules/.bin:$PATH"
playwright install chromium --no-shell
uv venv --allow-existing --python 3.12 "$cache/venv"
uv pip sync --python "$cache/venv/bin/python" requirements.txt
revision=207ff94264c81a9145e9fd9db26fc831aca06d38
if [ ! -d "$cache/ardia/.git" ]; then
 git init -q "$cache/ardia"
 git -C "$cache/ardia" fetch --depth=1 https://github.com/ardia-browser/plugins "$revision"
 git -C "$cache/ardia" checkout --detach FETCH_HEAD
fi
test "$(git -C "$cache/ardia" rev-parse HEAD)" = "$revision"
sh "$cache/ardia/plugins/cli/ts/scripts/build.sh" --version 0.11.0 --out "$cache/dist/ardia" --bun-only
mkdir -p "$cache/libexec"
cp "$cache/node_modules/esbuild/bin/esbuild" "$cache/libexec/esbuild"
"$cache/libexec/esbuild" --version
