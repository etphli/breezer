# GPT browser tool comparison, 21 December 2026

GPT-6.3 Astra at medium effort through Codex, 19 local tasks, seed 42. Each adapter attempted every task once. The [171 individual measurements](evidence/gpt-2026-12-21.csv) exclude prompts, credentials and raw tool output.

| Tool | Passed | Median calls | Median tokens on passes | Median seconds | Failed task |
| --- | ---: | ---: | ---: | ---: | --- |
| breezer | 19/19 | 3 | 51,145.0 | 29.25 | — |
| breezer-mcp | 19/19 | 3 | 53,499.0 | 30.94 | — |
| ardia-cli | 18/19 | 4 | 64,183.0 | 31.24 | stale-list |
| agent-browser | 18/19 | 5 | 67,178.5 | 32.50 | download |
| chrome-devtools | 18/19 | 6 | 67,876.0 | 34.94 | download |
| ardia-mcp | 18/19 | 4 | 74,580.5 | 34.28 | confirm |
| playwright-mcp | 18/19 | 5 | 78,904.0 | 33.04 | download |
| playwright-cli | 18/19 | 5 | 85,106.5 | 42.18 | download |
| browser-use | 18/19 | 5 | 134,961.5 | 48.10 | download |

## Interpretation

Calls and wall time cover all attempts. Tokens include cached input and output for successful attempts. Ardia MCP exceeded the call cap on the confirmation. The other failures missed the fixture checker. CLI calls ran through the same argument-vector MCP bridge. Native batches count as one call. Playwright CLI lacked native batch support. The controlled environment disallowed reading arbitrary files, which affects tools that download to disk. Breezer read the public text attachment in memory.

This was a development run with concurrent jobs. The seven comparisons ran with four workers, and Breezer with two, overlapping in time. Breezer used a disposable unpacked extension, Node bridge, and a simulated grant in the real consent window. Browser startup and cleanup were excluded. Other tools may launch a browser on their first call. Timing includes driver startup, backend latency and any consent delay. Treat small latency differences cautiously.

Breezer was under active development. The first 17 tasks and the confirmation and download tasks ran in separate invocations. The latter used the new dialog handler and text attachment command. The benchmark recorded one recovered MCP argument error on the delayed voucher. The MCP server now accepts that tab ID alias. The staged macOS helper was tested separately. Neither a packaged browser nor a three-repetition comparison was tested here. The earlier mixed-driver pilot is excluded.

The benchmark wrapper gained file permissions for the Breezer CLI after this run. The integration tests verify that a batch cannot read a file outside its allowed directories and that a screenshot cannot be written there.

## Two-tab follow-up

The original checker accepted a visit to the note followed by a correct submission, including same-tab back navigation. The table above preserves those historical scores. We reran just this task with a checker that required the dispatch form to stay open while the note loaded. All nine tools passed with seed 42 and two workers. [Separate measurements](evidence/gpt-tabs-2026-12-21.csv) show Breezer MCP used the fewest calls (4). Chrome DevTools used the fewest tokens (70,112) and finished fastest (24.50 seconds).

The fixture subsequently restricted both documents to top-level pages. The Playwright validator rejects same-tab navigation and embedded notes and accepts the popup. The model runs predate this last restriction. Breezer's separate Chromium integration checks that two distinct tabs were present.

## Changing-list reliability

With the browser already running, the socket test repeated 50 seeded trials without model or CLI startup. Before the bounded retry for a replaced exact-name target, 47 passed. After the change all 50 passed. Neither run clicked a wrong target. The second run measured a median 5.2 ms for a full control read and 103.8 ms for a click with its observation.

## Reproduce on a fixed revision

Follow the [setup guide](README.md), then run from this directory. This consumes Codex quota.

```sh
node run.mjs --drivers codex --adapters breezer,breezer-mcp,playwright-mcp,ardia-mcp,agent-browser,ardia-cli,playwright-cli,chrome-devtools,browser-use --seed 42 --reps 1 --concurrency 2
```

Use three repetitions for the release comparison. Run `node reliability.mjs` separately for the 50-trial changing-list check without a model.
