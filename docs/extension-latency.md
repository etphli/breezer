# Breezer extension performance against [v1.3.7](https://github.com/etphli/breezer/releases/tag/v1.3.7)

Restoring 500 pinned tabs without saved assignments took 82.5% less time at the median and 81.1% less at p99. The sidebar now builds one URL index for the window. Ordinary tabs already have assignments and benefit mainly from skipping Settings and Welcome. These measurements cover the extension in headless Chromium. They do not establish an 80% speedup across the browser.

| Chromium fixture | v1.3.7 median | PR median | v1.3.7 p99 | PR p99 |
|---|---:|---:|---:|---:|
| Sidebar with 500 unassigned pins | 223.2 ms | 39.1 ms | 350.6 ms | 66.1 ms |
| Sidebar with 500 ordinary tabs | 42.8 ms | 41.1 ms | 69.7 ms | 63.8 ms |
| Synchronous activation handlers | 0.7 ms | 0.2 ms | 1.4 ms | 0.5 ms |
| New Tab search listener ready | 42.2 ms | 26.8 ms | 69.2 ms | 38.3 ms |
| New Tab first contentful paint | 44.0 ms | 44.0 ms | 64.0 ms | 64.0 ms |
| New Tab script, layout and style work | 35.8 ms | 35.8 ms | 52.3 ms | 49.8 ms |

Each version ran 200 times after warmup on Apple M1 using Playwright 1.64.1. The p99 is the 198th sorted observation. A few slow samples can shift it noticeably. Sidebar loads alternated versions, reversing order each pair. The synthetic fixture clears web storage, observes when the sidebar becomes visible in the DOM and checks the row count and update request. The 2,000 activation samples per version exclude later rendering. New Tab also alternated versions in pairs, with fresh contexts and identical data. Earlier separate batches were sensitive to competing work, so the paired measurements are reported here. Listener registration measures when the search form can accept a submission.

### Sensitivity to competing work

Two additional paired runs overlapped other browser tests. Pinned restore p99 fell from 791.1 to 261.4 ms and from 737.4 to 152.4 ms. Ordinary sidebar p99 moved from 167.7 to 151.0 ms and from 204.1 to 208.5 ms. New Tab first paint at p99 moved from 140 to 160 ms and held at 156 ms. The table above uses the run after those tests finished. First paint showed no consistent gain.

## CPU work and memory

In a separate 30-load run per version, Chromium reported the following medians. Work sums script, layout and style recalculation durations before the first activation. Retained heap measures JavaScript after forced garbage collection. Neither measure covers the full browser process, native startup or real websites.

| Sidebar | v1.3.7 work | PR work | v1.3.7 heap | PR heap |
|---|---:|---:|---:|---:|
| 500 ordinary tabs | 31.4 ms | 18.1 ms | 2,214,924 B | 2,049,724 B |
| 500 unassigned pins | 27.7 ms | 17.2 ms | 2,321,124 B | 2,167,380 B |

## Size and scope

- The sidebar requested 533,100 versus 252,778 unique resource bytes. New Tab transferred 273,463 versus 255,245 bytes and built 269 versus 244 elements.
- Extension JS, HTML and CSS went from 26,661 to 25,782 lines and 1,350,439 to 1,337,577 bytes. This includes new modules and shorter CSS formatting. The 60% reduction goal remains unmet. Tests and [design concepts](design/breezer-coast.html) are separate.
- The branch started at e5ca6b78d, which already skipped hidden shortcut hashing when the exclusion list was empty. The comparison includes intervening changes since v1.3.7.

## Reproduce from the repository root

The quick fixtures default to 12 loads and suppress load p99 below 100. Use the following commands for a release comparison.

Use the test dependencies under `tests/ai` and Playwright Chromium. The archive is the source for tag v1.3.7 at a0149c04a1eed988919db3c86d959d12dfe0c6b5.

```sh
release=$(mktemp -d)
git archive v1.3.7 features/ai/extension | tar -x -C "$release"
RUNS=200 node tests/ai/newtab-benchmark.mjs "$release" "$release/features/ai/extension"
RUNS=200 node tests/ai/workspace-benchmark.mjs "$release" 500
RUNS=200 node tests/ai/workspace-benchmark.mjs "$release" 500 pins
RUNS=30 node tests/ai/workspace-benchmark.mjs "$release" 500 normal --profile
RUNS=30 node tests/ai/workspace-benchmark.mjs "$release" 500 pins --profile
```
