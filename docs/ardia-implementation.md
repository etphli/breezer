# Breezer 1.4.1 desktop implementation record

This is the desktop source and test report for the **1.4.1** release plan. No candidate has shipped. The [comparison and 146-release ledger](ardia-gap-audit.md) describe the original baseline. A row here describes the part implemented in this checkout and the remaining acceptance work. Even rows with browser tests require a built Breezer candidate before release.

## Where to try the changes

- **Sidebar → Organize tabs** contains the switcher, saved splits, favorite folders, pin visibility, tab appearance, Peek preferences on supported builds, plugin links, Tidy, sorting, selective cleanup and undo. A saved tab’s context menu has further actions. If the Organize button is hidden, right-click the active space or focus it and press Shift+F10 to reach Organize tabs.
- **Settings → General** has source browser presets, import, folder sharing, local preferences and problem reports. **Appearance** has the gradient editor.
- **Settings → Browser tools** includes link rules, gestures, reminders, shortcut lookup, workflow recording, sidebar placement when available and the native CPU monitor when supported. **Privacy** contains filtering and the browser control switch.
- **New Tab → Command bar settings** enables commands. Right-click a supported page for reading, capture, translation or site controls. Use GitHub’s pull request list for PR folders.

With sidebar focus, Alt+Shift+P opens the profile picker. Alt+Shift+1–9 selects an unlocked profile and Alt+Shift+[ or ] cycles through them. Tap Alt+Shift+J or K to switch tabs, or hold to see the switcher. Assigned extension shortcuts take priority. Press F4 on a closed folder to search it.

Shift-drag an ordinary tab onto the active tab to pair them. Double-click the divider for equal panes or Shift+double-click to swap. Alt-drag a favorite into Today to open a copy of its current address.

Automatic page access starts off. Denying a reading request keeps the action available for the current document. Browser permissions can be shared across features. Turning off a feature stops its own activity. Revoke the underlying site grant in browser settings to remove it for all features.

## Queue coverage

The plan includes 62 desktop audit items and four prior requests for chat model memory, Linux downloads, interface polish and Mac update checks. The mobile-only items `ardia-39` and `ardia-61` are unscheduled. The links below point to implementation files or, for missing work, the relevant baseline. Work described as a fixture uses disposable data and can simulate native APIs.

| Queue ID | Source work in this checkout | Remaining work or verification |
|---|---|---|
| ardia-01 | [Profile chooser](../features/ai/extension/profile-chooser.js), numbered selection and cycling from the sidebar and New Tab commands. A newer selection supersedes pending loads in the source profile | Test rapid switching and native launch. Full-context swipes and profile unloading remain open |
| ardia-02 | No new isolation boundary. [Spaces](../features/ai/extension/workspace-store.js) still share profile storage | Bind per-tab partitions before first navigation and preserve them across moves and restart |
| ardia-03 | [Focus or move a live pin](../features/ai/extension/live-pins.js) across regular windows in one profile. Chrome retained form state and audio | Moves exclude split, grouped or discarded tabs and the last tab in a window. Cross-profile sharing is absent |
| ardia-04 | [Collapse pins](../features/ai/extension/workspace.js) per space and organize [favorite folders](../features/ai/extension/favorite-folders.js) on this device without changing numbered slots | Arbitrary nesting and folder membership sync |
| ardia-05 | [PR folders](../features/ai/extension/pr-folders.js) with repository exclusions, opt-in visible-list refresh and manual or linked dependency ordering | One visible GitHub list at a time. Live account and dependency markup verification |
| ardia-06 | [Countdowns](../features/ai/extension/meeting-calendar.js), local ICS input, bounded daily and multi-day weekly series, exclusions and an all-day agenda | Edited recurring instances, unbounded series and connected calendars |
| ardia-07 | [Tidy, sorting and deduplication](../features/ai/extension/workspace-organization.js) | Custom and live duplicate pins are intentionally retained |
| ardia-08 | [Selective cleanup](../features/ai/extension/workspace-organization.js), age filter and retry for confirmed closures without duplicating manually reopened pages | Ten batches per window in this session. Native before-unload dialogs and late closure timing |
| ardia-09 | [Undo and redo](../features/ai/extension/sidebar-history.js) for saved node changes | In-memory limit of 32 edits. Large folder deletion and stale edits can invalidate history |
| ardia-10 | [Manual sleep](../features/ai/extension/workspace-organization.js) and [tests of inherited lazy session restore](../tests/restore_tabs_test.py) for hidden tabs, including pins | Measure requests before activation and test unsaved document protection in the candidate |
| ardia-11 | [Extract or keep running](../features/ai/extension/pinned-actions.js) and Alt-drag a copy into Today | Combined tiles and protection against automatic reclamation |
| ardia-12 | [Below-current placement and recent focus](../features/ai/extension/tab-placement.js) | Native shortcut and back-button behavior. New choices are device-local |
| ardia-13 | [Recent or strip-order switcher](../features/ai/extension/tab-switcher.js) with cards, list, tap and hold, direct switching and split grouping | Sidebar focus required for tap and hold. Cards show metadata |
| ardia-14 | [Save and reopen split pairs](../features/ai/extension/split-pairs.js), Shift-drag to pair, focus, stack, swap, equalize and exit. [Divider gestures](../script/apply_breezer_workspace.py) use Chromium’s native resize delegate | Live native checks, edge docking, combined tile and cross-profile drops |
| ardia-15 | [Compact windows](../features/ai/extension/link-actions.js) return a live tab to its original position when possible. Up to 64 session-only return records | System link handling, child window policy and extension popups |
| ardia-16 | [Ordered link rules](../features/ai/extension/link-routing.js) with a tester and explicit routing to a unique named tab group in the current window | Source-app detection, system-wide dispatch and full profile targets |
| ardia-17 | [Peek for pins](../features/ai/extension/peek-options.js) including closed folders, favorites first. Alt+Shift+Enter promotes the preview through its native Expand button | Verify keyboard routing. 64 sources per window. General link modifiers and pinch gestures remain open |
| ardia-18 | [Command bar](../features/ai/extension/command-bar.js) with tab, folder, layout, numbered profile, approved plugin link, extension and split actions | Native third-party popup and command checks |
| ardia-19 | [Keyword searches](../features/ai/extension/command-bar-model.js), fixed and templated URLs, opt-in Wikipedia suggestions | Other endpoints and cross-device verification |
| ardia-20 | [Site controls](../features/ai/extension/site-controls.js) with clean copy, share, find and settings | Web Share availability, toolbar pinning and direct third-party popup actions |
| ardia-21 | [Right-hand sidebar](../features/ai/extension/browser-settings.js) and native edge inset correction | Actual window resize and auto-hide behavior, toolbar and bookmark variants |
| ardia-22 | [Nine appearance presets](../features/ai/extension/sidebar-appearance.js), three stops, four textures and spacing | Local only. Whole-window rendering, native glass and scaling need verification |
| ardia-23 | [Tile indicators](../features/ai/extension/tab-indicators.js) for audio, mute, unread and PiP, plus an [offscreen active-tab marker](../features/ai/extension/active-tab-marker.js) | PiP depends on the video controls panel. Unread counts use title heuristics |
| ardia-24 | [Mouse bindings](../features/ai/extension/mouse-gestures.js) and [shortcut lookup](../features/ai/extension/shortcut-guide.js) | Site reload after enable. OS and third-party remaps are outside conflict detection |
| ardia-25 | [Reader, hiding and adaptive darkening](../features/ai/extension/reading-tools-content.js) | Reader keeps headings, lists, emphasis and web links, omits media and limits text to 200,000 characters. Selectors can become stale. Native permission prompt acceptance remains unverified |
| ardia-26 | [On-device translation](../features/ai/extension/translation-content.js) with installed models, visible text first, dynamic sections and reversible exact-host exclusions | Simulated models. Apple Translation integration and real language quality |
| ardia-27 | [Page, region, element and full capture](../features/ai/extension/page-capture.js) with preview, copy, save PNG and native sharing where available | Large images may be scaled or rejected. Verify system clipboard and share sheet |
| ardia-28 | [Four-scene offline game](../features/offline-retry/field-guide.ts) and retry | Native recovery after reconnect and localization |
| ardia-29 | No WebKit tab host | Engine selection, separate stores, consented session handoff and protected playback |
| ardia-30 | [Media actions](../features/ai/extension/media-tools.js) target Chromium | WebKit autofill, notifications, blocking, PiP, printing, uploads and inspection |
| ardia-31 | [Existing WebAuthn routes](passkeys.md) retained | Apple approval, signing entitlements and hardware verification |
| ardia-32 | [Per-origin automatic PiP](../features/ai/extension/media-tools.js) while video controls are open | Desktop focus changes, permission expiry and cross-origin frames |
| ardia-33 | [Select a player](../features/ai/extension/media-tools.js), inspect remaining time, play, seek, adjust volume and mute | Same-document players only. Cross-profile mixing, calls and embedded Spotify |
| ardia-34 | [Eight browser setup presets](../features/ai/extension/browser-setup.js) with change review | Native preference verification. First-run opening policy preserved |
| ardia-35 | [Import Chromium JSON, HTML bookmarks and Safari XML or binary plists](../features/ai/extension/browser-import.js) including Reading List | Flattened paths and no direct browser session transfer |
| ardia-36 | [Manual vault transfer](../features/sync/folder-provider/README.md) for the disposable provider and synced search preferences | No production folder sync. Native encryption, recovery, device and extension state acceptance remain open |
| ardia-37 | [Connected folder files](../features/ai/extension/shared-folder.js) with visible-page change checks and reviewed incremental merge both ways | Conflict detection uses local file handles. Test live iCloud collaboration and native sheets |
| ardia-38 | [Existing stable updater](updating.md) preserved | Signed channels, notarization, delta and distribution work across platforms |
| ardia-40 | [Local JSON settings and themes](../features/ai/extension/file-preferences.js) with preview, read-only watching while open and theme rollback | Limited supported values. No executable event hooks |
| ardia-41 | [Declarative plugins](../features/ai/extension/sidebar-plugins.js) with approved links in sidebar and command bar | HTTPS links only. No general native plugin host or executable helpers |
| ardia-42 | [Browser control off switch](../features/ai/extension/background.js) and workflow cancellation | External pairing, process lookup, app control and broader command APIs |
| ardia-43 | [Domain block lists](../features/ai/extension/filter-lists.js) with explicit grants, counts and reviewed local subscription refresh | File selection required. No automatic remote fetches or extension-specific grants |
| ardia-44 | [Local report](../features/ai/extension/report-problem.js) with optional diagnostics, two-second responsiveness sample, short silent recording and export | No upload or automatic recording redaction. Native chooser, crash history and performance traces remain unverified |
| ardia-45 | [History paging](../features/ai/extension/history-view.js), recently closed tabs and reviewed Google Takeout history including older visits | Imported archive is separate from native history. 16 MiB per file, 100,000 saved visits and whole-archive removal |
| ardia-46 | [Checksummed daily recovery](../features/ai/extension/workspace-recovery.js) under the workspace lock | Saved workspace only. One daily slot and one damaged copy up to 1 MiB each. No native session-file recovery |
| ardia-47 | [Optional background CPU warnings](../features/ai/extension/tab-cost.js), keep, sleep and disable | Native process attribution and overhead. Samples 32 eligible tabs per batch and excludes shared renderers |
| ardia-48 | [Closed-folder search](../features/ai/extension/folder-preview.js) with recency and keyboard control. Optional center drops create favorite folders, edge drops reorder | Native tab group search and cross-device folder metadata |
| ardia-49 | [Delayed preview, URL paths and context menu](../features/ai/extension/folder-preview.js) with keyboard actions and [optional hostname](../features/ai/extension/tab-indicators.js) | Native hover cards and live browser focus behavior |
| ardia-50 | [Row and tile options](../features/ai/extension/tab-indicators.js), including optional home reload on double-click and hiding the Organize button | Native horizontal tab menu controls |
| ardia-51 | [Localhost stripes](../features/ai/extension/tab-indicators.js), per-origin toggle and [Network shortcut](../features/workspace/native/chrome/browser/extensions/api/breezer_private/network_panel_api.cc) via Alt+Shift+N | Existing DevTools sessions focus without changing panels. Verify in a native build |
| ardia-52 | [Command ranking and layout actions](../features/ai/extension/command-bar.js) | Full shortcut precedence and native search integration |
| ardia-53 | [Clean links](../features/ai/extension/link-actions.js) on copy and share. Signed URLs are preserved. The built-in tools use local feedback and request no notification permission | Native website notification icon traffic remains unverified |
| ardia-54 | [Portable imports](../features/ai/extension/browser-import.js) preserve order and skip duplicate links across Chromium, HTML and Safari exports | Automatic browser discovery, icon, extension and theme reconciliation |
| ardia-55 | [Accessible video controls](../features/ai/extension/media-tools.js) with keyboard seek and focus return | Native PiP resize, window focus and independent playhead tests |
| ardia-56 | [Temporary meeting groups](../features/ai/extension/meeting-calendar.js) and guarded dissolution | Native group pin state verification |
| ardia-57 | [Downloads panel](../features/ai/extension/workspace-chrome.js) with speed, reveal archive, copy and open folder | External extraction discovery and native drag-out |
| ardia-58 | [Local workflow](../features/ai/extension/tab-workflow.js) records up to 50 public reading addresses with confirmed replay and CSV | Restricted to supported reference sites. No form recording, data extraction or screenshot automation |
| ardia-59 | [Plugin rollback](../features/ai/extension/sidebar-plugins.js), stale consent and safe disable | No general native plugin process or executable session restoration |
| ardia-60 | [Diagnostic consent](../features/ai/extension/report-problem.js), opt-out, expiring drafts and coarse window and keyboard focus | Native focus and trace verification. No telemetry added |
| ardia-62 | [HTTP cache ceiling and PDF opener](../script/breezer_platform_cache.py) plus tab cache cleanup | Verify actual cache sizes, PDF navigation, spellcheck repair and platform integration |
| ardia-63 | [Source release ledger](ardia-gap-audit.md) and [combined extension test](../tests/ai/workspace-tools-integration.test.mjs) | Candidate checks against all 146 releases are outstanding |
| ardia-64 | [Model benchmark](../script/benchmark_workspace.mjs), [command refresh checks](../tests/ai/command-bar-refresh.test.mjs) and [membership comparison](../script/verify_workspace_members_efficiency.mjs) | Repeat the [whole-browser protocol](browser-benchmark.md) on a built candidate against the latest release |

## Performance evidence

Seven paired local runs of the synthetic sidebar benchmark against commit `370588d34` gave a median of 0.17589 ms before and 0.13752 ms after for the 1,000-tab model, about 22% less time. Startup plus a 300-event burst in the command bar test required two full queries and two workspace reads, down from 301 of each. Disabled and hidden command bars did no index reads. Membership-only updates avoided reading or serializing the saved workspace. The comparison checked 120 sequential operations and 96 overlapping operations in 24 cases, including a separate check for each new daily snapshot.

These measurements cover individual components. They do not establish changes to browser startup, navigation, physical memory or battery life.

## Verification on 17 December 2026

The combined extension, sync and benchmark suite passed 1,665 tests with zero failures. Eight checks were skipped across Windows, the native launcher, live LibreTranslate and a machine-specific benchmark report. The browser tests use disposable Chromium profiles. Some tests substitute the private Breezer bridge, system pickers, permission prompts or model APIs.

```sh
PLAYWRIGHT_BROWSERS_PATH="$PWD/build/pw-browsers" node --test --test-concurrency=3 \
  tests/ai/*.test.mjs tests/sync.test.mjs tests/sync/*test.mjs tests/benchmark-*.test.mjs
```

All 110 extension scripts passed syntax and relative import checks. The 15 Python resource and native source tests and 15 scrollbar callback checks passed. The pinned Chromium 156.0.8078.47 overlay checks passed for 52 workspace targets, 15 extension source files and 12 offline retry targets.

Follow-up checks covered rapid profile selection in the source, opening Settings tools without granting extra access, and narrow-window navigation in the patch notes. The website passed all 21 tests under Node 24. It describes a desktop preview and keeps the 1.4.1 download on hold pending artifact verification.

The manifest and browser version are set to 1.4.1. The [patch notes](../features/ai/extension/whats-new.html#patch-141) share the 1.4.0 seen key. The [native build](building-breezer.md) preflight stopped at Xcode first-run setup and Apple license acceptance. No native candidate was compiled, installed or published. Release acceptance still requires the unfinished work above, a compiled candidate, checks against the release ledger and whole-browser measurements.
