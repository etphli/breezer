# Desktop performance follow-up on 26 December 2026

The revised sidebar does less work when switching and updating visible pins. Across three full Speedometer 3.1 runs, Breezer scored a median 28.0 points, Ardia 38.9 and Microsoft Edge 38.3. Both competitors had lower median times on all 20 workloads.

## Three-browser comparison

The same M1 Mac with 8 GB of memory ran the separately signed Breezer 1.4.1 test copy from `1532c0a41`, Ardia 0.2.53 and Edge 159.0.4402.72. The test copy uses the installed version's Chromium 156 binaries and 13 updated extension resources. All 5,681 resource IDs were checked. None of the copies were installed.

The [original methodology](desktop-performance.md#how-the-desktop-tests-ran) applies with three browsers and three rounds. Each browser ran once in each order position with a fresh disposable home, an untimed setup launch and a timed repeat launch. Every timed launch included a complete ten-iteration Speedometer run. The page sizes were 1,272 × 779 for Breezer, 1,161 × 759 for Ardia and 1,272 × 734 for Edge. Layout and paint can depend on viewport size.

Times are medians in milliseconds. Higher scores are better for Speedometer points. The sample includes three timed starts, 15 tab opens, 15 navigations, up to 30 valid switches and nine visits to each additional local page per browser. The switch test required both visibility transitions, which Ardia did not reliably report. The [raw data](evidence/desktop-three-rounds-20261226.jsonl) includes every run.

| Measure | Breezer | Ardia | Edge |
| --- | ---: | ---: | ---: |
| First window | 463.7 | 379.7 | 434.6 |
| New tab, first paint | 105.4 | 127.1 | 105.8 |
| New tab, load | 57.0 | 77.3 | 72.7 |
| Navigation, first paint | 51.7 | 25.8 | 50.3 |
| Navigation, load | 15.5 | 15.2 | 13.4 |
| Switch to next animation frame | 18.4 | Unavailable | 19.8 |
| Article, first paint | 64.3 | 26.6 | 48.3 |
| Article, load | 24.1 | 16.7 | 13.6 |
| Gallery, first paint | 136.3 | 153.1 | 151.6 |
| Gallery, load | 49.9 | 33.9 | 44.6 |
| Table, first paint | 86.5 | 51.2 | 68.5 |
| Table, load | 27.7 | 25.7 | 17.0 |
| List, first paint | 70.5 | 34.8 | 54.8 |
| List, load | 29.9 | 21.3 | 15.3 |
| Speedometer 3.1, points | 28.0 | 38.9 | 38.3 |
| Speedometer synchronous phase | 568.6 | 427.0 | 427.6 |
| Speedometer asynchronous phase | 280.4 | 187.5 | 195.4 |

Breezer led on new-tab load and gallery paint. It also had the earliest median new-tab paint, but a 0.4 ms difference from Edge is too small to treat as a dependable lead. The first window took 617, 464 and 460 ms in the three Breezer launches. This sample does not establish a startup improvement over the [earlier build](desktop-performance.md).

Speedometer scores were 28.01, 27.95 and 28.18 for Breezer. The test runner collected the phase times after the suite calculated its score. Each phase value sums the mean test durations across the suite, then takes the median across launches. The synchronous phase covers the test actions. The asynchronous phase includes forced layout. The two sums match the total measured workload time for each run. These phases do not isolate the JavaScript engine or identify a single cause.

In an exploratory run, passing Chromium's extension disable switches still left the workspace, background worker and built-in content blocker running. That run cannot measure the effect of removing extensions and is excluded from the comparison.

## Pinned tabs

The second test copy at `1532c0a41` reuses visible pin rows. Previously the sidebar rebuilt the model and reconciled unrelated rows on every pinned title change or activation. It now updates the old and new selections directly. A title change updates its row on the next animation frame. The sidebar still reconciles favorites, closed folder previews, collapsed pins, changes to membership or ordering, and uncertain tab snapshots.

The table compares the [previous test copy](desktop-performance.md) with this revision. Values are milliseconds of script work per event. Each of 100 alternating pairs used 500 tab records and ten events of each kind. The benchmark checks the selected row or displayed title after every event. It counts dispatch, fixture storage and the animation callbacks triggered before the next frame. It excludes waiting for a frame, layout after the callbacks, and display time. The 99th percentiles describe batch averages. See the [component measurements](evidence/sidebar-update-20261226.jsonl).

| Workload | Previous median | Revised median | Previous p99 | Revised p99 |
| --- | ---: | ---: | ---: | ---: |
| Switch pins | 1.90 | 0.67 | 2.08 | 0.77 |
| Change a pin's title | 1.24 | 0.11 | 1.38 | 0.18 |
| Switch ordinary tabs | 0.34 | 0.34 | 0.38 | 0.38 |
| Change an ordinary title | 0.12 | 0.11 | 0.19 | 0.17 |

With 500 pinned rows the sidebar was ready at 38.5 ms versus 39.7 ms previously. With 500 ordinary rows it took 36.5 ms versus 36.2 ms, and p99 rose from 43.6 ms to 46.3 ms. These timings come from the update test without forced garbage collection. They are separate from the earlier profiling run.

### Two live pins

A separate run in each actual Mac app copy pinned two loopback pages through the sidebar menu. The test alternated selection 40 times per launch, then navigated one pinned page and checked that both saved row keys remained in place. It timed the call to activate a Chromium tab through the appearance of its active and accessible selection in the sidebar DOM. This measures selection feedback. It does not time the first painted frame of the page itself.

At a fixed 100 ms interval, 80 switches per copy gave medians of 12.9 ms before and 13.7 ms after. The space controls received 400 attribute mutations before and zero after. See the [fixed-interval observations](evidence/pin-selection-fixed-20261226.jsonl).

With the interval varying from 70 to 130 ms, another 80 switches per copy gave medians of 13.85 ms before and 13.90 ms after. The middle half of observations spanned 12.58–14.50 ms before and 10.13–15.00 ms after. The same 400 unrelated mutations disappeared. The [varied-interval results](evidence/pin-selection-20261226.jsonl) show no clear reduction in elapsed time for two live pins. The larger fixture establishes a reduction in script work.

## Correctness checks

The final run passed 1,666 JavaScript unit tests, 109 browser tests and 10 build configuration tests. Three Windows-only unit tests and one unit test requiring an optional prior report were skipped. Both native container checks passed, including storage isolation after restart. The pinned-tab checks verified that both real tabs remained pinned and retained their saved row keys after navigation. Signature checks passed and the installed application's 379 files and five symbolic links still matched the untouched copy.

## Native build check

The build PC's current target is Breezer 1.4.2 on Chromium 156.0.8078.47. Its generated Blink and V8 commands use profile-guided optimization (PGO). They omit ThinLTO, an optimization that lets LLVM work across source files at link time. The [new build profile](building-breezer.md#thinlto-experiment) keeps PGO and enables ThinLTO in a separate output. A temporary GN run verified the compiler and linker commands. The resulting browser still requires compilation, signing and matched runtime tests. None of the measurements here include that change.

## Reproduction

Use the [desktop test setup](desktop-performance.md#reproduce-the-measurements). Point `FIRST` to the prior test copy and `REVISED` to the revised test copy. Run the pinned comparison separately from the Speedometer comparison. The Speedometer server must be running on loopback for all three rounds.

```sh
mkdir -p build/pin-check/previous
git archive 9362248f2 features/ai/extension | tar -x -C build/pin-check/previous
RUNS=100 node tests/ai/workspace-benchmark.mjs build/pin-check/previous 500 pins --updates
RUNS=100 node tests/ai/workspace-benchmark.mjs build/pin-check/previous 500 normal --updates
ROUNDS=2 node script/benchmark_desktop.mjs --pinned-tabs "first=$FIRST" "revised=$REVISED" > build/pin-check/pins.jsonl
ROUNDS=3 SPEEDOMETER_PORT=38741 node script/benchmark_desktop.mjs "revised=$REVISED" "ardia=$ARDIA" "edge=$EDGE" > build/pin-check/desktop.jsonl
node script/summarize_desktop.mjs build/pin-check/pins.jsonl
node script/summarize_desktop.mjs build/pin-check/desktop.jsonl
```
