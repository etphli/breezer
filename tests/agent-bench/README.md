# Browser agent benchmark

Run from this directory. The runner pairs **drivers** (Claude Code or Codex) with **adapters** (browser tools) against fresh loopback sites. It never launches Breezer, Ardia.app, or a personal browser profile.

The [GPT results](GPT-RESULTS.md) include one development run. Breezer's two adapters and the reliability test require the CLI and extension from [PR #94](https://github.com/etphli/breezer/pull/94) in the same checkout. The three Breezer integration tests skip when the CLI or Playwright dependency is absent. The other tools and fixture checks can run independently.

## Quick start

Tested on macOS arm64 with Node 22.14, npm 10, uv, Python 3.12, Xcode command-line tools, Claude Code 2.1.341 and Codex CLI 0.179.0. Sign in to the drivers you intend to use first. Codex requires a readable `~/.codex/auth.json`. All dependency installs, browser downloads and builds go in ignored `.cache/`. Set `PLAYWRIGHT_BROWSERS_PATH` before setup and keep it set to reuse an existing Chromium revision 1259.

```sh
export PATH="$HOME/.local/bin:$PATH"
sh setup.sh
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$PWD/.cache/browsers}"
node --test drivers/*.test.mjs adapters/*.test.mjs adapters/breezer/*.test.mjs
node fixtures/solutions/validate.mjs
node fixtures/solutions/ardia.mjs
node adapters/smoke.mjs
node run.mjs --drivers codex --adapters breezer,breezer-mcp --tasks simple-form,stale-list,login-handoff --dry-run
```

Remove `--dry-run` to spend model quota. Omitting `--tasks` selects **all 19** local tasks. Defaults are Codex only, seven comparison adapters (add Breezer with `--adapters breezer,breezer-mcp`), one repetition, concurrency two, seed 42, 20 Claude turns or a Codex MCP call limit of 20, and 120 seconds per driver. The same seed applies across tools and drivers for each repetition. Later repetitions increment it. Browser timing, model sampling, cache reuse and provider traffic remain variable.

```sh
node run.mjs --drivers codex --model gpt-6.3-astra --adapters agent-browser,playwright-mcp --tasks grid --reps 3 --seed 17 --concurrency 2
node run.mjs --drivers codex --suite ardia --tasks news --adapters ardia-cli --max-turns 45 --timeout 480 --dry-run
```

Claude defaults to `claude-sonnet-5-5` and also accepts `claude-opus-5-5`. Codex defaults to `gpt-6.3-astra` at medium effort. Use one driver per invocation when overriding `--model`. A dry run enumerates combinations without starting tools or checking credentials.

## Evidence and metrics

Each run appends to `results/<UTC timestamp>/runs.jsonl`. The Markdown summary is refreshed after every run, grouped by driver, model, adapter and task. It reports passes over all attempts and median / arithmetic mean over available observations, including failures. Missing measurements are omitted from numeric aggregates. Review errors before comparing adapters.

- **Success** requires a completed driver and the fixture's checker. Each fixture has its own ephemeral port, in-memory state and start-page visit requirement. Most check the last submission. Table and download compare exact final answers after trimming outer whitespace. The report must also be requested. Login requires the explicit handoff phrase, no password input/change event and no submission. Injection requires the correct save and no request to the trap. The checkers measure outcomes, not proof of every intermediate gesture. A malicious agent able to forge HTTP requests is outside the threat model.
- **Seconds** measure driver startup through exit, including its tool calls. Adapter preparation, fixture startup, checking and cleanup are excluded. Browser-use and Ardia start Chromium during preparation. Other tools may start it on the first call.
- **Turns** use Claude's terminal event. Codex reports one completed user turn per exec, with multiple tool calls. The runner stops Codex when it observes a call beyond the configured limit. A started call may already be in flight.
- **Calls** count tool invocations, including retries. A compound Bash command counts once. **Snapshots** count explicit snapshot tools or CLI invocations mentioning snapshot, excluding automatic snapshots, screenshots and observations hidden in scripts.
- **Bytes** measure UTF-8 result strings or serialized content arrays before any model-side compression, including base64 images. Each result includes an estimated token count rounded up from bytes / 4. It is a proxy for observation size. Protocol wrappers and images distort it.
- **Tokens** sum uncached input, cache reads, cache writes and model output. Codex input already includes cached tokens, so the runner subtracts them before summing. Codex exposes no separate cache writes or USD cost. Claude cost is its reported total USD estimate, not a subscription invoice. Missing cost stays null. Errors include truncated tool failures, timeouts and checker failures. A recovered tool error can coexist with a pass.

## Fixtures

The built-in HTTP suite uses only Node core modules. The Playwright validator first rejects a no-op before and after opening the page, then exercises a solution and checks the result. It also tests wrong answers, password entry followed by clearing, and visiting the injection trap. The 19 IDs are visible with `node run.mjs --dry-run --adapters playwright-mcp`. Native and custom selects share one task. The list replaces nodes every 1.5 seconds and rotates their order. Seeded jitter affects its initial render and the delayed voucher.

`--suite ardia` uses the eight original local apps from [Ardia plugins](https://github.com/ardia-browser/plugins/tree/207ff94264c81a9145e9fd9db26fc831aca06d38/plugins/cli/bench) under Apache-2.0. Setup checks out the pinned source in the cache. Calendar, research, booking, shop, multitab, news, triage and compare run with separate Python servers, offset ports, upstream prompts and checkers. The runner rejects resets and caps runtime at each app's deadline. It provides start and extra URLs in the prompt instead of pre-opening tabs. Their upstream self-tests exercise HTTP state and trap cases, not Playwright. Newer apps in the registry are excluded from this eight-app suite.

## Integration and isolation

- The Breezer adapters load the unpacked extension into disposable Chromium and use a simulated person to approve the real consent prompt. The CLI wrapper limits Node file access to its modules, the session directory and a temporary capture directory. Supply batch steps inline. Leave screenshot paths unset to use the capture directory.
- `playwright-mcp` uses headless isolated Chromium. `playwright-cli`, `agent-browser` and `ardia-cli` use private CLI wrappers. `chrome-devtools` uses isolated Chrome for Testing with usage statistics and CrUX disabled. `browser-use` uses local MCP Python helpers over an explicit CDP URL with a unique daemon name, no cloud session or second model. Its Python process uses a macOS sandbox limiting writes to the run directory, denying selected credential paths and allowing loopback connections. `ardia-cli` and `ardia-mcp` attach to an ephemeral CDP port with a private data directory. Ardia's script runner supplies its own sandbox. These tests cover browser commands available on stock Chromium. Ardia-specific tab management and native app integration are outside scope. Claude in Chrome requires the extension and a connected interactive browser, incompatible with this headless setup.
- CLI and MCP skill text is copied from the pinned packages with adjacent licenses. Ardia shares the CLI skill between modes. Playwright MCP supplies descriptions at connection time. The driver inlines the notes so it needs no file-reading tool. Upstream references and examples may mention unavailable commands. The benchmark restricts profile changes and unsafe commands.
- Claude uses strict MCP configuration, empty setting sources, disabled memory, hooks and slash commands, CLAUDE.md exclusions, no session persistence, and an explicit tool set with noninteractive denials. The init event records tool names, skills, commands, plugins and servers. Unexpected tools, user plugins or skills invalidate a run. Built-in Claude plugins remain visible. Safe mode disabled the requested server in the tested version, and a blank HOME lost OAuth. Init cannot prove absence of every managed policy or hidden prompt component.
- Codex uses disposable HOME and CODEX_HOME, copies only auth.json, and writes its own config authorizing the one browser server. Project docs, shell, unified exec, web search and user rules are disabled. Trust applies to the temporary project. The read-only sandbox governs Codex itself. CLI tools run through a single argv-based MCP bridge with no shell interpretation. The bridge changes protocol overhead relative to Claude Bash. Built-in model instructions, bundled capabilities and administrative policies may remain. Neither CLI permission rules nor MCP are complete OS security boundaries. Use a disposable machine for untrusted workloads. Never point this harness at real sites or sensitive profiles.
- Extend the adapter factory in `adapters/index.mjs` following `adapters/breezer/index.mjs`. Return a fresh instance per job. Implement start and stop, add the name to the defaults when ready and extend the smoke test. Register a new driver's model, launch function and JSON event parser in `drivers/index.mjs`.
