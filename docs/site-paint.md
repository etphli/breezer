# Time to first content

## Breezer, Chrome and Edge on the same Mac, 17 December 2026

Breezer 1.4.0, Google Chrome 158.0.8127.108 and Microsoft Edge 159.0.4402.55 ran on one 8 GB M1 MacBook Air with macOS 26.7.3. A previous attempt stopped before recording a session. Every number below comes from the fresh run.

We launched one browser at a time with Playwright, a new temporary profile and a visible window. Each browser took the first, second and last slot once in three rounds. After opening a local page, the runner waited ten seconds and cycled through four fixtures five times, rotating the starting fixture. Every tab received a new URL with caching disabled. After measuring each open, the runner closed the tab and waited 250 ms.

- **Article** contains a heading and 100 paragraphs.
- **Gallery** requests 12 images using three local WebP landscapes repeated four times.
- **Table** contains 1,000 rows and four columns.
- **List** sorts 500 numbers in JavaScript and renders the results.

Timing starts immediately before requesting a new tab through DevTools and ends at the tab’s first contentful paint. Each chart shows the median of 15 opens per browser (the eighth sorted value). The shortest time in each chart is highlighted. The percentage compares Breezer with the selected browser, calculated as the difference in medians divided by the selected browser’s median. Bar lengths are relative to that chart’s slowest median. The test covers initial content on synthetic local pages. It does not measure full image loading, internet performance, or the time until a page is interactive.

Run from the repository root with the [measurement script](../script/benchmark_site_paint.mjs). Leave the temporary windows open for the runner to close.

```sh
npm ci --prefix tests/ai
node script/benchmark_site_paint.mjs --workloads \
  "$HOME/Applications/Breezer.app/Contents/MacOS/Breezer" \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
```

| Round | Browser | Page | Five timings in milliseconds |
|---|---|---|---|
| 1 | Breezer | article | 235.6, 111.8, 95.7, 96.2, 110.3 |
| 1 | Breezer | gallery | 215.7, 164.6, 196.4, 143.8, 177.5 |
| 1 | Breezer | table | 108.5, 130.3, 128.7, 95.6, 128.8 |
| 1 | Breezer | list | 109.8, 112.8, 110.9, 79.6, 112.3 |
| 1 | Google Chrome | article | 487.9, 210.8, 182.1, 181.6, 180.6 |
| 1 | Google Chrome | gallery | 314.9, 210.8, 248.4, 196.6, 197.9 |
| 1 | Google Chrome | table | 211.7, 258.9, 280.2, 197.7, 198.5 |
| 1 | Google Chrome | list | 190.8, 297.5, 217.2, 231.2, 179.1 |
| 1 | Microsoft Edge | article | 573.6, 64.2, 75.6, 55.4, 63.3 |
| 1 | Microsoft Edge | gallery | 185.5, 160.0, 91.5, 144.0, 159.6 |
| 1 | Microsoft Edge | table | 114.2, 97.1, 107.9, 91.4, 112.0 |
| 1 | Microsoft Edge | list | 77.9, 77.0, 75.7, 96.1, 75.6 |
| 2 | Google Chrome | article | 180.6, 178.4, 177.0, 177.1, 209.0 |
| 2 | Google Chrome | gallery | 433.6, 229.4, 227.6, 229.1, 260.8 |
| 2 | Google Chrome | table | 217.5, 213.1, 204.2, 186.1, 208.7 |
| 2 | Google Chrome | list | 196.6, 215.4, 402.8, 193.5, 177.3 |
| 2 | Microsoft Edge | article | 74.6, 75.4, 77.2, 79.7, 75.3 |
| 2 | Microsoft Edge | gallery | 362.3, 162.3, 111.5, 110.3, 109.3 |
| 2 | Microsoft Edge | table | 118.4, 74.6, 78.2, 90.9, 110.2 |
| 2 | Microsoft Edge | list | 78.3, 91.4, 94.1, 94.7, 94.3 |
| 2 | Breezer | article | 92.9, 91.7, 88.7, 109.0, 107.2 |
| 2 | Breezer | gallery | 332.3, 193.8, 177.2, 176.7, 158.1 |
| 2 | Breezer | table | 112.2, 92.1, 127.8, 126.2, 123.4 |
| 2 | Breezer | list | 109.5, 76.6, 106.7, 109.3, 71.9 |
| 3 | Microsoft Edge | article | 61.7, 74.4, 78.1, 92.7, 71.4 |
| 3 | Microsoft Edge | gallery | 158.2, 110.6, 108.1, 107.0, 173.3 |
| 3 | Microsoft Edge | table | 152.8, 111.0, 92.7, 108.0, 93.3 |
| 3 | Microsoft Edge | list | 86.2, 78.2, 74.5, 58.7, 70.8 |
| 3 | Breezer | article | 103.7, 91.3, 102.5, 86.7, 87.0 |
| 3 | Breezer | gallery | 153.0, 172.9, 106.5, 151.9, 186.9 |
| 3 | Breezer | table | 184.5, 103.1, 104.4, 107.6, 99.0 |
| 3 | Breezer | list | 81.0, 70.8, 86.7, 87.9, 83.0 |
| 3 | Google Chrome | article | 195.0, 193.8, 158.4, 179.8, 185.4 |
| 3 | Google Chrome | gallery | 211.7, 211.4, 277.8, 222.1, 209.3 |
| 3 | Google Chrome | table | 411.7, 207.4, 195.0, 207.2, 202.0 |
| 3 | Google Chrome | list | 188.4, 177.4, 191.2, 198.2, 173.8 |

## Breezer and Chrome on the same Mac, 16 December 2026

A 2020 MacBook Air with an M1, 8 GB of RAM and macOS 26.7.3 ran Breezer 1.4.0 and Google Chrome 158.0.8127.108. Both were already installed. Each session launched one browser with an empty temporary Playwright profile. No other applications were suspended for this run.

```sh
npm ci --prefix tests/ai
node script/benchmark_site_paint.mjs "$HOME/Applications/Breezer.app/Contents/MacOS/Breezer" "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

The [script](../script/benchmark_site_paint.mjs) alternated which browser went first every round. Each session waited ten seconds after opening a local fixture, then opened the same tiny HTML document at five fresh URLs in tabs and five in windows. Each target closed before the next one opened. Chrome’s third temporary session closed before reporting any observations. We repeated that session and continued the original order.

Times run from just before the DevTools command to the first contentful paint reported by the document. The typical times use the median of each set of five session medians. Breezer had the lower median in all five matched rounds for both targets. For the 90th percentile, we pooled the 25 samples per browser and target and took the 23rd smallest (nearest rank). Tabs took 145.8 ms in Breezer and 592.6 ms in Chrome. Windows took 166.0 ms and 382.8 ms respectively. These percentiles are sensitive to individual slow opens in a small sample. Each panel scales its bars to its longer time. The percentage is the reduction in elapsed time relative to Chrome, rounded to the nearest whole percent. This measures a simple local page on one machine. Network requests, complex sites, full startup and existing profiles could give different results.

| Round | Browser | Target | Times in milliseconds | Median |
|---|---|---|---|---:|
| 1 | Breezer | Tab | 225.5, 119.8, 107.5, 111.6, 111.2 | 111.6 |
| 1 | Breezer | Window | 290.3, 140.9, 147.1, 149, 131.6 | 147.1 |
| 1 | Google Chrome | Tab | 548.4, 227.4, 217, 250.6, 214.8 | 227.4 |
| 1 | Google Chrome | Window | 247.1, 272.5, 269.2, 237.9, 284 | 269.2 |
| 2 | Google Chrome | Tab | 613.1, 229.9, 198.4, 234.4, 217.4 | 229.9 |
| 2 | Google Chrome | Window | 265.9, 268.8, 285.5, 251.1, 252.7 | 265.9 |
| 2 | Breezer | Tab | 145.8, 89.5, 106.3, 108.5, 125.6 | 108.5 |
| 2 | Breezer | Window | 191.2, 163, 162.8, 166, 161.9 | 163 |
| 3 | Breezer | Tab | 149.6, 108.5, 121.6, 109.8, 126.4 | 121.6 |
| 3 | Breezer | Window | 164.9, 135.6, 164, 145.5, 164.8 | 164 |
| 3 | Google Chrome | Tab | 673.4, 592.6, 227.8, 230.4, 329.5 | 329.5 |
| 3 | Google Chrome | Window | 262.3, 752.2, 267.3, 300.2, 336.4 | 300.2 |
| 4 | Google Chrome | Tab | 460.6, 343.9, 234.7, 233.3, 217.1 | 234.7 |
| 4 | Google Chrome | Window | 281.2, 269.4, 417.9, 318, 250.5 | 281.2 |
| 4 | Breezer | Tab | 101.7, 104.5, 91.8, 108.4, 91.6 | 101.7 |
| 4 | Breezer | Window | 124.7, 117.9, 131.1, 114.3, 113.1 | 117.9 |
| 5 | Breezer | Tab | 103.4, 106.8, 90.7, 110.1, 107.8 | 106.8 |
| 5 | Breezer | Window | 156.2, 130.8, 151, 132, 151.6 | 151 |
| 5 | Google Chrome | Tab | 572.4, 206.8, 228.7, 212.3, 231.6 | 228.7 |
| 5 | Google Chrome | Window | 261, 236.9, 217.2, 382.8, 264.2 | 261 |

## Separate Breezer run, 15 December 2026

Breezer 1.4.0 on a 2020 MacBook Air (M1, 7 GPU cores, 8 GB, macOS 26.7.3). Eight user processes were suspended during the run and resumed afterward. System services and the development session remained active.

Install the [test dependencies](../tests/ai/package.json) with `npm ci --prefix tests/ai`, then run the [measurement script](../script/benchmark_site_paint.mjs) with the executable path. This opens temporary browser windows.

```sh
node script/benchmark_site_paint.mjs "$HOME/Applications/Breezer.app/Contents/MacOS/Breezer"
```

Five headed Playwright sessions used separate temporary profiles. After loading a local HTML page and waiting ten seconds, each session opened five tabs, then five windows. Each open used a distinct local URL with the same HTML and no external resources. The timer starts just before the DevTools Target.createTarget command and ends at the page’s first contentful paint. The script checks the window ID, closes the page and waits 500 ms before the next open.

| Session | Target | Times in milliseconds | Median |
|---|---|---|---:|
| 1 | Tab | 173.1, 88.1, 80.9, 96, 64.9 | 88.1 |
| 1 | Window | 163.8, 123.2, 169.3, 168.9, 167.7 | 167.7 |
| 2 | Tab | 117.2, 105.6, 111.2, 90.8, 110.9 | 110.9 |
| 2 | Window | 174, 151.4, 151, 148.8, 167.8 | 151.4 |
| 3 | Tab | 98, 125.6, 122.8, 128.6, 127.7 | 125.6 |
| 3 | Window | 142.8, 150.5, 167.5, 167, 151.7 | 151.7 |
| 4 | Tab | 100.2, 92.6, 96.3, 107.7, 94.7 | 96.3 |
| 4 | Window | 145, 131.9, 151, 136.1, 133.7 | 136.1 |
| 5 | Tab | 85.1, 92.3, 72.6, 91, 107.9 | 91 |
| 5 | Window | 124, 133.9, 152.8, 151.1, 150.8 | 150.8 |

The median of the five session medians was **96.3 ms** for a tab and **151.4 ms** for a window. An earlier interrupted run and an incomplete run under ordinary background load are excluded.
