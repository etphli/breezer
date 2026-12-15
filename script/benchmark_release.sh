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
  hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$dir/mount" "$image"
  trap 'hdiutil detach "$dir/mount"' EXIT
  ditto "$dir/mount/Breezer.app" "$dir/Breezer.app"
  codesign --verify --deep --strict "$dir/Breezer.app"
  [[ "$(plutil -extract CFBundleShortVersionString raw "$dir/Breezer.app/Contents/Info.plist")" == "${tag#v}" ]]
)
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
unset GH_TOKEN
node script/benchmark_browsers.mjs --run --initialized-profiles --shard "$SHARD" "${args[@]}" \
  "${apps[@]}" --output "$RUNNER_TEMP/measurement"
