# Breezer AI sidebar

On macOS and Windows, choose **Install Breezer AI** during setup or later in **Settings → Assistant**. **Continue without AI** and **Skip setup** leave a new profile with regular web search, and shortcuts. You can install offline. Breezer does not fetch models, provider tools or credentials.

After an install, setup shows **Connect your account** and **Settings → Assistant** shows **Your account**. Both say that requests count towards your own plan's limits, then look for Codex and Claude Code. The check asks each tool for its version, account and models and sends no prompt. A missing tool gets its official install command and a sign-in command to paste into Terminal or PowerShell; a signed-out one gets the sign-in command. **Check again** repeats the check.

[Setup choice](evidence/optional-ai/optional-ai.png) · [Account step](evidence/desktop-1.4.1/setup-account.jpg) · [Settings](evidence/optional-ai/optional-ai-settings.png) · [Search without AI](evidence/optional-ai/optional-ai-search.png)

Once installed, press **Command K** on macOS or **Ctrl+Shift+K** on Windows to open or close the native side panel on a web page. The page chip above the composer shows the current tab. With that chip enabled, sending a message includes the page's text, visible interactive elements, and a screenshot.

Choose the model at the bottom of the composer. Its menu lists models returned by the installed, signed-in Codex and Claude CLIs. GPT-6.1 Sol is the default when Codex reports it. Claude uses its own catalog and authentication. Missing CLIs, signed-out accounts, and unavailable models are shown explicitly. Use Refresh after installing or signing in from Terminal.

Expand **Model options** inside the model menu to choose the selected model's reasoning effort and Codex speed. Reasoning starts at High when supported, otherwise the reported default. Default lets the CLI choose when it does not report a default level. Models without adjustable effort show a disabled Default menu. Breezer remembers your choice separately for each provider and model.

Codex also has a Standard / Fast menu. Standard is the initial setting. Fast uses more of your Codex allowance and is enabled only when the model advertises a Fast service tier and the installed CLI passes a local request check. Account eligibility and capacity are checked by Codex when you send; a failed Fast request offers Standard as the retry option. Claude has no speed menu. Model, reasoning, and speed controls are locked during a reply.

The profile button edits your name and personal context. These are saved in this browser and included with messages to the chosen provider. Full-page chats, including every New Tab question, are saved in this browser for seven days after their last message, so they reopen after their tab closes or Breezer restarts. Sidebar chats are kept for the window's session, and are saved the same way while **Recent conversations** is on. Chats are never synced, and private windows save nothing. **Clear** beside Recent chats, or **Settings → Assistant → Saved chats**, erases saved chats and starts open ones over. Saved chats share a 5 MB limit: large files and images are dropped before text, and the oldest chats are removed first.

Submitted read-only replies keep running if you close the sidebar or switch tabs or windows. Reopen the sidebar in the original window to see the reply or press **Stop** while it is still running. Page questions use the original page. Browser control stops when you close the sidebar or move away from the controlled tab or window.

Hover or tab to a sent prompt and use its copy icon to reuse the text. Markdown tables in responses keep their rows and columns. Scroll inside a table when it is wider than the sidebar.

Enter sends and Shift+Enter adds a line. The hint beside the page chip says what the next message shares: the page and a screenshot, the page with browser control, nothing, or that the current tab is not a web page. When no model is connected or the tab has no web page, the empty conversation says so and offers the next step. A reply that fails, or is stopped before any text arrives, shows the reason in place with **Edit and resend**. That button only puts the original message back in the composer; it never sends by itself, and browser control stays off until you turn it on again.

## Installation and setup integration

Setup's `ai` step in `first-run.html` calls `installAssistant` from `assistant-component.js` with its own progress. Settings uses `mountInstaller` with a size label marked `data-package-size`, an install button and a live status element. Disable navigation during a pending install, offer cancellation until the storage write starts and wait for the success callback before showing assistant tips. Skipping needs no helper call. Read `assistantState` for visibility and use `readyAssistant` before opening a panel connection. Link to `workspace.html#/settings/assistant` for later installation or repair.

The worker stores the verified package in one profile-local write under `breezer.assistant.component.v1`. A null record keeps the profile off even when an old preference remains. Only profiles without a record can migrate from assistant-specific history or preferences. Setup completion and release notes never qualify. Upgrades replace an installed payload from the matching application bundle. Failed verification leaves the old record intact for rollback. Chat expiry and clearing remain available during repair.

Desktop preparation pins the UTF-8 byte count and SHA-256 of eight first-party modules in the extension. Packaging replaces the loose files with a compressed archive inside the trusted application. The native host compares the installed bytes with that archive before loading application-owned code in memory. The unpackaged development tree uses loose sources. The shared Node runtime still serves Organato and the macOS updater.

The staged macOS host scripts and extension resources measured 3,950,800 bytes including the 29,042-byte archive, down from 3,983,643 at `93ddf5e33`. This excludes compiled code and installer compression. The package is 79,010 bytes unpacked. Chromium reported 80,918 bytes of local extension storage for an installed record and 34 bytes when off. The shared arm64 Node executable measured 122,545,856 bytes in both configurations. No provider CLI or model ships in either.

## File review

Use **Attach files**, drop files onto the composer, or paste an image into the message box. Attach up to four files, remove any chip before sending, and add a question or send files alone for a review. Text, source code, Markdown, CSV and other UTF-8 text formats are supported, along with PNG, JPEG and WebP images. Export PDF and Word files as text first.

Text files are limited to 24,000 characters and 96 KB each. Images have a 512 KB attachment limit, and Breezer resizes larger pasted images when possible. The recent conversation plus draft can contain at most 2 MB of attachment content. Oversized, unreadable and unsupported files show an error without discarding accepted files. Files are never silently truncated.

File contents are sent to the selected provider only when you send, independently of the page chip. Recent messages include their attachments for follow-up questions. Sent files are kept with their messages, within the saved-chat size limit. New conversation starts without them; Edit and resend restores a failed message's files. Attaching a file grants no filesystem or browser-control access.

## Research across selected tabs

Choose **Sources** to select up to six HTTP(S) pages in this window for a comparison, summary or synthesis. The source chips show what the next message shares. Research sends text only, with labeled source references, truncation and individual errors. It does not share screenshots or authorize browser actions. Use **Clear all** inside the picker to return to the ordinary current-page mode or enable Browser control.

See [Selected-tab research](ai-research.md) for the native document-read boundary, cancellation rules and verification limits.

## Browser stats and theme design

Ask a question like “Show me a list of my open tabs” or “How much RAM is Breezer using?” The composer shows **Browser stats** before you send. You can also open **Browser tools** beside **Attach files** and choose **Ask about tabs and memory**. The reply shows measured tab counts for this window and all regular windows in this profile, Breezer's memory footprint, and available system RAM. The model can explain the same sample using tab titles from this window and available renderer measurements. Shared renderer memory is shown once per process, so it may be associated with multiple tabs. Missing values are marked unavailable. The request shares no page content or screenshots.

Try “Make my browser dark purple,” or choose **Design a theme** in **Browser tools**. Paste a picture and ask Breezer to build a palette from it, use it as the New Tab background, or do both. The reply includes a live proposal when the model creates one. **Apply theme** changes the browser color and appearance mode and saves any picture or artwork to New Tab. Original artwork can use HTML, SVG, and CSS animation and respects your reduced-motion setting. Choose a Breezer theme in **Appearance** first if you use a theme from Chromium or an extension. Choose **Restore previous look** on the proposal or in **Browser tools** to restore the look you had before applying an AI theme.

## Browser control

Turn on Browser control before asking Breezer to act. The assistant can inspect the page, click visible elements, type into ordinary fields, scroll, press navigation keys, and navigate the controlled tab. While it works, a flowing blue wave frames the page, a Breezer pointer moves to each element before it is clicked or typed into, and a Stop button stays visible. Stop in the sidebar, Stop on the page, or Escape ends the reply.

The switch is consent for the tab it was turned on in. It stays on across follow-up messages in that tab, so "now click Save" works after an earlier step. It turns off when you turn it off, press Stop or Escape, start a new conversation, switch to another tab, or when control fails. With the switch off, the assistant is told it has read-only access and asks you to turn the switch on rather than attempting an action.

Control is limited to one active tab in one browser window. Switching tabs or Breezer windows, closing the panel, or losing the debugger connection stops it. Moving focus to another app does not: input is delivered only to the controlled tab, so you can watch from elsewhere.

Browser control is not screen or computer control. Breezer cannot see or operate the desktop, other apps, other tabs, browser settings, or file dialogs; requests for those are declined. Its only transport is the Chromium debugger attached to the one controlled tab. Browser control cannot execute arbitrary JavaScript, shell commands, or operating system actions. It does not type into password, payment, token, or one-time-code fields. New tabs, general embedded-frame control and closed shadow roots are outside the action scope. The Google Docs editor has a narrow same-origin input-frame exception described below.

An opted-in control task can follow links across HTTP and HTTPS sites in that tab. The debugger connection ends with the task. If it moved to a different site, reopen the sidebar with Command K before asking a new page question so Chromium can grant access to that site.

Normal page questions use Chromium's `activeTab` permission granted by explicitly opening the assistant or sending a message with page context. Automatic tab changes do not grant access. Internal browser pages and private browsing are excluded. Password and recognisable secret fields are omitted from text context and covered during screenshot capture. The rest of the visible page is sent to the selected provider when page context is enabled.

## Google Docs editor input

On HTTPS Google Docs document edit pages, a recognized canvas editor appears as **Document editor** in control snapshots. The assistant types at the current caret or selection. If the editor needs focus, the assistant can click a visible document page or ask you to place the cursor. Shift with an arrow, Home or End can extend the selection for follow-up editing. Ordinary field typing still replaces the chosen field.

The editor input is bound to the exact document URL, visible editor, same-origin text-input frame, frame document and focused editable element. Changed focus, navigation, stale targets and recognizable secret fields refuse further input. Take a fresh snapshot after the editor changes. A new request can continue at the existing selection while the document stays focused. Escape inside the input frame also stops control. Screenshot capture covers embedded frames, and research extracts only top-document text.

This path is verified against a synthetic Docs-shaped canvas, hit layer and off-screen same-origin contenteditable frame using real Chromium input. It has **not** been accepted against an authenticated disposable Google Doc or a compiled Breezer app. See [diagnosis and acceptance limits](ai-docs-control.md).

## Implementation

All Breezer additions live outside the imported upstream snapshots:

- `features/ai/extension/` contains the built-in extension, native-panel UI, worker, and bounded browser tools. Production UI has no third-party JavaScript dependencies.
- `features/ai/host/` contains the length-prefixed native-messaging host and provider adapters. It launches only discovered Codex or Claude executables, with arguments passed directly to child processes.
- `features/ai/integration/` fixes the extension identity and exact native-host origin. The host is resolved inside the application bundle, so moving Breezer does not leave a stale registration path.
- `script/apply_breezer_ai.py` applies the component resources, native Command K binding, and bundled host lookup to prepared Chromium after upstream patches and Breezer branding.
- `script/package_breezer_ai.py` packages the host and a checksum-verified Node runtime before app signing. `features/ai/runtime.lock.json` pins the runtime archives; the bundle includes Node's licence.

There is no privileged localhost service. Chromium communicates with the helper through a private stdio pipe restricted to the built-in extension origin. Page content and provider output are treated as untrusted data. Provider credentials stay with their CLIs and are never exposed to web pages or the sidebar.

Codex uses its app-server protocol in an isolated configuration with only its authentication file reused. Before inference, a credential-free loopback probe verifies the actual model tool registry contains exactly the permitted Breezer tools. An unexpected tool disables the turn. This temporary probe only receives a synthetic inference request; it cannot perform browser or system actions. Claude runs with built-in tools, hooks, plugins, external MCP servers, and Chrome integration disabled. Its structured response requests a browser action, waits for the extension's result, and continues the turn.

Codex reasoning maps to `turn/start.effort`; speed maps to `turn/start.serviceTier`, using the model's advertised Fast tier ID or explicit `default` for Standard. Only Fast enables the CLI's `fast_mode` feature. The isolation probe uses the same effort and tier as the real turn and checks their outgoing request values as well as the tool registry. It accounts for the CLI's reported effort mapping: GPT-6.1 Sol currently serializes Ultra as `xhigh`. Browser-only restrictions still apply at every effort level. Claude reasoning maps to its `--effort` argument; no Codex speed setting is passed to Claude.

The adapters were exercised with Codex CLI 0.163.0 and Claude Code 2.1.309. Future CLI changes can make a provider unavailable until its protocol or isolation options are updated. Codex currently reuses auth-file login; a keychain-only installation may need a normal `codex login` before the isolated helper can authenticate.

## Checks

Run the host and browser-policy tests without an account or browser:

```sh
node --test tests/ai/*.test.mjs
python3 tests/ai/overlay_test.py
python3 script/check_ai_packaging.py
```

Check the patch against real pinned Chromium sources plus both Helium patch series:

```sh
python3 script/check_ai_overlay.py
```

Pass `--offline` to reuse downloaded fixtures. Pass `--grit-directory path/to/chromium/tools/grit` to additionally build the real resource PAK and generated C++ resource map.

Run the shipped UI and browser actions in Chromium:

```sh
npm ci --prefix tests/ai
npx --prefix tests/ai playwright install --with-deps chromium
node tests/ai/panel-browser.mjs
node tests/ai/browser-page.mjs
node tests/ai/docs-editor-browser.mjs
```

The browser checks use Chrome on macOS and Playwright Chromium elsewhere. Set `BREEZER_TEST_BROWSER` for another executable. Screenshots are saved to `/tmp/breezer-ai-evidence`, or `BREEZER_AI_EVIDENCE` when set. These tests render the real sidebar and drive real trusted browser input, while supplying a deterministic extension-API fixture. They do not represent a compiled Breezer app.

Read-only discovery through actual native-messaging frames:

```sh
node tests/ai/host-discovery.mjs
```

Check the installed CLIs' reasoning and speed arguments without paid inference:

```sh
node tests/ai/host-options.mjs
```

This checks Codex's actual outgoing request against a credential-free local server, including Standard, Fast, High, and Ultra when reported. It also checks that Claude accepts its reported effort argument during initialization. It does not verify account eligibility for paid Fast requests.

Optional live checks use the signed-in provider and incur a small inference request. Each supplies only synthetic page data and performs one snapshot round trip:

```sh
node tests/ai/host-live.mjs --run-live codex
node tests/ai/host-live.mjs --run-live claude
```

Add `--control-off` to ask for a click while only read access is granted. The reply must tell the user to turn on Browser control.

An installed-app check drives the real side panel, extension, native host, and provider in a temporary profile against a loopback fixture. It asserts trusted typing, clicking, scrolling, the on-page indicator, and cleanup. `--follow-up` first sends a snapshot-only request, then the action request without touching the switch again:

```sh
node tests/ai/installed-control.mjs --run-live ~/Applications/Breezer.app
node tests/ai/installed-control.mjs --run-live ~/Applications/Breezer.app --follow-up
```

The check identifies the native side panel in the fixture's window and rejects ordinary `panel.html` tabs, regardless of their width. Set `BREEZER_PLAYWRIGHT_MODULE` to an existing Playwright module's absolute path to reuse dependencies without installing them.

The extension is compiled into the app's resources, so this checks the extension as last built and installed. Source browser fixtures do not prove that the installed app contains these changes.

Earlier live host checks passed with GPT-6.1 Sol and Claude Opus 5.5. The frozen request 4 handoff also records an installed-app reproduction: an explicitly enabled first request could type, click, and scroll, but completing that reply silently turned control off, so a follow-up could not act. The handoff records a passing actual-CLI comparison of the old and corrected control-off host instructions. These are prior results, not a new installed-app verification of this patch.

Xcode is available; licence acceptance is no longer a compilation blocker. Main owns the pending native compile and release verification. The corrected consent persistence, wave, pointer, and installed-control target lookup still need validation in the newly compiled app, including the `--follow-up` check. No build, install, or live inference is performed as part of this source-only handoff.

## Visual replies and images

Ask either provider to explain a process in a flow diagram, diagram an exchange
as a sequence, compare figures in a chart, mark a known location on a map, or
group details into expandable cards. Breezer renders these in the sidebar and
full chat. Each chat tab has its own conversation, and each New Tab question
starts a new one. The sidebar provides page sharing and browser control.

Diagrams and charts follow the current Breezer appearance, including custom colors
and light or dark mode. Choose **Expand diagram** to zoom and inspect the flow or
message order. Maps show the coordinates supplied by the assistant and contact
OpenStreetMap when you choose to load them or follow an OpenStreetMap link. A
place name can also open a map search. Choose **View image** to load a linked
HTTPS image, then click the image to enlarge it. Escape closes an expanded preview.

## Web, news and image search

Choose **Tools → Search web, news and images**, or type a request like “Search the
web for Belém Tower's opening hours” or “Show me an image of Belém Tower”. Search
runs inside Breezer without a search API key and works with either chat provider.
The composer marks the request as **Web search** before you send. This mode
shares the current message with the model, which sends public queries to Brave
Search or Wikimedia. The turn has no tab access, attachments, saved
profile instructions, chat history, browser control, or account tools.

Web and news answers can link to numbered results and show source snippets.
Expand the results list to see the other pages found. Some Brave result links
open through Brave's own redirect. Breezer reads snippets in this mode. If
Brave is unavailable, Breezer can show Wikipedia excerpts for background
queries. If broader results are unavailable, **Search the web** opens your
default search engine and **Open in Bing News** opens the news query.
You can still use an optional Brave Search API key under **Settings → Assistant**.

Image search displays Wikimedia Commons thumbnails as the gallery comes into view. Click an image to enlarge it. Each
result links to its file page with attribution and license details. [MediaWiki image API](https://www.mediawiki.org/wiki/API:Imageinfo).

With Browser control enabled, the assistant can still search in the controlled tab.

## Image generation

With a GPT model selected, use **Tools → Create an image** or ask for an image
directly. The local helper sends only the image prompt to the OpenAI Images API.
Click the result to enlarge it or choose **Save image**. The helper uses
`BREEZER_OPENAI_IMAGE_API_KEY` or `OPENAI_API_KEY` from Breezer's environment.
Start Breezer with the variable set in that environment. The API key needs
access to GPT Image 2.5 Flare and API usage is billed through the API account.
The usual Codex and Claude logins continue to handle chat.

## References

- [Codex app-server protocol](https://learn.chatgpt.com/docs/app-server)
- [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Chromium side-panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)
- [Chromium native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
- [Chromium debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)
- [Comet quick-start guide](https://www.perplexity.ai/comet/resources/articles/comet-quick-start-guide), interaction reference for page context and visible control

## Connectors and chat tools

Open **Settings → Assistant → Connectors** to manage Organato or connect RecallOS. On macOS, enter the RecallOS hub address, domain ID and token for a non-admin client that can read one domain and has write policy None. Breezer checks the grant and saves the connection in Keychain.

In chat, open **Profile → RecallOS profile → Preview RecallOS profile**. Review the excerpt and choose **Attach to next message**. Send shares that excerpt with the selected provider. The question and its reply stay visible in this chat and are left out of future requests. To retry or share the excerpt again, preview and attach it again. **Cancel retry** clears the draft and its files. The preview expires after ten minutes. Disconnecting invalidates outstanding previews.

Ordinary Codex and Claude chats can calculate arithmetic and look up the current time in a named time zone. Both providers receive the bundled unslop writing skill with every chat.

## Adaptive replies

Breezer chooses how to present each answer. It can size headings and colour titles, charts and diagrams with a palette that adapts to light and dark mode. A schedule can appear as a timeline with expandable details. For quantities that scale together, such as ingredients per serving, a slider recalculates the displayed amounts inside the reply. Comparisons can use tables or charts, and simple questions can use plain text.
