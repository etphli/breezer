# Breezer desktop performance on 26 December 2026

The candidate reduces work in command search, tab movement and the sidebar. It still trails Ardia and Edge on Speedometer 3.1. The test copy scored 28.9 and the baseline scored 28.7, a difference too small to establish a speedup. Both Ardia and Edge finished all 20 individual workloads faster than the candidate.

## Desktop comparison

The same 8 GB Apple M1 Mac ran all four applications on macOS 26.7.3. The baseline was a copy of Breezer 1.4.1. Its packaged resources matched 191 extension source files at [395e31acc](https://github.com/etphli/breezer/tree/395e31acc8e45909af8709adffe977889cb5422c). The remaining file contains generated assistant build metadata. A separately signed test copy of `339d97f11` used the same native binaries and 13 changed extension resources. A byte comparison of the 5,681 resource IDs confirmed those 13 replacements and no other resource changes. No installation or release was made.

Both copies reported Chromium 156.0.8078.47. [Ardia 0.2.53](https://github.com/ardia-browser/ardia/releases/tag/v0.2.53) reported Chromium 159.0.8154.112. Microsoft Edge reported 159.0.4402.72. Each kept its normal browser features and interface. Viewport sizes were 1,161 × 759 for Ardia, 1,272 × 734 for Edge and 1,272 × 810 for the candidate. The baseline used 1,272 × 779 for three launches and 1,272 × 810 for one. That difference can affect page timings.

Times below are medians in milliseconds. Lower is better except for Speedometer, where higher scores are better. See the [individual observations](evidence/desktop-performance-20261226.jsonl).

| Measure | Breezer 1.4.1 | Candidate | Ardia | Edge |
| --- | ---: | ---: | ---: | ---: |
| First window | 490.6 | 509.5 | 374.2 | 434.5 |
| New tab, first paint | 102.9 | 102.3 | 128.1 | 95.8 |
| New tab, load | 54.4 | 53.7 | 79.8 | 64.8 |
| Navigation, first paint | 47.6 | 47.4 | 20.4 | 49.7 |
| Navigation, load | 11.9 | 11.5 | 11.2 | 11.4 |
| Switch to next animation frame | 19.5 | 19.1 | Unavailable | 20.6 |
| Article, first paint | 58.3 | 62.7 | 25.8 | 60.4 |
| Article, load | 23.7 | 23.6 | 16.9 | 18.1 |
| Gallery, first paint | 143.8 | 134.0 | 153.7 | 145.0 |
| Gallery, load | 48.3 | 48.8 | 37.8 | 36.0 |
| Table, first paint | 83.1 | 81.5 | 49.5 | 77.8 |
| Table, load | 29.6 | 28.1 | 26.9 | 21.8 |
| List, first paint | 72.2 | 70.0 | 32.7 | 61.0 |
| List, load | 27.9 | 27.1 | 20.0 | 16.7 |
| Speedometer 3.1, points | 28.7 | 28.9 | 39.6 | 39.3 |

The candidate had the fastest median gallery paint and the earliest load event in a new tab. Edge painted that new tab first. The candidate reached the first window 18.9 ms later than the baseline, 75.1 ms later than Edge and 135.3 ms later than Ardia. The sample includes only four windows per app.

After navigating in a newly opened tab, the candidate painted 0.2 ms sooner than the baseline at the pooled median. The middle half of samples spanned 44.7–49.5 ms for the candidate and 45.3–55.6 ms for the baseline. These ranges overlap. The candidate was ahead of Edge on this measure but still took over twice as long as Ardia.

An independent baseline startup trace placed the end of Chromium's window display interval at 908 ms and the first deferred native sidebar task at 1,098 ms relative to the first browser main-thread trace event. Work on sidebar rendering starts too late to address that earlier interval. Trace instrumentation changes absolute timings, so the table uses separate untraced launches.

Before the final CSS adjustment for space switching, a [separate test with 100 repeated navigations per build](evidence/desktop-navigation-20261226.jsonl) measured the same page in a single continuing tab. The pooled medians were 71.9 ms for the baseline and 67.6 ms for the candidate. The two baseline launches differed sharply at 68.7 and 119.6 ms, while the candidate launches measured 68.3 and 67.1 ms. The first navigations in freshly opened tabs in that test favored the baseline, 55.1 versus 56.3 ms. The mixed results leave the effect on general navigation unresolved.

## How the desktop tests ran

Each browser ran once in each order position. A fresh disposable home and profile received an untimed setup launch before each measured launch. The test kept extensions enabled. A native probe timed process launch to the first on-screen, normal-layer window at least 320 by 200 pixels. That window can appear before the controls are ready. These are repeat launches with warm system caches.

The runner sent browser commands over the Chrome DevTools Protocol. It requested a new tab with a local page of 128 cards, then navigated in that tab. The exact behavior of a new DevTools target can differ across browsers. Each of four launches included five opens and five navigations. Paint measures the interval from the command to first contentful paint. Load measures the interval to the end of the load event, which can precede a paint. Switch times include protocol delivery and end at the next animation frame. A switch requires the destination to go from hidden to visible and the old page to become hidden. Ardia did not consistently expose both transitions, so its switch time is unavailable.

The runner also navigated an existing tab to four [local pages](../script/site_paint_fixtures.mjs), three times per launch. These contain 100 paragraphs, 12 WebP images, a 1,000-row table and a JavaScript-sorted list of 500 items. The driver checked the content of each page and the decoded dimensions of the gallery images. These timings cover loopback traffic and exclude public internet latency.

Each app ran [Speedometer 3.1](https://github.com/WebKit/Speedometer/tree/1386415be8fef2f6b6bbdbe1828872471c5d802a) once in the first round, with its standard ten iterations. The runner collected the suite score directly. The other three rounds repeated the launch, navigation and switching tests. Small differences in this sample do not establish a reliable advantage.

## Breezer component measurements

The [component results](evidence/desktop-components-20261226.json) include all command batches, sidebar measurements and New Tab summaries. The command test populated an enabled command bar with 1,000 synthetic tabs and 250 saved entries. It verified identical visible results, warmed both indexes, then alternated execution order for 20 batches. Each batch repeated each input five times. Values below are median milliseconds per query. They exclude typing, network requests, native suggestions and paint.

| Search operation | Baseline | Candidate |
| --- | ---: | ---: |
| Empty input | 0.404 | 0.004 |
| Typing | 0.867 | 0.150 |
| Tab search | 0.501 | 0.082 |
| Commands | 0.533 | 0.142 |

The sidebar and New Tab tests load the shipped HTML and modules in Playwright Chromium with synthetic browser APIs. The 500 rows represent tab records. They do not require 500 live renderer processes.

For each workload we alternated baseline and candidate for 100 pairs. The 99th percentile (p99) uses the second-slowest sample out of 100. Each cell is in milliseconds.

| Workload | Baseline median | Candidate median | Baseline p99 | Candidate p99 |
| --- | ---: | ---: | ---: | ---: |
| Sidebar ready, 500 ordinary tab rows | 53.2 | 41.7 | 70.0 | 56.8 |
| Sidebar ready, 500 pinned tab rows | 56.0 | 55.6 | 67.4 | 67.7 |
| Sidebar script, style and layout, ordinary rows | 23.1 | 16.7 | 33.0 | 18.9 |
| Sidebar script, style and layout, pinned rows | 21.4 | 15.9 | 30.3 | 17.3 |
| Synchronous activation handler, 1,000 samples | 0.3 | 0.3 | 0.6 | 0.5 |
| New Tab search listener ready | 26.6 | 25.4 | 28.6 | 29.8 |
| New Tab first contentful paint | 36.0 | 36.0 | 40.0 | 44.0 |
| New Tab script, style and layout | 29.2 | 29.3 | 30.6 | 31.3 |

The first 40 rows render immediately after switching spaces. Deferring all rows initially left visible titles empty until a later frame. A browser regression test now reads the titles at the first DOM update. In a separate fixture with 500 favicons, 40 loaded before scrolling and the last icon loaded when brought into view.

Median New Tab storage reads fell from seven to five and the document contained 22 fewer elements. The light and dark screenshot pairs matched byte for byte. The fixture transferred 4,453 more bytes. Six baseline opens took longer than 36 ms to paint, compared with eleven candidate opens. The improvement in listener readiness did not carry through to paint or the slowest opens.

A separate 150-pair comparison changed only the two New Tab module preloads. With preloads, median search readiness was 25.6 ms instead of 26.9 ms. Median paint was 36 ms and p95 was 40 ms either way. Paint p99 was 48 ms with preloads and 44 ms without. The candidate keeps the preloads for earlier interaction. The slowest paints remain a trade-off.

## Engine and build checks

The diagnostic runs below used the candidate before the final CSS adjustment for the first 40 rows. They are separate from the desktop comparison.

A [separate diagnostic run](evidence/desktop-engine-20261226.jsonl) recorded the JavaScript engine, graphics status and mean time of each Speedometer workload. The candidate scored 27.2, Chrome for Testing 156.0.8078.4 scored 37.0, Ardia scored 39.8 and Edge scored 39.1. Breezer took longer on each of the 20 workloads than all three other apps in that run. Hardware compositing and rasterization were active in all four.

Chrome for Testing reported two compositor features enabled that were off in Breezer, Ardia and Edge. In a disposable candidate launch we enabled both with `--enable-features=TreesInViz,EnableDrDc` and confirmed both changes through the browser's graphics status. Speedometer measured 28.15 with defaults and 27.92 with the override. Median paint over 50 repeated navigations was 68.3 ms and 68.6 ms respectively. This single [graphics experiment](evidence/desktop-graphics-20261226.jsonl) did not justify changing product defaults.

The same-major-version comparison weakens the case that the version gap alone explains the difference. It does not isolate a cause. The binaries, browser features, viewport sizes and build options differ. The next experiment needs matching native builds from the same sources, varying compiler and linker settings one at a time. The configured PC's build plan targets a separate 1.4.2 release candidate. This run preserved its source, build graph and caches. The Mac build and installation remain on hold. All 379 files and five symbolic links in the installed app matched the untouched copy after testing.

## Checks against stale results

- Comparing output against the original membership writer produced identical stored values and write sequences over 120 sequential and 96 overlapping operations.
- A burst of 300 moves while the first query was outstanding issued two full-window tab queries, down from 300. The second query supplied the final order.
- A held picture-in-picture menu update, 100 switches and a stale click issued two active-tab queries, down from 102. The stale click could not request access.
- The initial container lookup and 100 completed navigations read saved labels once, down from 101 reads. All 101 native identity checks still ran. Opening the picker rereads the saved labels.
- A hidden New Tab handled two chat updates without scanning windows. It scanned once on return and displayed the latest conversation.

The final checks passed 1,661 JavaScript unit tests and 116 browser tests. Three Windows checks and one check requiring a prior report were skipped. A separate native container test initially rejected a regular-tab action. The baseline passed on retry and the candidate passed twice, including storage isolation after restart. The cause of the initial rejection remains unconfirmed.

## Reproduce the measurements

Use Node 22.22, the test dependencies from `tests/ai` and the matching Playwright Chromium. Run benchmarks individually while builds and tests are idle. For the native comparison, supply the four app paths as environment variables. Use a separately packaged candidate and a baseline of the same Breezer version. The runner creates temporary homes under `build` and writes JSON lines to standard output.

```sh
mkdir -p build/speed-check/base
git archive 395e31acc features/ai/extension | tar -x -C build/speed-check/base
node tests/ai/command-bar-benchmark.mjs build/speed-check/base
RUNS=100 node tests/ai/workspace-benchmark.mjs build/speed-check/base 500 normal --profile
RUNS=100 node tests/ai/workspace-benchmark.mjs build/speed-check/base 500 pins --profile
RUNS=100 node tests/ai/newtab-benchmark.mjs build/speed-check/tabs build/speed-check/base/features/ai/extension
```

In a separate terminal, serve the pinned Speedometer checkout with `python3 -m http.server 38741 --bind 127.0.0.1 --directory /path/to/Speedometer` for the first timed round. Omitting `SPEEDOMETER_PORT` skips the suite. The runner requires macOS with Swift available through Xcode. Ardia uses its own [data directory and debugging port settings](https://github.com/ardia-browser/ardia/blob/v0.2.53/scripts/benchmarks/desktop/speedometer.mjs).

```sh
set -- "ardia=$ARDIA" "base=$BASELINE" "edge=$EDGE" "candidate=$CANDIDATE"
ROUNDS=1 SPEEDOMETER_PORT=38741 node script/benchmark_desktop.mjs "$@" > build/speed-check/first.jsonl
START_ROUND=1 ROUNDS=3 node script/benchmark_desktop.mjs "$@" > build/speed-check/next.jsonl
node script/summarize_desktop.mjs build/speed-check/first.jsonl build/speed-check/next.jsonl
```

For the same-tab follow-up, run the additional navigation workload in both orders. The summary keeps those measurements separate from the initial five navigations in newly created targets.

```sh
NAVIGATION_REPEATS=50 ROUNDS=2 node script/benchmark_desktop.mjs "base=$BASELINE" "candidate=$CANDIDATE" > build/speed-check/repeats.jsonl
node script/summarize_desktop.mjs build/speed-check/repeats.jsonl
```

The summary reports counts, quartiles, medians, extremes and missing observations. It leaves the leader empty for incomplete or tied comparisons. To review the recorded run without launching a browser, use `node script/summarize_desktop.mjs docs/evidence/desktop-performance-20261226.jsonl`.
