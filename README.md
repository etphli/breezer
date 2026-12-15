<p align="center">
  <img src="assets/branding/breezer-logo.png" width="192" height="192" alt="Breezer logo">
</p>

# Breezer

Breezer is Ethan's personal browser project. Its direction is a fast, efficient browser shaped around the way Ethan works.

[Website](https://breezer-browser.vercel.app) · [Download](https://breezer-browser.vercel.app/download) · [Privacy policy](https://breezer-browser.vercel.app/privacy-policy)

This repository is Breezer's home for source, branding, build tools, and tests. The starting implementation comes from [Helium](https://github.com/imputnet/helium) and Chromium.

## Direction

Breezer aims to reduce startup time, memory use, and energy use while making everyday browsing fit Ethan's workflow. Performance improvements are goals until implemented and measured.

## Current status

The browser foundation, logo, and first AI sidebar implementation are in place. The sidebar connects your signed-in Codex or Claude CLI, shows current-page context and screenshots, remembers your saved personal context, and provides visible browser control. Its default is GPT-6.1 Sol when your Codex account reports that model. Read the [AI sidebar guide](docs/ai-sidebar.md).

The custom [workspace and appearance settings](docs/workspace.md) provide left tabs, spaces, folders, and theme choices. The assistant occupies the right side of the window. Native component loading and the bundled AI host have been verified in a locally compiled app; the Command K shortcut still needs a native keyboard check.

Apple Silicon builds are available on the [Breezer releases page](https://github.com/etphli/breezer/releases). The repository also has a native Windows x64 build path.

## Source and tests

The macOS foundation is in [upstream/helium-macos](upstream/helium-macos). Shared patches, resources, translations, and tests are in its [helium-chromium](upstream/helium-macos/helium-chromium) directory. Those internal paths remain compatible with the inherited build tools.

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

Choose `assistant`, `workspace`, `settings`, `pages`, `whats-new`, or `translation` for the browser suite. Use `pages-and-whats-new` to run those two suites together. CI distributes the larger suites across separate runners. Add `--list` to see its files. Set `BREEZER_TEST_TIMINGS=/tmp/suite.jsonl` to record per-file durations. Evidence screenshots are optional: set `BREEZER_TEST_EVIDENCE=1`, or select `capture_evidence` in the workflow dispatch. Screenshots used by pixel assertions always run. The workflow's manual dispatch can also run the translation fixture across Chromium's real worker idle deadline.

Compiled Breezer browser tests and tests with live providers or signed packages need the corresponding build or test environment.

## Build Breezer

Follow the [Breezer macOS build guide](docs/building-breezer.md). Full Xcode 26 and the build dependencies are required.

On Windows, the [native Windows build guide](docs/building-windows.md) covers the x64 installer, portable ZIP, and browser import checks.

## Branding

The [Breezer logo](assets/branding/breezer-logo.png) is a full-resolution PNG with transparency around the app tile. OpenAI's built-in image generation tool created it from the [saved prompt](assets/branding/logo-prompt.txt).

## Credits and licensing

Breezer builds on Helium, Chromium, ungoogled-chromium, and their contributors' work. Their copyright notices and licence terms remain in the source.

Helium-authored source is GPL-3.0. Imported third-party code retains its original licences. See [LICENSE](LICENSE) and [LICENSE.ungoogled_chromium](LICENSE.ungoogled_chromium).
