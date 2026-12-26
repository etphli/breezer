<p align="center">
  <img src="assets/branding/breezer-logo.png" width="104" height="104" alt="">
</p>

<h1 align="center">Breezer</h1>
<p align="center"><strong>A browser for people with too many tabs.</strong></p>
<p align="center">
  <a href="https://breezer-browser.vercel.app/download"><strong>Download Breezer</strong></a> ·
  <a href="https://breezer-browser.vercel.app/#demo">Try the live demo</a> ·
  <a href="https://github.com/etphli/breezer/releases">Releases</a> ·
  <a href="https://breezer-browser.vercel.app/privacy-policy">Privacy</a>
</p>

Breezer is a free, open-source Chromium browser with vertical tabs, built-in ad blocking and an optional assistant that works alongside the page. No account needed to browse.

[![Breezer’s Coast background on New Tab with the optional clock and Search and Ask box](docs/releases/1.4.0/new-tab.jpg)](https://breezer-browser.vercel.app/#demo)

## Keep the tabs. Lose the hunt.

**Switch projects in one click.** Put the brief, mockups and feedback in a Studio space. Keep train tickets and hotel bookings in Travel. Switch from the dock and the sidebar changes with you. Long page titles stay readable, folders fold away and Peek opens a favourite without taking you away from your work.

**Block ads from the first page.** Breezer ships with a built-in blocker based on uBlock Origin. It filters ads and trackers without a trip to the extension store.

**Ask about what’s in front of you.** Press Tab in the New Tab search box to ask a question. Connect Codex or Claude, choose when to share the page and watch browser control work inside a blue frame. Press Escape to take over. [How the assistant works](docs/ai-sidebar.md)

**Make it yours.** Pick a landscape, tune the sidebar glass or build a light and dark theme from one colour. Bring your bookmarks, history and passwords over from Chrome. [Explore workspace settings](docs/workspace.md)

## New in 1.4.1

Breezer 1.4.1 is out for Apple Silicon Macs. [Release notes](https://github.com/etphli/breezer/releases/tag/v1.4.1)

- Search a closed folder by title or address. Hover over the folder or focus it and press **F4**, then press **Enter** to open a match.
- Jump back to the active tab with the arrow at the edge of the sidebar.
- Name a pair of pages in Split View and reopen both addresses on the same device.
- Capture an element, a region, the visible area or a whole page. Review the result before copying it or saving a PNG.
- Set up a new profile with a new opening and a shorter guide. Breezer AI is optional, and setup checks for Codex and Claude Code when you install it.

## How quickly does a page appear?

On an 8 GB M1 MacBook Air, Breezer 1.4.0 showed the first content on a local test page in **108.5 ms in a new tab** and **151.0 ms in a new window**. Chrome 158 took 229.9 ms and 269.2 ms on the same machine. Each result is the median of five session medians. [See all 100 measurements](docs/site-paint.md) or [explore the comparison](https://breezer-browser.vercel.app/#benchmarks).

## Get Breezer

[Download for Apple Silicon Macs](https://breezer-browser.vercel.app/download) or [browse release files and checksums](https://github.com/etphli/breezer/releases). Linux x86-64 is planned for the next update.

## Source and tests

Start with [Breezer’s workspace and assistant](features/ai), the [website](site) or the [build scripts](script). The [macOS source](upstream/helium-macos) and [shared Chromium patches](upstream/helium-macos/helium-chromium) keep their original directory names for build compatibility.

[upstream.lock.json](upstream.lock.json) records the exact source commits and reference download checksum. Both upstream histories are retained. The READMEs describe Breezer; their original upstream versions are [archived separately](docs/upstream-originals).

Verify the source import:

```sh
python3 script/verify_upstream.py
```

Run every inherited Python test and the configuration checks:

```sh
python3.10 -m venv .venv
.venv/bin/python -m pip install -r upstream/helium-macos/helium-chromium/.requirements.txt
.venv/bin/python script/check_helium.py
```

GitHub Actions runs the full Linux suite on pushes to main and on a manual `full` run. Pull requests compare the merge tree to its first parent and run affected checks. Shared inputs, unknown paths and missing diffs run everything. Select `last-commit` in **Breezer source and tests** to check just the most recent commit on a branch.

For repeated checks on a feature branch, use `incremental`. It checks all changes since the latest successful manual `full` run on this branch in the past 24 hours. An unchanged commit reuses that result. If the reference is missing, outside the fetched history or no longer an ancestor, the workflow runs every suite. Requesting screenshots or the real translation idle deadline also forces a full run.

```sh
gh workflow run checks.yml --ref "$(git branch --show-current)" -f suite=incremental
```

Run [hosted benchmarks](docs/browser-benchmark.md#run-on-github-actions) to keep working while GitHub measures the branch and released browsers.

The inherited tests run on Linux. One inherited test assumes Linux's `/bin/false` path, which is `/usr/bin/false` on this Mac. The test is preserved without skips or edits.

Run Breezer's JavaScript unit and browser fixture suites separately:

```sh
node tests/run-node-tests.mjs unit
npm ci --ignore-scripts --prefix tests/ai
(cd tests/ai && npx playwright install chromium)
node tests/run-node-tests.mjs workspace
```

Choose `assistant`, `workspace`, `settings`, `pages`, `whats-new`, or `translation` for the browser suite. Use `pages-and-whats-new` to run those two suites together. Add `--list` to see the files in a suite.

CI splits JavaScript unit tests across two runners. To reproduce one half, run `node tests/run-node-tests.mjs unit-js --test-shard=1/2` or use `2/2`. Run individual browser groups by name with the same script. For example, `setup-launch`, `setup-choices` and `setup-import` together cover `onboarding`. The `site` job runs `npm test --prefix site`.

Set `BREEZER_TEST_TIMINGS=/tmp/suite.jsonl` to record per-file durations. Evidence screenshots are optional: set `BREEZER_TEST_EVIDENCE=1`, or select `capture_evidence` in the workflow dispatch. Screenshots used by pixel assertions always run. The workflow's manual dispatch can also run the translation fixture across Chromium's real worker idle deadline.

Compiled Breezer browser tests and tests with live providers or signed packages need the corresponding build or test environment.

## Build Breezer

Follow the [Breezer macOS build guide](docs/building-breezer.md). Full Xcode 26 and the build dependencies are required.

On Windows, the [native Windows build guide](docs/building-windows.md) covers the x64 installer, portable ZIP, and browser import checks.

## Branding

The [Breezer logo](assets/branding/breezer-logo.png) is a full-resolution PNG with transparency around the app tile. OpenAI's built-in image generation tool created it from the [saved prompt](assets/branding/logo-prompt.txt).

## Credits and licensing

Breezer builds on Helium, Chromium, ungoogled-chromium, and their contributors' work. Their copyright notices and licence terms remain in the source.

Helium-authored source is GPL-3.0. Imported third-party code retains its original licences. See [LICENSE](LICENSE) and [LICENSE.ungoogled_chromium](LICENSE.ungoogled_chromium).
