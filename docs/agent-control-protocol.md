# Agent control protocol

Contract between the `breezer` CLI, the bridge host and the extension engine. Design and rationale: [agent-control-design.md](agent-control-design.md). The [CLI guide](../features/ai/cli/README.md) covers shell and MCP usage.

## Components and file ownership

| Part | Files | Runs in |
|---|---|---|
| Command registry | `features/ai/host/agent-commands.mjs` | Node (bridge, CLI, MCP). Pure data plus validators, no I/O. |
| Bridge | `features/ai/host/agent-bridge.mjs`, entry in `features/ai/host/main.mjs` when Chromium passes `--agent-bridge` hello | Native messaging host process |
| Peer identity | `features/ai/host/agent-peer.mjs` ([macOS peer helper](agent-peer-build.md) with kernel audit token and signature validation) | Bridge |
| CLI | `features/ai/cli/breezer.mjs` | User shell |
| Engine | `features/ai/extension/agent-control.js` | Extension service worker |
| Page reader | `features/ai/extension/agent-reader.js` (one exported function injected into an isolated world) | Page |
| Consent and ownership UI | `features/ai/extension/agent-consent.html`, `agent-consent.js` | Extension page window |

The extension has 23 free resource slots of 192. The engine and consent window add four extension files. The webNavigation permission supplies the actual source of popup navigations. An opener ID alone cannot transfer a tab.

## Socket and discovery

- Directory `~/Library/Application Support/Breezer/AgentControl/` (mode 0700). Windows: named pipe `\\.\pipe\breezer-agent-<profile-hash>` with a user-only DACL (S2).
- Socket `<profile-hash>.sock` (0600). Discovery file `<profile-hash>.json` (0600): `{ "version": 1, "socket": "...", "profile": "<display name>", "generation": "<uuid>", "pid": <bridge pid> }`. `current.json` points at the most recently started profile. `BREEZER_AGENT_SOCKET` overrides discovery (tests).
- The bridge creates both only while the extension holds the bridge port open, and removes them when the port closes, stdin ends or a signal arrives. A stale socket whose bridge PID is gone is replaced. A live one is never stolen.

## Wire format

Newline-delimited JSON-RPC 2.0 over the socket, at most 1 MiB per line. The extension port uses Chromium's 4-byte little-endian length frames (existing `protocol.mjs` framing).

1. Client sends `{"jsonrpc":"2.0","id":1,"method":"hello","params":{"client":"breezer-cli","version":"1.0.0","label":"<optional self-description, display only>"}}`.
2. The bridge resolves the peer (PID, executable, ancestry) and forwards `{type:"agent.connect", connection, peer, session}` to the engine. The engine checks the Automation switch, the "Allow external programs" switch and existing grants, shows the consent window if needed (60 s timeout) and replies `{type:"agent.connected", connection, grant:{id, program, expires, scopes}}` or an error.
3. `hello` returns `{protocol:1, browser:"Breezer <version>", profile, grant, methods:[names]}`.
4. Later requests: `{"jsonrpc":"2.0","id":N,"method":"<command>","params":{...}}`. The bridge validates params against the registry, then forwards `{type:"agent.call", connection, id, method, params}`. Engine replies `{type:"agent.result", connection, id, result}` or `{..., error}`.
5. Engine may push `{type:"agent.event", connection, event}` (stopped, revoked, human_needed, human_done, tab_closed). The bridge sends these as JSON-RPC notifications `{"jsonrpc":"2.0","method":"event","params":{...}}`.
6. Client disconnect → bridge sends `agent.disconnect`; the engine abandons pending calls from that connection and retains the session until it ends under the rules below.

## Result and error shape

Every result: `{ ok:true, tab_id?, generation?, effect:"none"|"applied"|"unknown", text, data?, omitted?, next_cursor?, browser_state? }`.

- `text` is the concise human-readable observation the CLI prints by default.
- `browser_state` is `{tabs:[{tab_id,title,url,active}], state_changes:[{type:"tab_opened"|"tab_closed"|"navigated"|"dialog_opened"|"download_started"|"download_completed"|"download_failed", ...}]}` and appears only when something changed.

Errors: JSON-RPC `error: {code:-32000, message, data:{code, effect, recovery}}`, where `data.code` is one of `dialog_open, stale_ref, not_actionable, obscured, timeout, navigation_failed, document_changed, tab_gone, needs_human, sensitive_field, policy_refused, not_granted, stopped, session_busy, outcome_unknown, invalid_params, disabled`. `recovery` is a single concrete next command, e.g. `breezer read-page --tab t3`.

## Implemented commands

Names follow both vendors' browser toolsets. `tab` is optional and defaults to the session's current tab. Refs are `ref_N`; `eN` and `@eN` are accepted.

| Command | Params | Effect |
|---|---|---|
| `status` | — | Connection, grant, current tab, owned tabs |
| `close-session` | — | Ends the named session, detaches debuggers, closes agent-created tabs and releases shared tabs |
| `tabs` | — | Owned tabs as `t<id>  title  url` lines |
| `new-tab` | `url?`, `foreground?` | Opens in the program's tab group, in the background by default |
| `claim-tab` | — | User selects a tab in a separate prompt. Unselected tabs stay private. Excluded from batches. |
| `switch-tab` | `tab` | Makes it the session's current tab (does not focus the window) |
| `close-tab` | `tab` | |
| `navigate` | `url` (http/https, or back, forward, reload) | Waits for load (bounded), returns a read |
| `read-page` | `filter?: interactive (default) or all`, `ref?`, `depth?`, `cursor?`, `full?` | Lines `role "name" [ref_N] state`; delta against the previous read unless `full` |
| `find` | `query` | Up to 20 matching lines |
| `get-page-text` | `cursor?` | Visible text, budgeted, untrusted-content fenced |
| `click` | `ref`, unique exact `name`, or `x,y`, `button?`, `count?`, `modifiers?` | Actionability wait, trusted input, returns delta |
| `drag` | `ref`, `to` | Drag between visible controls in the same tab |
| `dialog` | `action` | Explicitly accept or dismiss an alert or confirmation |
| `table` | `index?`, `csv?` | Visible HTML table, one-based, up to 500 rows and 100 columns |
| `download-text` | `ref` | Public same-origin text attachment, no redirects or cookies, up to 64 KiB in memory |
| `hover` | `ref` or `x,y` | |
| `type` | `text`, `ref?` | Types at focus or into ref (replace unless `append`) |
| `form-input` | `ref`, `value` (string, number, boolean, or array for multi-select) | Sets field, select or checkbox |
| `key` | `keys` (e.g. `Enter`, `ctrl+a`, `Tab Tab`), `repeat?` | |
| `scroll` | `direction`, `amount?`, `ref?` | |
| `scroll-to` | `ref` | |
| `wait-for` | one of `text`, `ref`, `url`, `idle`; `timeout?` (ms, max 30000) | |
| `screenshot` | `ref?`, `full?`, `path?` | Writes a PNG file and returns its path; secrets masked |
| `batch` | `steps:[{method, params}]` (max 50) | Sequential, stops at first failure, reports skipped |
| `handoff` | `reason`, `message?` | Shows the takeover card and waits for Resume or Cancel |
| `methods` | — | Registry with JSON Schemas |

## Session rules

- Sessions outlive connections, because every CLI command is a new process. `hello` carries `session` (default `"default"`; CLI `--session` or `BREEZER_SESSION`). The engine keys sessions by (program id, session name). A new connection from the same program with the same name reattaches to the existing session: same tabs, current tab and refs. The bridge returns a random token for later hello messages. The CLI scopes its private token file to the socket, launching parent PID and session name. Intermediaries require the token. With a helper the engine also checks the executable and parent. Without the helper an unknown client with the same token can resume the session. These checks do not isolate programs that can read the same user's files.
- A session ends on `close-session`, after 15 minutes without a call, on Stop, on revocation, or when either switch turns off. An "Allow once" grant lasts for one session; a new session asks again.
- Several connections may share a session; calls on one session run one at a time in arrival order.
- Disconnect of a connection does not end its session; pending calls from that connection are abandoned.
- On normal stdin closure, MCP ends a session it created. Cleanup sends `resumeOnly: true` in hello with the original token. A stale token cannot open a consent window or close a replacement session. A single shell command leaves its session open for later calls.
- Owned tabs live in a temporary folder under **Today** backed by a tab group titled with the program name. At session end, only agent-created tabs still in the original window and group are closed. Tabs the person shared, moved out, pinned, or dragged into the group are preserved. The page overlay shows "<Program> is controlling this tab" with Stop. The tab strip group and the overlay are both ownership signals.
- Before dispatching input to a background tab the engine enables `Emulation.setFocusEmulationEnabled`.
- Stop (overlay, Escape in an owned tab, group menu, Settings) ends the session: pending input is abandoned, later calls get `stopped`.
- Refs: a per-document element→number map; numbers never reused. After a re-render a stale ref fails with `stale_ref`; the next read may suggest a replacement only when role, name, value and href match uniquely under the same parent.
- Sensitive fields (existing `sensitive()` rule) are omitted from reads, masked in screenshots, and any action on them returns `needs_human`.
