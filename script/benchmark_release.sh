#!/bin/bash
# Run only on disposable macOS runners. Never replace an installed application.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "$(uname -m)" == arm64 ]]
work="$(mktemp -d "$RUNNER_TEMP/browsers.XXXXXX")"
fetch_app() (
  set -euo pipefail
  local tag="$1" dir="$work/$2"
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
  mkdir "$dir"
  cd "$dir"
  local image="Breezer-$tag-arm64.dmg"
  gh release download "$tag" --repo "$GITHUB_REPOSITORY" -p "$image" -p "$image.sha256"
  local digest
  digest="$(awk 'NR == 1 {print $1}' "$image.sha256")"
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]]
  printf '%s  %s\n' "$digest" "$image" | shasum -a 256 -c -
  printf '%s' "$digest" > "$dir/digest"
  hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$dir/mount" "$image"
  trap 'hdiutil detach "$dir/mount"' EXIT
  ditto "$dir/mount/Breezer.app" "$dir/Breezer.app"
  codesign --verify --deep --strict "$dir/Breezer.app"
  [[ "$(plutil -extract CFBundleShortVersionString raw "$dir/Breezer.app/Contents/Info.plist")" == "${tag#v}" ]]
)
# Build from this checkout while the DMGs download. Wait for both tasks
# before measuring so compilation cannot compete with a browser.
node --input-type=module - "$work" <<'JS' &
import { compileWindowProbe } from './script/benchmark_browsers.mjs';
await compileWindowProbe(process.argv[2]);
JS
compiler_pid=$!

candidate=(--breezer "$work/candidate/Breezer.app")
baseline=(--baseline-breezer "$work/baseline/Breezer.app")
chrome=(--chrome '/Applications/Google Chrome.app')
case "$MODE" in
  quick)
    case "$SHARD" in
      1) fetch_app "$CANDIDATE" candidate; apps=("${candidate[@]}") ;;
      2) fetch_app "$BASELINE" baseline; apps=("${baseline[@]}") ;;
      3) apps=("${chrome[@]}") ;;
      *) exit 2 ;;
    esac
    args=(--quick --new-tab-samples 3) ;;
  full)
    fetch_app "$CANDIDATE" candidate &
    candidate_pid=$!
    fetch_app "$BASELINE" baseline &
    baseline_pid=$!
    wait "$candidate_pid"
    wait "$baseline_pid"
    apps=("${candidate[@]}" "${baseline[@]}" "${chrome[@]}")
    args=(--full --new-tab-samples 40) ;;
  *) exit 2 ;;
esac
wait "$compiler_pid"
unset GH_TOKEN
node --input-type=module - "$work/native-window-probe" --run --initialized-profiles --shard "$SHARD" "${args[@]}" \
  "${apps[@]}" --output "$RUNNER_TEMP/measurement" <<'JS'
import { main } from './script/benchmark_browsers.mjs';
await main(process.argv.slice(3), process.argv[2]);
JS
if [[ "$MODE" == full ]]; then
  printf '{"candidate":"%s","baseline":"%s"}\n' "$(cat "$work/candidate/digest")" "$(cat "$work/baseline/digest")" > "$RUNNER_TEMP/measurement/images.json"
fi
