#!/bin/sh
# Render assets/dmg/background.html into the 1x + 2x background.tiff that
# script/package_breezer_dmg.py places in the disk image. Needs Google Chrome.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
source_html="$root/assets/dmg/background.html"
output="$root/assets/dmg/background.tiff"
chrome=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
[ -x "$chrome" ] || { echo "Set CHROME to a Google Chrome executable." >&2; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# tiffutil gives a file named @2x 144 dpi, so both pages are 660x420 points.
for scale in 1 2; do
  name=background.png
  [ "$scale" = 2 ] && name=background@2x.png
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --user-data-dir="$work/profile-$scale" --force-device-scale-factor="$scale" \
    --window-size=660,420 --virtual-time-budget=2000 \
    --screenshot="$work/$name" "file://$source_html" >/dev/null 2>&1
done

# A multi-resolution TIFF lets Finder pick the sharp image on Retina displays.
/usr/bin/tiffutil -cathidpicheck "$work/background.png" "$work/background@2x.png" -out "$work/background.tiff" >/dev/null
mv "$work/background.tiff" "$output"
echo "Rendered $output"
