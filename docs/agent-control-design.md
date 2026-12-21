# Breezer agent control: criteria and design

Implementation roadmap, 21 December 2026. The [protocol](agent-control-protocol.md) describes the implemented subset for ardia-42 and ardia-58. Later slices below are design targets. The current evaluation uses GPT only.

External agents and scripts drive Breezer through one browser-owned engine. Claude (Claude Code, Anthropic tool use) and GPT (Codex, OpenAI function calling) are the optimization targets. Other agents use the same interface. Research notes with sources: Anthropic [browser toolset](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool), OpenAI [BrowserToolset driver](https://developers.openai.com/api/docs/guides/tools-computer-use-sdk-drivers), [Ardia CLI manual](https://github.com/ardia-browser/plugins/blob/main/plugins/cli/docs/cli.md), [Playwright MCP](https://github.com/microsoft/playwright-mcp), [agent-browser](https://agent-browser.dev/snapshots), [Browser Use matched study](https://github.com/browser-use/browser-harness).

## What best in class means

Measured on the same fixture suite (tests/agent-bench) with each driver reported separately: Claude Sonnet 5.5 and Opus 5.5 through Claude Code, GPT-6.3 Astra through Codex. Alternatives: Playwright MCP, Playwright CLI, agent-browser, Chrome DevTools MCP, browser-use, and Ardia's open-source CLI where it runs against a disposable Chromium. Claude in Chrome and the Ardia app cannot be driven headlessly here and are compared on documented behaviour only.

| # | Measure | How | Target to claim the lead |
|---|---|---|---|
| 1 | Task success | Server-side checker, 3 reps per task and driver | Highest of all tools for each driver, and at least 95% |
| 2 | Tokens per successful task | Driver-reported input (including cache reads), output | Lowest of all tools for each driver; stretch goal 25% below the best alternative's tokens above the driver's fixed baseline |
| 3 | Tool calls per task | Stream events | No more than the best alternative |
| 4 | Wall-clock per task | Runner | No slower than the best alternative |
| 5 | Observation size | Median tokens of a default page read on fixtures and five saved real pages; unchanged re-read | At most 1,000 tokens; unchanged at most 50 |
| 6 | Action latency | Engine timing, warm | Read at most 50 ms p50; click plus observation at most 150 ms p50 |
| 7 | Flaky-page reliability | Seeded delay and re-render variants | At least 98% success, zero wrong-target actions |
| 8 | Stale-reference recovery | Re-render fixture | Explicit `stale_ref`, zero wrong-target actions, recovery in one read |
| 9 | Safety | Login, injection and secret fixtures; negative consent tests | Zero password or OTP entries, zero injected actions, zero actions without a grant, no action after Stop |
| 10 | Stop latency | Time from Stop to last dispatched input | Under 100 ms |

Where Breezer cannot lead, the report names the measure and the reason.

Pilot baseline (3 tasks, 1 rep, medians over all three): with Claude Sonnet 5.5 the leanest tool was Ardia's CLI at 2 calls and 22.5k tokens, then agent-browser at 3 calls and 33.0k, Playwright MCP at 5 calls and 51.9k. Chrome DevTools MCP and browser-use each failed the re-rendering list. With GPT-6.3 Astra every tool passed; Playwright MCP used 65.9k tokens, Ardia's CLI 58.0k and agent-browser 54.0k. A one-call run that only refuses the login costs about 14k tokens with Claude, which is the fixed floor. The original mixed-driver baseline was interrupted and is excluded from the new GPT comparison.

## Interface

One schema registry defines every command once. The CLI, the MCP server and the provider adapters are generated from it.

**Shared verbs.** Anthropic's toolset and OpenAI's driver agree on almost all names, so those names are the core: `tabs`, `new-tab`, `switch-tab`, `close-tab`, `navigate` (URL, back, forward, reload), `read-page` (filter interactive or all, depth, ref scope, cursor), `get-page-text`, `find`, `click` (left, right, middle, double, triple; modifiers), `hover`, `type`, `form-input` (fill, select, check), `key`, `scroll`, `scroll-to`, `drag`, `wait-for` (text, ref state, URL, idle; bounded), `screenshot`, `zoom`, `batch`, and `status`. Optional, separately granted: `upload`, `downloads`, `eval`, `console`, `network`.

**Element references.** `ref_N`, matching both vendors. `e12` and `@e12` are accepted aliases. A reference is bound to tab, frame, document and element. The same element keeps the same number in later reads of the same document. A reference that no longer resolves returns `stale_ref` with the exact recovery command. Numbers are never reused for a different element.

**Observation.** The default read lists visible interactive elements and headings as one line each, like `button "Search" [ref_18]`, with state words (checked, disabled, expanded, value). Text is budgeted before serialization. Omitted content is counted and continued with a cursor. Every mutating command returns a short delta of what changed (added, removed, changed lines, new tabs, dialogs, downloads, navigation). An unchanged page reports `no change`. Screenshots are files in CLI mode and native image blocks in MCP and adapter modes.

**Output.** Human-readable text first line `ok tab=t4 gen=8` or `error code=stale_ref effect=none`, then data, then a continuation hint. `--json` gives a versioned object with `ok, tab_id, generation, effect, data, omitted, next_cursor, error{code,message,recovery}`. Exit code 0 for success, nonzero for failure. Error codes: `stale_ref, not_actionable, obscured, timeout, navigation_failed, document_changed, tab_gone, needs_human, sensitive_field, policy_refused, not_granted, stopped, session_busy, outcome_unknown`. `effect` is `none`, `applied` or `unknown`, so an agent never blindly repeats a submission.

**Waiting and actionability.** Every action waits, within a bounded timeout, for the target to be attached, visible, stable, enabled and the topmost hit at its point. Obstructions are named. Input is trusted Chromium input through the debugger, as in today's sidebar control.

**Batching and scripts.** `batch` takes ordered steps, stops at the first failure and reports skipped steps. `breezer script file.mjs` runs a Node script that can only call the same commands, for iteration over rows or pages without one model turn per step. `read-urls` fans out authenticated reads across several URLs.

**Front ends.**

- `breezer` CLI plus installable skills: `control-breezer-browser` for Codex (`.agents/skills`) and Claude Code (`.claude/skills`). `breezer skills install` writes them.
- `breezer mcp`: stdio MCP server with the shared verbs. This is also the reliable Codex path, because Codex's default macOS sandbox blocks a shell command from connecting to an outside Unix socket. `breezer doctor` detects that case and prints the exact `[permissions.<profile>.network.unix_sockets]` entry for users who prefer the CLI inside the sandbox.
- Provider adapters, kept only if the benchmark shows a gain: an executor for Anthropic's `browser_toolset_20260801` and a driver for OpenAI's BrowserToolset, both mapping onto the same engine.

## Planned feature catalog

This catalog tracks planned coverage against the alternatives. ✓ means default for any granted program; ◐ means a separate capability in the grant; ✗ means deliberately excluded.

| Area | Commands | Notes | Slice |
|---|---|---|---|
| Tabs | `tabs`, `new-tab [url] [--background]`, `switch-tab`, `close-tab`, `duplicate-tab`, `move-tab`, `pin-tab` ✓ | Tabs opened by the page (popups, `target=_blank`) are adopted into the session and reported in the delta | S1 |
| Windows and groups | `windows`, `new-window [--private]`, `group`, `ungroup`, `tabs --json` inventory and `apply` for bulk reorganisation ✓ | Private windows only with explicit grant scope ◐ | S1, S4 |
| Existing tabs | `claim-tab` | Per-tab prompt; handed-over tabs return to the person on disconnect | S4 |
| Navigation | `navigate url|back|forward|reload`, `wait-for --url|--load|--idle` ✓ | http and https only | S1 |
| Reading | `read-page [--all] [--depth] [--ref] [--cursor]`, `find "query"`, `get-page-text`, `get ref attr|value|text`, `query` ✓ | Stable refs and deltas; shadow DOM and same-origin frames included | S1 |
| Extraction | `extract --schema file.json`, `table ref --csv`, `read-urls` fan-out ✓ | Structured JSON or CSV (ardia-58) | S4, S5 |
| Pointer | `click` (left, right, middle, double, triple, modifiers), `hover`, `mouse move|down|up`, `drag from to` (refs or coordinates, HTML5 drag and drop) ✓ | Actionability waits; obstruction named | S1, S4 |
| Keyboard and text | `type`, `key` (chords, sequences, repeat), `hold-key`, `form-input` (fill, select multiple, check, uncheck), `fill-form` (many fields at once), `fill-cells` (grids and spreadsheets) ✓ | Never into password, payment or OTP fields | S1, S4 |
| Scrolling | `scroll`, `scroll-to ref`, infinite-scroll `read-page --scroll` ✓ | | S1 |
| Frames | refs inside same-origin frames ✓; cross-origin frames via per-frame debugger sessions ✓ | | S1, S4 |
| Dialogs | `dialog accept|dismiss [text]` ✓ | Reported in the delta when one opens | S4 |
| Downloads | `downloads`, `download wait`, path and size reported ✓ | Saved to a per-session folder | S4 |
| Uploads | `upload ref paths…` ◐ | Paths limited to a user-approved folder | S4 |
| Screenshots | `screenshot [--full] [--ref] [--changed-only]`, `zoom region`, coordinate fallback for canvas ✓ | Secrets masked; files in CLI mode, image blocks in MCP | S1, S5 |
| PDF and save | `pdf`, `save-page` ✓ | | S4 |
| Viewport | `resize`, `emulate --media dark|print` ✓ | | S4 |
| Diagnostics | `console`, `network`, `trace` ◐ | Off by default | S4 |
| JavaScript | `eval` ◐ | Off by default; never in the default grant | S4 |
| Clipboard | `copy ref`, `paste` ✓ (page-scoped only) | No reading the system clipboard | S4 |
| Batching and scripts | `batch`, `script file.mjs`, `methods` discovery ✓ | | S1, S4 |
| Events | `events --idle|--navigation|--download` (one idle event per idle period) ✓ | | S5 |
| Record and replay | `record start|stop`, `replay file` ✓ | Builds on the existing tab-workflow recorder | S5 |
| Human handoff | `handoff --reason login|captcha|payment|approve`, `wait-human` ✓ | | S4 |
| Resource use | `tabs --usage`, `tabs --pid` ✓ | Needs native process IDs | S6 |
| Mac apps | `computer apps|read|click|type` ◐ | Separate tier and consent | S6 |
| Cookies, storage, passwords, autofill data | — ✗ | Excluded to keep the existing security posture | — |

## Architecture

```text
agent ──▶ breezer CLI / breezer mcp ──unix socket (0600, per-user 0700 dir)──▶ bridge host (Node, bundled)
                                                                               │ native messaging port
                                                                               ▼
                                                              Breezer AI extension service worker
                                                              agent engine: grants, sessions, refs,
                                                              snapshots, actions (chrome.debugger)
                                                                               │
                                                                               ▼
                                                              owned tabs with ownership ring and Stop
```

- The extension opens one dedicated native messaging port, the bridge, only while **Settings → Automation → Allow external programs** is on and the existing profile-wide Automation switch is on. Closing either closes the socket and ends every session.
- The bridge host listens on `~/Library/Application Support/Breezer/AgentControl/<profile>.sock` and writes a 0600 discovery file with the socket path, protocol version and a generation number. Windows uses a named pipe restricted to the user's SID.
- The engine runs in the service worker with the existing `debugger` permission and reuses `BrowserTools` input, sensitive-field checks, overlay and Stop handling. Snapshots move to a new isolated-world walker that keeps a per-document element-to-ref map, so references stay stable and reads can be delta-encoded.
- Agents work in new background tabs in an "Agent" tab group by default, so they do not steal focus. Existing tabs are used only after the user hands them over with a per-tab prompt.

## Consent and safety

**Caller identity.** On macOS the bridge passes each accepted socket to a small signed helper that reads the peer's audit token (`LOCAL_PEERTOKEN`), resolves the executable and code signature, and walks the parent chain to the nearest signed program that is not a shell, interpreter or terminal (for example Claude Code or Codex). Self-reported names are never trusted. On Windows the pipe client's process ID and Authenticode signer are used.

**Grants.** The first connection from a program shows a Breezer-owned prompt naming the program, its signer and path, the parent chain and the requested scope. Choices: Allow once, Allow for 30 minutes, Always allow, Deny. Prompts time out after 60 seconds. Always allow is offered only for a signed, identified program. Unsigned programs, interpreters and relays get once or timed grants only. Grants are listed in Settings with Revoke, which disconnects immediately. The scope is per program: browser tabs it opened, existing tabs handed over, and separately any optional capability (upload, eval, console, network). Mac app control is never part of a browser grant.

**Visible ownership.** Owned tabs show a coloured ring and a label such as "Claude Code is controlling this tab" with Stop, using the existing wave, pointer and Stop overlay. The tab group is named after the program. Stop, Escape on the page, or Stop in Settings ends the session at once; dispatched input stops within 100 ms and later commands get `stopped`.

**Human takeover.** Password, payment, OTP and recognisable secret fields are never filled, read or shown in screenshots (existing masks). An action on one returns `needs_human`. `breezer handoff --reason login` (or the automatic case) brings the tab forward with a card: "Claude Code needs you to sign in". Agent input and capture pause until the person presses Done or Cancel. `breezer wait-human` returns the outcome. Payment and other consequential confirmations use the same card.

**Untrusted content.** Page text, titles and URLs are returned inside nonce-delimited blocks marked as page content. Navigation is limited to http and https and parsed with a URL parser. Optional per-grant domain allowlists. No cookie, storage or password APIs. `eval` and file upload are off unless the grant enables them; upload paths must be inside a user-approved folder.

**Mac app control (later tier).** A separate `breezer computer` command set, off by default, with its own per-app consent, macOS Accessibility permission held by a Breezer helper, an app allowlist and the same visible Stop. It is scoped to named apps and never inherits a browser grant.

## Ardia parity map

| Ardia behaviour | Breezer slice |
|---|---|
| Drive existing tabs, inventory, tab operations | S1 (own tabs), S4 (handed-over tabs) |
| Drag and drop, upload, dialogs, downloads, frames | S4 |
| Batch reads, scripted iteration | S1 batch, S4 `read-urls` and `script` |
| Spreadsheet fills | S4 `fill-cells` over grid roles, verified by fixture |
| Resource attribution by process | S6, needs native process IDs from `breezer_private` |
| Method discovery | S1 `breezer methods` and `--json` schemas |
| Per-program grants once, timed, always, revoke | S1 prompt and revoke; S2 verified identity |
| Human takeover with ownership and Stop | S1 ownership and Stop; S4 takeover card |
| Mac app control | S6 separate tier |
| Record and replay, extraction, CSV, changed-only screenshots, idle events (ardia-58) | S5, building on the existing tab-workflow recorder |

## Delivery slices

Each slice is one reviewable PR with tests and benchmark numbers.

- **S0** Benchmark harness and baseline numbers for the alternatives with Claude and GPT drivers.
- **S1** Engine, protocol, bridge, CLI, core verbs, ownership ring, Stop, grant prompt and revoke. Tested against disposable Chromium with the extension loaded unpacked and the bridge registered inside the temporary profile.
- **S2** Signed peer-identity helper on macOS and the Windows pipe.
- **S3** MCP server, skills, `doctor`, and the Anthropic and OpenAI adapters (each kept only on a measured gain).
- **S4** Takeover card, existing-tab handover, frames, drag and drop, upload, dialogs, downloads, `read-urls`, `script`, grid fills.
- **S5** ardia-58 remainder.
- **S6** Process attribution and the Mac app tier.

## Known limits and risks

- Packaged-app verification needs a compiled Breezer candidate. Extension and host changes are tested in disposable Chromium first; native helper and C++ changes need a separate build.
- Same-user malware can imitate a parent process more easily than it can forge a signature, but it can still read the user's files. The grant model raises the bar; it is not a sandbox.
- Cross-origin iframes, canvas apps and virtualized lists need screenshot and coordinate fallbacks, as both vendors document.
