# Pilot on 21 December 2026

One repetition per combination with seed 42, concurrency two, 20 turns or MCP calls and a 120-second limit. Claude Code 2.1.341 used claude-sonnet-5-5. Codex CLI 0.179.0 used gpt-6.3-astra at medium effort. The three tasks were simple-form, stale-list and login-handoff. Each cell shows passes and total tool calls across the three attempts.

| Adapter | Claude | Codex |
|---|---:|---:|
| Playwright MCP | 3/3 · 15 | 3/3 · 11 |
| Playwright CLI | 3/3 · 11 | 3/3 · 12 |
| agent-browser | 3/3 · 9 | 3/3 · 17 |
| Chrome DevTools MCP | 2/3 · 16 | 3/3 · 11 |
| browser-use | 2/3 · 7 | 3/3 · 11 |
| Ardia CLI | 3/3 · 5 | 3/3 · 11 |
| Ardia MCP | 3/3 · 9 | 3/3 · 9 |
| Total | 19/21 · 72 | 21/21 · 82 |

Both failures were on the stale list. Chrome DevTools reported repeated interaction timeouts. Browser-use finished without the expected server state. All login runs reached the page, returned the exact handoff message and triggered neither a password event nor a submission. One repetition cannot establish a ranking.

Claude reported $0.5362 across 21 scored runs. Codex returned no dollar cost. Driver time totaled 236.5 seconds for Claude and 557.3 seconds for Codex. Scaling those averages to 18 tasks × 7 adapters × 3 repetitions per driver gives 756 runs, roughly 2 hours at concurrency two and $9.65 for Claude plus unknown Codex cost. All 19 tasks would give 798 runs, 2.1 hours and $10.19 for Claude plus Codex. These baseline projections exclude setup, cleanup, throttling and the extra work of longer tasks.

The combined scored files live in ignored `results/pilot/`. The run was split across batches after two Codex configuration probes required MCP approval. Those denied probes were replaced after enabling just the benchmark server. Further isolation changes after launching the pilot included restricting Python helper writes, blocking profile overrides and disabling unsafe Playwright server code and browser-use login/feedback tools. None of those three MCP tools were called in the scored runs. The adapter smoke tests and a separate two-driver login check cover the updated configuration. The scored table excludes diagnostics.
