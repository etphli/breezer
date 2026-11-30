# Designed DMG window (from 1.3.7)

![Breezer DMG window in Dark mode, and in Light mode with Finder's path bar](window-preview.jpg)

`window-preview.jpg` is a composite, not a Finder screenshot. The agent session could not capture the screen because it had no Screen Recording permission. The composite uses the committed `assets/dmg/background.tiff` (2x page), Breezer's real `app.icns`, and macOS's Applications folder and alias badge icons. It places them at the positions in `script/package_breezer_dmg.py`. Finder draws the real labels and the title bar.

## What was checked on 2026-11-30 (macOS 26, Apple Silicon)

- `python3 script/package_breezer_dmg.py ~/Applications/Breezer.app …/Breezer-arm64.dmg` finished. The packager's own checks passed: it remounted the compressed image and found the app, Applications link, background, volume icon with `kHasCustomIcon`, and a `.DS_Store` with the exact layout and no builder home path.
- `shasum -a 256 -c` passed for the checksum sidecar.
- Opening the DMG with `open` mounted it at `/Volumes/Breezer`. Finder reported window bounds `200, 140, 860, 568`, a hidden toolbar, 112-point icons, Breezer.app at `165, 204` and Applications at `495, 204`.
- `codesign --verify --deep --strict /Volumes/Breezer/Breezer.app` passed.
- AppKit reads `background.tiff` as two 660×420-point representations: 660×420 pixels and 1320×840 pixels.
- `python3 -B tests/build_tooling_test.py`: 22 tests OK.

## Known limits

- Finder's path bar is a global Finder setting. People who turned it on see it across the bottom of the window. The artwork keeps its content above that area.
- The label plates are mid-tone, so black and white label text both reach at least 4.5:1 contrast. Neither appearance was screenshotted in Finder.
- The DMG and app are still ad hoc signed and not notarized. The footer explains the Open Anyway step.
