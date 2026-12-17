# Installed browser benchmark

## Run on GitHub Actions

From a pushed branch, run one command and keep working. The command returns the run URL. It starts no local browser, build or installation.

```sh
gh workflow run checks.yml --ref "$(git branch --show-current)" -f suite=benchmark-source
```

Choose the scope with `-f suite=…` in the command above. Each mode includes the source benchmarks.

| Suite | What it measures |
| --- | --- |
| `benchmark-source` | Two Linux jobs compare the branch with the baseline tag for New Tab, regular and pinned 500-tab sidebars and the native messaging protocol. They also measure the branch’s workspace model, sidebar events and settings. |
| `benchmark-quick` | Also runs one initialized and one reused launch per app on separate hosted Macs, with three full-load tab opens per app, two repetitions, two seconds to settle and three memory samples. Use it to catch breakage. Machine differences and low sample counts rule out browser rankings or tail claims. |
| `benchmark-full` | Also runs all six browser orders across three Macs. Each Mac runs one order and its reverse serially. Each app gets six pairs of launches, 240 full-load tab opens, three repetitions, five-second settling and five memory samples. |
| `benchmark-repeat` | Reruns the complete source workload and revalidates a previous full run’s native observations. The summary links the original run. It does not relaunch the native browsers. |

For example, to compare two published Apple Silicon builds with the runner’s Chrome, run the following command.

```sh
gh workflow run checks.yml --ref "$(git branch --show-current)" \
  -f suite=benchmark-full -f candidate=v1.4.0 -f baseline=v1.3.7
```

The tags above are the defaults. The native jobs verify the DMG checksum, signature, bundle identity and version before running disposable copies. Only the Linux jobs exercise branch source. A native change needs a built app. Use the local instructions below for an unpublished candidate or a physical-footprint run.

For later source changes, pass the numeric run ID from a successful `benchmark-full` URL on the same branch. Use it while the original artifacts are available. Replace `RUN_ID` with that number.

```sh
gh workflow run checks.yml --ref "$(git branch --show-current)" \
  -f suite=benchmark-repeat -f native_run=RUN_ID
```

Use the same candidate and baseline tags. The workflow checks the original run, native harness code, release DMG hashes, browser versions, launch order and coverage. A mismatch or missing artifact fails the repeat. Run `benchmark-full` for new native observations, including a newer runner Chrome, or after changing the native harness.

Open the run summary for native results and download the artifacts within seven days. The two `source-*` artifacts contain JSON measurements and screenshots. The `mac-1`, `mac-2` and `mac-3` artifacts retain raw observations and logs, including partial results on failure. A complete run produces `browser-summary/summary.json`. It includes each host’s measurements so you can inspect variation. Compare within a hosted run and keep local results separate. Hosted full runs marked `hosted-v2` and smoke runs start the next sample after teardown without extra pauses between launches or tab opens. Both preserve foreground checks and the 500 ms network quiet window. Keep older paced observations separate.

To validate the reports again, download into a new directory and select the same mode (`quick` or `full`).

```sh
gh run download "$RUN_ID" --pattern 'mac-*' --dir "build/run-$RUN_ID"
node script/summarize_browser_shards.mjs "build/run-$RUN_ID" full
```

## Run locally

`script/benchmark_browsers.mjs` compares installed native macOS app bundles. It launches each executable directly with a temporary profile, connects through the Chrome DevTools Protocol, and preserves existing user browser processes and profiles. It needs Node 22 or later and Xcode command line tools. It has no npm dependencies.

The default local check runs two rounds in opposite orders, with two repetitions, two seconds to settle and three memory samples. Three-way comparisons still use six rounds to balance launch order. For release comparisons pass `--full` or the explicit counts below. Keep sample counts and settling times identical across compared reports. Short runs are for smoke testing and cannot establish tail latency.

Preparation leaves both browsers closed if they were closed before the command.

```sh
node script/benchmark_browsers.mjs --prepare \
  --breezer "$HOME/Applications/Breezer.app" \
  --chrome '/Applications/Google Chrome.app' \
  --output build/benchmark-20261027-prepared
```

After the candidate bundle is verified and builds and competing tests have stopped, run:

```sh
node script/benchmark_browsers.mjs --run \
  --breezer /path/to/candidate/Breezer.app \
  --chrome '/Applications/Google Chrome.app' \
  --output build/benchmark-20261027-run \
  --trials 6 --repetitions 3 --tabs 10 --settle-seconds 5 --memory-samples 5
```

The output directory must be new and its parent must exist. Store temporary evidence under the ignored `build/` directory. Keep the machine plugged in, with stable power and display settings, and avoid other active work during the run. Existing open browser sessions contribute system load, but their memory is excluded from each measured process tree.

## Initialized-profile comparison

The current protocol is v9. Every app receives `--use-mock-keychain` with its
temporary profile. An initial 1.2.1 attempt stopped before scoring when a macOS
credential prompt blocked navigation. A diagnostic reproduced the failure and
confirmed that the test keychain permits ordinary setup and foreground readiness.
The failed attempt remains separate. This mode does not measure real Keychain
access, credential-store behavior or authenticated profiles. It changes no
installed app, stored password or browser feature setting.

All participants must be rerun with the same v9 flags. Historical v8 measurements
cannot be pooled with them. Fresh-profile runs also carry a v9 label.

V9 retains the v6 foreground endpoints,
v7 footprint accounting, workload, flags and balanced orders described below.
During untimed setup it also handles the new Breezer setup guide: it invokes the
shipped **Skip setup** button, waits for the guide's own completed state, and
closes only that exact guide tab after it becomes the known product new tab.
It never writes fabricated setup/seen values or closes unexpected pages. Older
bundles still use their actual first-run notes. Setup actions are recorded in
each setup observation; extension inspection sessions are detached afterward.

The full labels are `installed-browser-v9-initialized-foreground`,
`installed-browser-v9-initialized-three-way`, and their `-footprint` variants.
All comparison participants must be rerun under v9. Earlier v6/v7/v8 reports remain
labelled history. The first v7 attempt against the new guide failed before any
scored launches and is preserved separately from the v8 run.

For current Breezer editions that open a one-time update page, add
`--initialized-profiles` to the run command. This selects protocol
`installed-browser-v6-initialized-foreground`. It leaves onboarding enabled and
performs an untimed setup launch for **both** products with the same fixture and
flags. For Breezer it waits for the bundled extension to record its seen edition,
closes only the exact bundled `whats-new.html` page, and waits until the fixture
is the sole content tab. It neither suppresses nor changes the shipped release
page behavior. Unknown tabs cause setup to wait or fail rather than being closed.
The setup observations are retained in `setups`, outside the timing summaries.

Each setup and measured launch asks AppKit to activate only the launched PID and
its windows. The native probe retries until the activation request is accepted,
then waits for that PID to be active and frontmost with a sufficiently large
on-screen window. It advances the main run loop so AppKit's time-varying state
can refresh. After the document and native-window gates pass, a second native
snapshot must confirm the same conditions. That proof is retained as
`startupNativeForeground`; the startup interval ends after this check.

Activation and verification are inside the startup interval and apply equally to
every app. This is protocol v6: v4/v5 requested activation but did not verify
foreground state at the endpoint. Retain their old results as labelled history;
rerun every comparison participant under v6. Double animation frames, flags,
fixture, memory sampling, alternating order and failure retention are unchanged.

The first measured launch is `profileState: initialized`; its summary is
`startupInitializedProfileMs`. It follows setup and is **not** fresh-profile
startup. The second measured launch is `reused`. Do not compare initialized
startup directly with older fresh-profile results as an optimization claim.
Rerun the baseline and candidate with this same protocol and options. Setup
failures remain failures and their partial observations are not pooled into a
completed run.

## Candidate, baseline and Chrome in one run

Add `--baseline-breezer` to compare the candidate, a previous Breezer bundle and
Chrome in the same session. This selects
`installed-browser-v6-initialized-three-way`, requires `--initialized-profiles`
and a multiple of six rounds. In each six-round block, all six app orders occur
once. Every app occupies each position twice, and each pair appears in either
order three times. The exact schedule is recorded in `roundOrders`.

```sh
node script/benchmark_browsers.mjs --run --initialized-profiles \
  --breezer /path/to/candidate/Breezer.app \
  --baseline-breezer "$HOME/Applications/Breezer.app" \
  --chrome '/Applications/Google Chrome.app' \
  --output build/benchmark-three-way-run \
  --trials 6 --repetitions 3 --tabs 10 --settle-seconds 5 --memory-samples 5
```

Use `--prepare` with the same arguments and a different new output directory to
verify all three bundles and compile the window probe without launching them.
The two Breezer inputs must have Breezer's bundle identity; Chrome must have
Chrome's identity. Duplicate executable hashes are rejected. The installed
baseline is only read and launched with a disposable profile; no app installation
or replacement is required.

Every app receives the same untimed setup, initialized/reused launches, fixture,
flags, verified foreground readiness, memory sampling and failure handling.
Six rounds produce 36 scored launches plus 18 untimed setup launches. The
previous Breezer's summary is `baselineBreezer`; candidate and Chrome retain
`breezer` and `chrome`. Failed setup or measurements leave the run failed. The
ordinary two-app command retains its alternating order. Its initialized mode now
uses v6 foreground verification; fresh-profile v3 endpoints remain unchanged.

## macOS footprint comparison

Add `--physical-footprint` to an initialized-profile command to collect macOS
footprint alongside RSS. This selects `installed-browser-v7-initialized-foreground-footprint`
or `installed-browser-v7-initialized-three-way-footprint`. Preparation compiles
the read-only `script/macos_process_usage.c` probe and records its source and
executable hashes. Run every participant with the same mode and options.

```sh
node script/benchmark_browsers.mjs --run --initialized-profiles --physical-footprint \
  --breezer /path/to/candidate/Breezer.app \
  --baseline-breezer "$HOME/Applications/Breezer.app" \
  --chrome '/Applications/Google Chrome.app' \
  --output build/benchmark-three-way-footprint-run \
  --trials 6 --repetitions 3 --tabs 10 --settle-seconds 5 --memory-samples 5
```

The probe reads `ri_phys_footprint` through `proc_pid_rusage`, using the fixed
`RUSAGE_INFO_V4` layout. Footprint accounts for dirty memory and charges compressed
or swapped pages; it is not a count of currently resident or uniquely owned RAM.
See [Apple's memory accounting explanation](https://developer.apple.com/videos/play/wwdc2022/10106/).

For each RSS sample, the tool retains that process listing, reads native usage,
lists the owned tree again, then reads native usage again. It requires the same
complete PID set, parent, command, role and process start time in both listings.
Processes must predate capture by more than one second because `ps lstart` has
one-second resolution. Both native reads must also agree on kernel start identity
and executable UUID. Missing processes/counters, exits, identity changes and
invalid capture bounds make the footprint sample unavailable, without a number.
Partial captures never become smaller memory scores.

The sample sums the first native read's footprint values. Both raw native reads
and process listings remain in the report. These are sequential observations;
short-lived children between listings and simultaneous memory peaks are not
covered. Per-process lifetime maxima are retained as diagnostic data and are not
summed. Every sample must be observed for the trial's footprint median, and every
trial median must be observed for an app's summary. Unavailable data remains
unavailable rather than being dropped or replaced with zero. The summary fields
are `oneTabPhysicalFootprintMiB` and `multiTabPhysicalFootprintMiB`.

V7 keeps v6 startup, foreground, tab/navigation endpoints, flags and balanced
order. Its additional native reads and process listing run after each RSS/CPU
listing's capture timestamp. They add time between samples, so CPU uses the
actual recorded elapsed interval. The extra instrumentation is why v7 has a
separate protocol label. Existing v3/v6 commands retain their sampling path.
Historical RSS cannot be converted into footprint. Rerun the candidate, baseline
and Chrome together for new comparisons.

## What it measures

Each of six rounds alternates which browser goes first. For each browser, the tool creates a new temporary profile, measures its first launch, exercises tabs and navigation, measures memory, quits that browser instance, and measures a relaunch of the same profile. After the memory check it closes only the extra fixture tabs it created, explicitly activates the retained tab, and returns that tab to the common fixture URL before quitting. Explicit activation requests the retained foreground tab before the post-measurement animation-frame readiness check. It does not establish the cause of an animation-frame timeout; a timed-out run remains failed. It records content-tab inventories at startup, at ten tabs, and before quitting, and requires a single content tab on both launches. An unexpected restored session fails the run. It removes the temporary profile after the pair. These are **fresh-profile** and **reused-profile** launches. Neither is an OS-cold launch: the tool does not reboot, flush file caches, or claim to control the OS page cache. Six rounds give each browser three first positions. Use an even number of rounds to keep positions balanced.

All timing values use the same host monotonic clock. Startup begins immediately before spawning the executable. For fresh-profile v3, it ends at the later of a visible native window and a loaded fixture document after two animation frames. The native probe checks CoreGraphics for an on-screen, layer-zero window owned by the launched PID, at least 320 by 200 pixels. The page check requires a complete document, the expected URL, a body with positive width, and two animation frames. Initialized v6 also requires the final foreground snapshot described above and ends after that verification. This estimates a visible usable page. It does not prove that every native toolbar control has finished drawing, or measure keyboard input response. Polling, CDP connection and native verification overhead are included and apply equally to every app.

New-tab timing starts before `Target.createTarget` and ends after the new foreground document is ready and two animation frames have passed. It separately measures `about:blank` and each browser's `chrome://newtab/` document. It waits for the product new tab to leave `about:blank`, and records the actual resolved URL. This measures programmatic tab creation and document readiness. It excludes a user's click or shortcut and does not establish that every asynchronous native new-tab control is ready.

### New tab fully loaded (p50/p95/p99/max)

Add `--new-tab-samples N` to an initialized-profile run to open each browser's `chrome://newtab/` N times per initialized launch and record when **everything on it has loaded**. The protocol label gains `-newtab-full-load`. These opens run before the other checks, so sample 0 is the launch's first new tab; the ordinary new-tab samples then run on a warmer browser than in runs without this option, so do not pool them with older runs.

```sh
node script/benchmark_browsers.mjs --run --initialized-profiles \
  --breezer /path/to/Breezer.app --chrome '/Applications/Google Chrome.app' \
  --output build/newtab-full-load-run --trials 6 --new-tab-samples 60
```

Timing starts before `Target.createTarget`. The same rules apply to every browser. In the page and in each embedded frame (including frames in other processes):

- the document is `complete`, and fonts have loaded;
- every image a visitor could see has loaded or failed (lazy images off screen are ignored);
- nothing visible is marked `aria-busy="true"`. Breezer's shortcuts and Organato panel use this while they wait.

Open shadow roots are searched, because Chrome's new tab is built from web components. No network request may be in flight in the tab, its frames or its workers. The tab and its frames are attached paused, so their first request is seen. A frame's document request starts in its parent and finishes in the frame itself, so requests are matched by request id.

The page *settles* at the later of the poll that first saw every check pass (timed when the checks return) and the last network event (`settledMs`). Settling is accepted only after nothing changes for 500 ms. `fullyLoadedMs` is the first animation frame in the page at or after settling, so the finished page has been rendered, not only built. The tool records every frame's wall-clock start during the open; host and page share the system clock. `painted: false` (counted as `unpainted`) means no later frame was seen and the settle time was used. Resolution is the polling interval plus one CDP round trip, about 10–20 ms.

Each sample also keeps a `timeline` of what was still pending whenever that changed, and `pageTiming`, the page's own navigation, paint and resource timings. Use them to see what a slow open waited on. The same open also records `usableMs`, the first poll that saw the page document ready. Breezer paints the last Organato panel the helper confirmed in this browser session (at most an hour old for an account) without `aria-busy`, so it counts as loaded. The helper's answer then redraws the panel's rows (with the same content when nothing changed) and shows the Refresh button, which stays hidden until then. A tab that never settles within 20 s is recorded as `timedOut` with what it was still waiting for. It counts at 20 s in the summary, so the tail never looks better than it is. Requests the browser makes outside the tab (Chrome's own services, extension service workers) are not seen. Visible results they produce are covered by the image, frame and `aria-busy` checks. The summary is `productNewTabFullLoad`, with p50, p95, p99 and max for `fullyLoadedMs`, `usableMs` and the first open of each launch. It uses linear interpolation between closest ranks. With fewer than about 100 samples per browser, p99 is effectively the maximum.

Local navigation timing starts before `Page.navigate` and uses the same document readiness endpoint. It also records the full `PerformanceNavigationTiming` entry, including `domContentLoadedEventEnd`, `loadEventEnd`, and response timings. These page clock values are separate from host elapsed time. Both browsers receive exactly the same deterministic HTML, CSS, inline SVG, and script from one localhost server. Responses use `Cache-Control: no-store`; there are no external page resources. The HTML SHA-256 appears in the result.

Memory is the sum of resident set sizes reported by macOS `ps` for the launched browser and every descendant. It is sampled five times, one second apart, after five seconds settling with one fixture tab and again with ten fixture tabs. Component extensions and native browser features remain enabled. Breezer's native workspace sidebar appears as a CDP `page` target, but it is excluded from content-tab counts only when the exact component URL is also verified by `chrome.runtime.getContexts` as `SIDE_PANEL` with `tabId: -1` and is absent from `chrome.tabs.query`. Its renderer and all other component memory remain included in RSS. Unverified or actual extension tabs still count. RSS can count shared pages more than once across processes, so this is **process-tree RSS**, not unique physical footprint or Activity Monitor's Memory value. Each sample includes the exact owned PIDs, sizes, and executable names. Per-trial medians feed the overall memory summary.

Each process sample also records its Chromium `--type` role, `ps` CPU percentage, cumulative CPU time, and process start time. CPU percentage is the operating system's estimate over a varying prior interval, not utilization over the one-second sampling interval. It is retained as diagnostic evidence and never enters the window CPU calculation. Renderer PIDs remain separate in the evidence. A renderer PID is not assumed to identify a particular tab or extension, and renderer RSS can include shared pages.

### Observed CPU during settled memory sampling

`memoryOneTab.cpu` and `memoryMultiTab.cpu` analyse the same five RSS samples after the same five-second settle. The CPU calculation adds no browser requests, process listings, or sample delays. CPU observation starts with the first listing and ends with the fifth, covering roughly four seconds plus listing overhead in v3/v6. V7 also includes the intervening footprint-probe time, as described above. It excludes the settle, startup, tab creation, navigation and readiness periods.

macOS `ps time` supplies cumulative user + system CPU time without adding exited children's CPU time. The parser accepts the locally observed `minutes:seconds.hundredths` format, including minute counts above 59. For each process present in every sample, the calculation subtracts its first counter from its last and checks all intermediate counters for decreases. It sums those deltas as `observedCpuSeconds` only when the result exceeds aggregate counter uncertainty. `counterResolutionSeconds` is 0.01. `counterUncertaintyCpuSeconds` allows 0.02 seconds per process for the two displayed endpoints. `counterUncertaintyCpuSecondsPerElapsedSecond` divides that allowance by the observation duration. These fields describe counter precision only; missing process work has no bounded uncertainty.

For a conservative lower bound, the calculation subtracts up to 0.02 seconds from each process delta, allowing one displayed centisecond of error at each endpoint, and floors each result at zero. Their sum is `cpuSecondsLowerBound`. `elapsedSeconds` runs from the host monotonic timestamp before the first `ps` call to the timestamp after the last call. These outer bounds include listing overhead and avoid assuming simultaneous process snapshots. `cpuSecondsPerElapsedSecondLowerBound` divides the lower-bound CPU seconds by this elapsed time. A value of 1 means at least one aggregate CPU second per elapsed second, equivalent to 100% of one core. It is not normalized by the machine's core count, and it can exceed 1.

The result has status `observed-lower-bound`, plus sample and process counts and an explicit coverage limitation. It covers only the process tree visible in the sampled listings. A child that starts and exits between listings contributes nothing, even when every observed PID stays stable. Processes that leave the owned tree can also escape observation. There is no complete process-lifecycle accounting. The metric does not measure energy or battery life and does not support a full-browser CPU claim, a ratio of browser efficiencies, or a 10x improvement claim. Per-window values remain in the raw trials; the summary does not pool them or silently discard unavailable windows.

CPU is `unavailable`, with a reason and no CPU seconds or rate result, if the total observed delta is at or below aggregate counter uncertainty, the sampled tree changes, a PID's start time, parent, executable or role changes, a counter is missing, unsupported or decreases, or capture timestamps are missing, overlap or fail to increase. Near-zero windows retain their resolution, uncertainty, duration and counts, and raw counters remain in the samples. For example, 50 PIDs give a one-second aggregate counter allowance, which can overwhelm idle CPU work in a roughly four-second window. No ratio is computed, even for observations above that allowance. The browser root must appear in every listing. `lstart` is captured in the C locale and normalized to an ISO timestamp. Because it has only one-second resolution, a process must have started more than one second before the first capture wall time; otherwise its identity is rejected. Wall time is used only for this identity guard and assumes the system clock is correct; elapsed CPU rates use the monotonic clock. Legacy reports without these timestamps and identities cannot yield this metric. There is no retry, replacement sample or change to the RSS result when CPU accounting is unavailable.

## Diagnosing failed or slow observations

Results using this instrumentation carry protocol label `installed-browser-v3-observed-cpu`. Relative to `installed-browser-v2-diagnostics`, memory samples add monotonic capture bounds, capture wall time and the `lstart` column to the same `ps` listing, then derive the limited CPU observation above. The fixture, common flags, launch order, startup, new-tab and navigation endpoints, document checks, two-animation-frame endpoint, five-second settle, five RSS samples and 30-second CDP request timeout are unchanged. Both browsers use identical accounting. The earlier diagnostics revision added document and animation-frame timestamps, navigation acknowledgements, CPU columns and failure snapshots. Disclose instrumentation differences when comparing with older reports. Run both products with the same harness revision and options; keep the original reports.

Every caught launch or exercise failure writes `<launch-label>.failure.json` before closing the isolated browser. It includes the failed operation and readiness stage, expected URL, actual URL, document visibility and focus, document readiness, viewport, navigation timing, CDP target inventory, target window bounds/state, native owned-window bounds and on-screen flags, application active/hidden state, and owned process RSS/CPU. The native snapshot omits window titles. Individual unavailable probes record their errors instead of suppressing the original failure. Diagnostic CDP requests have a separate 1.5-second limit; native and process commands have two-second limits. These probes run only after failure and do not activate the app, change tabs, navigate, retry a sample, or turn a timeout into success. A launch that fails before returning an instance is retained in `results.json` as `failedLaunch`.

The public `captureFailureState(instance, error)` helper supports disposable-profile diagnostics. It expects a CDP connection, an `operation` with target/session identifiers, and `nativeWindowSnapshot` and `captureLoad` callbacks. `pageReady` exposes the same readiness checks for those diagnostics and annotates failures with the readiness stage. Use a documented untimed diagnostic separately from scored runs, and label any extra tracing flags or controlled background-tab checks.

For a slow navigation, retain the observation and compare host elapsed time with the full navigation entry. A large delay before `requestStart` needs network/request evidence; it does not establish a rendering or animation-frame cause. A hidden-tab negative control can verify that frame waits fail truthfully, but it does not prove why an intermittent foreground sample timed out. Capture failure state in the actual failing run before drawing that conclusion.

For the next comparison, prepare a new directory, verify the candidate bundle and wait for an idle build queue, then run the chosen six-round command with identical settings for every app. Preserve every failed attempt, all slow observations, fixture and executable hashes, and the complete raw report. A failed attempt remains failed even if completed pairs are described separately. Any later activation, timeout, server, tracing, or endpoint change starts a labelled protocol revision and requires every product to be rerun identically.

## Check early navigation in a Breezer window

Run this separate diagnostic on macOS with a graphical session. It opens four
disposable profiles, relaunches each once and deletes only those profiles.

```sh
npm ci --prefix tests/ai
node tests/ai/startup-navigation-native.mjs "$HOME/Applications/Breezer.app/Contents/MacOS/Breezer"
```

Playwright waits for the initial tab to load. The check then opens a second tab
and tries 24 loopback pages, waiting 75 ms before each navigation. It can miss
blocker initialization if the initial tab loads slowly. The output includes
launch time to context readiness (`contextReadyMs`) to make this limit visible.
The check fails on an abort, a missing or extra main-frame commit, an unexpected
URL or a missing blocker background page. Each output line records the launch,
user agent and samples. Compare elapsed time since the context opened (`atMs`),
navigation duration (`gotoMs`) and time from navigation start to the request
(`requestStartMs`). On failure, stderr includes completed samples, observed
commits and the last URL requested in that context.

Keep the browser windowed. In Breezer 1.4.0, the default Playwright
`HeadlessChrome` token misses the blocker's Chromium first-install restart.
During list loading, the blocker can then reload a tab with unprocessed requests
while its next navigation is pending. That abort alone does not establish a
windowed regression. Keep these observations separate from scored runs.

## Flags and evidence

Both apps receive exactly these flags, followed by the same fixture URL:

```text
--user-data-dir=<new isolated directory>
--no-first-run
--no-default-browser-check
--remote-debugging-port=0
--window-size=1280,900
```

The profile path differs by instance. `--no-first-run` removes onboarding from both measurements. No flags disable extensions, component extensions, GPU, sandboxing, network activity, background browser work, or Breezer features. There are no Playwright default flags. Browser background services may still use the network, so their behavior remains part of the installed product and a source of variability.

`results.json` records every trial, summaries, exact executable command lines, executable SHA-256, app and engine versions, CPU, RAM, macOS, power and thermal state, system load, VM statistics, repository revision and status. It records environment snapshots before the run, after each timed startup, and after completion. Browser stdout and stderr are stored per launch. Summaries report median, minimum, maximum, and quartiles. Repeated tab and navigation observations from one browser instance are correlated; use the launch-level observations when evaluating repeatability. This small local benchmark does not establish general browsing speed or battery life.

Cleanup sends `Browser.close` only through the isolated instance's debugging connection. Any remaining processes are signaled only if their PID and full command still match a previously observed member of that owned process tree. It never uses global `killall`, broad `pkill`, or a user's default profile.

Verify the tool's process accounting and summary calculations without opening any browsers:

```sh
node --test tests/benchmark-browsers.test.mjs
node --check script/benchmark_browsers.mjs
```

Protocol and timing definitions are documented by the [Chrome DevTools Protocol Target domain](https://chromedevtools.github.io/devtools-protocol/tot/Target/) and [W3C Navigation Timing](https://www.w3.org/TR/navigation-timing-2/).
