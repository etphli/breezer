# Breezer extension performance against [v1.3.7](https://github.com/etphli/breezer/releases/tag/v1.3.7)

![Pin recovery](releases/1.4.0/restore.png)

Restoring 500 pinned tabs without saved assignments took 82.9% less time at the median and 77.8% less at p99. The sidebar now builds one URL index for the window. Ordinary tabs already have assignments and benefit mainly from skipping Settings and Welcome. These measurements cover the extension in headless Chromium. They do not establish an 80% speedup across the browser.

| Chromium fixture | v1.3.7 median | 1.4.0 median | v1.3.7 p99 | 1.4.0 p99 |
|---|---:|---:|---:|---:|
| Sidebar with 500 unassigned pins | 238.8 ms | 40.9 ms | 332.8 ms | 74.0 ms |
| Sidebar with 500 ordinary tabs | 40.4 ms | 38.5 ms | 54.6 ms | 51.0 ms |
| Synchronous activation handlers | 0.6 ms | 0.2 ms | 1.2 ms | 0.5 ms |
| New Tab search listener ready | 37.3 ms | 23.6 ms | 54.5 ms | 31.8 ms |
| New Tab first contentful paint | 40.0 ms | 40.0 ms | 52.0 ms | 56.0 ms |
| New Tab script, layout and style work | 31.0 ms | 31.5 ms | 36.6 ms | 37.0 ms |

![New Tab search readiness](releases/1.4.0/search.png)

New Tab search readiness improved by 42% at p99. Median first paint held at 40 ms, while p99 rose from 52 to 56 ms. Script, layout and style work on New Tab rose slightly at both percentiles.

The optional clock and scenery were off in the default New Tab fixture. The search measurement ends when Breezer registers the submission handler. First paint measures when Chromium shows content, which can occur later.

The timing, memory and transfer figures use candidate [6bcb2ed12](https://github.com/etphli/breezer/commit/6bcb2ed12d85a70af1a30deb15e269c068885ac4), before four unused background styles were removed. Each version ran 200 times after warmup on Apple M1 using Playwright 1.64.1. The p99 is the 198th sorted observation. A few slow samples can shift it noticeably. Sidebar loads alternated versions, reversing order each pair. The synthetic fixture clears web storage, observes when the sidebar becomes visible in the DOM and checks the row count and update request. The 2,000 activation samples per version exclude later rendering. New Tab also alternated versions in pairs, with fresh contexts and identical data. Earlier separate batches were sensitive to competing work, so the paired measurements are reported here.

## CPU work and memory

In a separate 30-load run per version, Chromium reported the following medians. Work sums script, layout and style recalculation durations before the first activation. Retained heap measures JavaScript after forced garbage collection. Neither measure covers the full browser process, native startup or real websites.

| Sidebar | v1.3.7 work | 1.4.0 work | v1.3.7 heap | 1.4.0 heap |
|---|---:|---:|---:|---:|
| 500 ordinary tabs | 31.1 ms | 17.0 ms | 2,152,072 B | 2,053,076 B |
| 500 unassigned pins | 28.0 ms | 16.0 ms | 2,369,224 B | 2,169,856 B |

![Renderer work](releases/1.4.0/work.png)

## Size and scope

- The sidebar requested 533,100 versus 259,633 unique resource bytes. New Tab transferred 273,463 versus 262,005 bytes and built 269 versus 251 elements.
- Extension JS, HTML and CSS went from 26,661 to 25,210 lines (5.5% fewer) and 1,350,439 to 1,281,612 bytes. The six optional WebP landscapes add 1.77 MB separately. This includes new modules and shorter CSS formatting. The 60% reduction goal remains unmet. Tests and [design concepts](design/breezer-coast.html) are separate.
- The branch started at e5ca6b78d, which already skipped hidden shortcut hashing when the exclusion list was empty. The comparison includes intervening changes since v1.3.7.

## Reproduce from the repository root

The quick fixtures default to 12 loads and suppress load p99 below 100. These commands run the full release comparison.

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
