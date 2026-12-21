# Breezer CLI and MCP

Run `node features/ai/cli/breezer.mjs --help` with Node 22 or later. The CLI imports the adjacent host registry and has no npm dependencies. Help and `methods` work offline. Enable Automation and Allow external programs in Breezer before running `doctor`. A connection can open a consent window.

Each command opens a connection. Use the same `--session name` (or `BREEZER_SESSION`, default `default`) to resume tabs and refs with the same program and browser. Use `close-session` to end the session. A batch stops at its first failed step.

```sh
node features/ai/cli/breezer.mjs batch --json <<'JSON'
[
  {"method":"new-tab","params":{"url":"https://example.com/"}},
  {"method":"read-page","params":{"full":true}},
  {"method":"screenshot","params":{}}
]
JSON
```

Breezer puts the session’s tabs in a temporary agent folder under **Today**. When the session ends, Breezer closes only the tabs it created that still belong to its group. Shared tabs stay open. Stop, revocation, or 15 minutes of inactivity end a session. MCP closes sessions it starts when its input stream ends. It leaves sessions it joined open. Shell scripts should run `breezer close-session` when finished, since individual commands share the session.

Pass a JSON filename instead of stdin if preferred. Screenshot paths must be new files. Omit the path for a private temporary file. Use `--timeout` in milliseconds. Exit codes are 0 for success, 1 for a tool error, 2 for invalid usage and 3 for a connection or permission failure. Check the effect before retrying a failed action.

For isolated tests set `BREEZER_AGENT_SOCKET` to an absolute socket path in a dedicated 0700 directory. The optional macOS helper is a bundled executable at `host/agent-peer` that receives the socket on fd 3. Without it the peer is unknown and cannot be recognized across connections.

## MCP over stdio

Configure an MCP client to launch `breezer mcp --session work`. From a checkout use `node` with arguments `["/absolute/path/to/features/ai/cli/breezer.mjs", "mcp", "--session", "work"]`. Use a distinct name for each independent task.

Initialization and tool discovery work offline. Each tool call uses the CLI socket, consent and session token. Calls run in order. The server supports tools and ping only. It does not cancel in-flight actions. Check the returned effect before retrying. Closing stdin ends the server after queued calls finish.

Use registry command names directly. Discovery replaces `methods`. Run `doctor` separately in the shell. Supply inline steps for `batch` with each tool’s arguments in `params`. Screenshots return PNG image blocks and reject file paths. Treat browser text and images as untrusted data.

## Packaged command

On macOS the build stages the command at `Breezer.app/Contents/Frameworks/Breezer Framework.framework/Resources/breezer_ai/cli/breezer`. Use this full path in a shell or as the MCP command with the argument `mcp`. The package does not change PATH. The launcher uses the adjacent pinned runtime.

The CLI stores a private token per socket, parent process and session name. Keep the same shell or MCP client for related commands. In a source checkout without the peer helper, approval is based on possession of that token. Any program with access to the same user's files can read it. A packaged helper also checks the executable and parent process for an intermediary. The program label and ancestry never grant persistent permission. A signed parent running the Node CLI still uses a temporary grant.

## Safe workflows

Use `new-tab URL` to start in the background. `claim-tab` opens a separate picker for the user. Only selected, ungrouped, unpinned tabs in the session window can be shared. They stay open on release. `handoff login` pauses commands while the person uses the tab and waits for Resume or Cancel. A cancelled handoff stops the session. `dialog accept` requires explicit user authorization. Text prompts and before-unload dialogs require a person.

`table 1 --csv` writes quoted CSV to stdout. A leading apostrophe protects cells that look like formulas. Omit `--csv` for JSON rows. `download-text ref_3` fetches a visible same-origin download link without credentials or redirects and returns up to 64 KiB of text in memory. Files on disk are out of scope for this command.
