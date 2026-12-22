# Sidebar and themes

Breezer's workspace uses custom tabs on the left, bookmarks across the top, and an assistant on the right. Chromium manages the real tabs, navigation, pinned state, and session restore.

## Windows workspace

The Windows component includes the sidebar, spaces, themes, browser settings, translation, and a new-tab dashboard with shortcuts. Find the dashboard toggle under **New tab** in Settings. The setup guide covers layout, appearance, and data import, followed by a tour and summary.

The bundled assistant, Organato integration, and in-app updater require the macOS helper. Windows setup and settings omit these features.

On Windows, press Ctrl+T to open a tab, Ctrl+W to close it, or Alt+F to open the browser menu. Ctrl+Shift+1 through Ctrl+Shift+4 switches spaces. Ctrl+1 through Ctrl+8 keeps the saved-slot behavior described below.

## Use the sidebar

Click **New tab** or press Command T to create a page. Click a row to switch pages. Close a row with its close button or a middle click. Right-click a row for pin, folder, and move actions. Open **Move to space** to select another space or, for a live tab, move it into a new window. Double-click a saved tab, favorite, or folder to rename it. Drag rows to reorder them.

Swipe horizontally with two fingers over the sidebar, scroll it with a horizontal wheel, or use the space icons at the bottom to switch spaces. Each swipe moves one space. You can swipe again before the previous swipe stops coasting, and vertical scrolling never switches spaces. Right-click the dock or press Shift+F10 on a focused space icon for **New space**. **Edit space** changes its name or icon. Choose **Open space in new window** to view the same saved tabs in a second window with its own live tab. Open **What’s new in Breezer** at the left of the dock for the update history. Control 1 through Control 4 selects the first four spaces on macOS. Favorites appear in every space. To toggle the sidebar, use the two-pane button in the browser toolbar, or at the top of the sidebar when the address is there. The **Space dock** experiment groups the icons at the center of the dock.

The **Address search in the sidebar** experiment adds an editable address above your favorites. Type an address or search and press Enter. Click the field or press Command+L (Ctrl+L on Windows) to edit the full address. Long addresses keep their beginning visible. The sidebar replaces the top bar, so nothing reveals it: not the top edge, a menu, a site prompt or a shortcut. Menus and prompts that normally hang from the top bar open at the top of the window. Command+L opens a hidden or collapsed sidebar and focuses its address. Press Command+K (Ctrl+Shift+K on Windows) for Breezer AI. The toolbar's buttons move into the sidebar. The two-pane, Back, Forward and Reload buttons sit in the top row, beside the window buttons on a Mac, and Breezer AI and Extensions sit beside the address. The two-pane button keeps a sidebar that opens on hover in place, or hides one that is always shown. Shift-click Reload to skip the cache. Drag the empty part of the top row to move the window. On a Mac, the window buttons hide and show with a sidebar that opens on hover. That sidebar stays open while you type in it. Window buttons on the other side of the window from the sidebar get a thin strip above the page. If the sidebar itself cannot run, Breezer goes back to the native tabs and top bar. Turn the setting off to return to your saved top bar setting.

With the custom sidebar, Command 1 through Command 8 on macOS (Control 1 through Control 8 on Windows/Linux) selects saved slots in sidebar order: favorites first, then the current space's pins, including entries inside closed folders. An unopened slot opens only that saved page; an open or discarded tab is reused in the same window. Favorites keep the same slots across spaces and restart, and dragging favorites changes that order. Repeating a shortcut while its page opens does not create more tabs. These are browser commands, so they also work while a web page or sidebar field has focus; ordinary number typing is unaffected.

Command 9 keeps Chromium's last-tab behavior. A numbered slot without a saved entry keeps Chromium's native numbered-tab behavior. Top tabs, private windows and an unavailable custom sidebar use native selection throughout. Custom keyboard assignments still invoke their corresponding browser command. Favorites beyond the first eight remain available by clicking their tiles.

Open **Settings** from the sidebar footer, choose **Settings** from the browser menu, or press Command comma. Settings has a category list on the left and one category at a time on the right, with a **Settings** caption and a heading naming the current category. Categories are General, Appearance, Layout and Spaces, then **Your data** (Passwords, Sync, Privacy), **Breezer AI** (Assistant, New tab and Organato) and **Browser** (Translation, Browser settings, All settings). Each category has its own address, `workspace.html#/settings/<category>` (for example `#/settings/languages`). Back and Forward move between categories without reloading, and `#/settings` opens General. Up and Down arrows move through the list, and Home and End jump to its ends. Narrow windows use a category selector above the page.

**All settings** opens Chromium's own settings page, `chrome://settings/`, in the same tab. Back returns to Breezer's settings. The browser only sends the Settings command (menu, Command comma) to Breezer's page, never a typed or opened `chrome://settings/` address, so the two pages cannot redirect into each other.

The search field at the top of the list (press `/` to reach it) searches every category's headings, setting names, descriptions and keywords, plus the native destinations under Browser settings. Results are grouped by category. Up and Down choose a result, Enter opens it, and Escape clears the search. A Breezer result opens its category, scrolls to the setting, focuses its control and highlights it briefly; the highlight is skipped under Reduce motion. A native result opens beside Settings. The last result always offers **Search browser settings for "…"**, which opens `chrome://settings/?search=…`. With no Breezer match, the page says so and that option is selected.

The full-page settings screen provides:

- Sidebar or top tabs.
- Expanded sidebar, compact icons, or auto-hide with reveal from the left edge.
- Mint, Tide, Dusk, Rose, Pollen, and Graphite themes.
- System, light, or dark appearance.
- Bookmark bar visibility and sidebar width.
- Sidebar font size from 12 to 20 pixels.
- Sidebar folder colors. Choose **Off**, **Light tint**, or **Whole row** under **Layout**. Light tint colors the icon and adds a trace of that color to the whole folder card. Colors are off by default.
- Centered address bar, minimal URL, and loading progress.
- Frameless mode, with separate switches to keep the sidebar and top bar visible. A sidebar that isn’t kept visible slides in as a drawer against the window edge. The top bar switch applies on every page, including New Tab.
- Space names, colors, and order.
- New-tab placement and close-button behavior.

## Horizontal tab groups and folder drops

With top tabs, right-click a tab and choose **Add tab to new group**. Right-click a group header to rename it, choose a stock colour, or use the **Custom colour** controls. The Red, Green and Blue sliders work with the pointer and arrow keys. The hex field accepts any six-digit RGB colour, with or without `#`. **Apply colour** commits the preview. Choosing a stock swatch removes the custom override.

Custom colours are local to the profile. They follow the group into another window, survive session ID relabeling on restore, and use the saved group's identity when it is reopened. Chromium's standard palette ID remains available to sync and other clients; the custom RGB value is not synced. Group text keeps Chromium's contrasting foreground selection for readability.

Right-click or two-finger click a sidebar folder to pick a preset, enter a custom hex color, or reset its color. Picking a color while the display is **Off** switches it to **Light tint**. Choose **Whole row** in Layout for a stronger tint on the folder’s row. **Off** hides saved colors. A collapsed folder shows a few of its page icons and the total tab count. Saved tabs and folders appear below **Today** and ahead of ordinary unpinned tabs. Folder colors, space icons, and the folder color display mode are saved on this device.

Dragging a tab, favorite or saved page over a folder highlights its header and shows **Move into folder**. All but the outer four pixels of the header accept pages; those edges insert before or after the folder. Dropping into a closed folder opens it. Folder drags reorder folders at the root rather than nesting them. Escape or a canceled pointer capture leaves membership unchanged.

The headless workspace browser test covers folder drops, cancellation, persistence and reordering against the real sidebar document. Native group controls and RGB persistence have source-overlay checks and `BreezerTabGroupColorBrowserTest.*` cases staged for `browser_tests`. Native compilation, physical input, colour contrast and restore/reopen acceptance still require the combined app build before release.

## First-run setup

A brand-new profile opens the launch and setup page, `first-run.html`, instead of the release notes. It takes over the blank tab a new profile starts with and becomes a new tab again at the end. `release-notes.js` treats a profile as new when it has no `breezer.releaseNotesSeen`, no `breezer.setup.v1`, no `settings.onboarding.v1`, no `breezerProfile` and no customised `workspace.v1`; it records the current notes version at the same time, so the notes page does not follow. Profiles used before 1.2.0 keep getting the notes page once per minor release. Helium's `chrome://setup` page no longer opens.

**Launch.** `launch.js` draws the wind in one WebGL shader and plays `launch.mp3`, a sound made by `script/compose_launch_music.py`. A press skips ahead, and the sound button mutes it. Without WebGL the sky is a gradient. Reduce motion shows the finished headline with no opening or sound.

On a Mac's first run the opening starts over the desktop. `breezer_launch.cc` holds the first window almost invisible, `breezerPrivate.beginLaunch` returns the shared start time, and a click-through overlay window runs `first-run.html#overlay` on the same clock until `finishLaunch('handoff')` shows the browser. If the page never answers, the window appears after six seconds. Other platforms play the opening inside the window.

**Setup.** The browser hides its toolbar and sidebar while this page is the active tab, so the page fills the window. A sample window beside the copy reflects each choice. The steps are Look, Tabs, Privacy, Import, Breezer AI and Ready. Each choice is saved where Breezer already reads it, one write at a time; a refused write is put back and explained.

- Look, appearance, tab layout and the floating bar go through `breezerPrivate.setAppearance` and bump `appearance.rev`. The sidebar's side is `helium.browser.vertical_right_aligned`, and the address bar uses the same experiment as Settings.
- Privacy has the switches for Breezer services (`helium.services.enabled`) and usage statistics. Leaving that step with Continue records `helium.services.user_consented`. Skipping setup records nothing, so services stay unconnected until **Allow services** is pressed in Settings under Privacy.
- Import buttons open `chrome://settings/importData`, `chrome://password-manager/settings?import=true` and `browser-import.html`. Setup never reports that an import succeeded.
- The name goes into `breezerProfile.name`, keeping any saved context, and is asked only when Breezer AI is installed.

`breezer.setup.v1` stores only `{ step, completed, skipped }`, so a closed page resumes where it stopped. A step saved by the earlier guide starts from the top. **Open Breezer** marks setup complete and hides the Settings import card. **Skip setup** records a skip and leaves the import card in Settings. **Setup guide** in the Settings header reopens the page at any time.

`tests/ai/onboarding-browser.test.mjs` walks the page in headless Chrome, including the desktop opening, Skip, refused writes, a missing bridge and a 390 px layout. Set `BREEZER_ONBOARDING_VIDEO=/some/dir` to record the walkthrough at a human pace; Playwright needs its ffmpeg helper (`npx playwright install ffmpeg` in `tests/ai`). The desktop opening and the hidden toolbar and sidebar need a compiled app with a fresh profile.

## Settings for feature modules

Features add settings through `FEATURE_MOUNTS` in `settings.js`. Each entry names an empty container in `workspace.html` and loads a function called as `mount({ container, api })`. It may be async and may return `{ dispose }`, which runs on `pagehide`. A failed load leaves the container empty and the rest of Settings working. Categories marked `data-optional` (Sync, Languages, Assistant) stay out of the list and search until their container has content. Render a `section.settings-section` with an `h2`, and rows as `.setting-row` (a `.setting-label` with a `small` description, then the control) inside a `div.setting-group`. Search reads the rendered headings, rows, buttons and `data-search-terms`, so no separate index needs updating. Older components that render loose content (Passwords, Privacy, Assistant) are wrapped in one group after they mount.

## Chrome import card

On first visit, a **Bring your browser data to Breezer** card sits at the top of General. **Import browser data** opens the native dialog (`chrome://settings/importData`), which lists supported browser profiles and accepts a bookmarks HTML file. **Show password steps** opens the CSV guide in Passwords. Check import results in the native pages. **Hide** stores `{ dismissed: true }` under `settings.onboarding.v1` in `chrome.storage.local` and hides the card in open Settings tabs. Browser import remains in **Browser tools** and the CSV guide remains in **Passwords**. See [password import and management](passwords.md) for supported sources.

Appearance choices apply to the profile. Space colors identify spaces within the sidebar. **Browser tools** and **Privacy** expose common Chromium preferences directly, including search engine, startup, zoom, downloads, spell check, and autofill. These controls read and write the native profile settings and show when policy or an extension controls a value. Links open advanced settings in a new tab. **All browser settings** opens `chrome://settings/` directly. The browser menu and Command comma open the Breezer Settings hub when its component extension is enabled.

Space membership is restored by matching saved URLs when the match is unambiguous. If identical restored URLs belonged to different spaces, Breezer keeps the pages open in the default space rather than assigning another window's saved membership.

## Peek from favorites

A favorite keeps its saved title and icon while its tab browses. Its tile does not take on the live page's title or icon.

A link from a favorite's live tab that would open a new tab opens in a **peek** instead. The live page shows in a centered, roughly square card above a tinted backdrop. The compact toolbar shows the site, an expand icon and Close. **Expand** moves the same live page, with its scroll position, form input, and history, into an ordinary tab. Escape, the close button, a click on the backdrop, the page closing itself, or switching tabs closes the peek and discards the page. The backdrop and then the card fade in over about 200 ms; the fade is skipped when macOS Reduce motion is on. Only opacity animates, so clicks land on the page where it is drawn from the first frame.

The exact triggers, all only from a favorite's tab while it is the visible tab:

- A user-clicked link or `window.open()` that would open a foreground tab (for example `target="_blank"`), from any site.
- Command Shift click on a link (foreground tab).
- A user-activated link or scripted GET navigation to a different HTTP(S) page, including a document or subject on the same site. The favorite stays on its page and the destination opens in a peek. Initially blank foreground windows are supported so a script can navigate the new page after creating it.

These keep their usual behavior: Command click and middle click (background tab), Shift click (new window), the link context menu, the address bar, back and forward, reloads, form submissions, script navigations without user activation, same-document app routes and fragment changes, pinned tabs, today tabs, and private windows.

A peek is a real browser page. It is not a frame, and it keeps the site's own security checks, certificate errors, and Safe Browsing warnings. Before Expand, permission prompts, JavaScript dialogs, file pickers, and fullscreen are declined. Links that a peeked page opens in new tabs open as ordinary tabs.

The sidebar sends the live favorite tab IDs for its own window through `breezerPrivate.setPeekSources(tabIds)`. The browser marks those tabs and clears every other tab in that window. Removing a favorite or closing its tab clears the mark on the next update.

## Use the assistant

Press Command K to toggle the assistant. Its close button is inside the assistant's own toolbar. The extra Chromium title, pin, and close header is hidden for Breezer AI.

Sending with page context enabled grants access to the active HTTP or HTTPS page. Automatic tab changes do not grant page access. Browser control stays scoped to the current request and stops when you cancel, close the panel, or switch the controlled tab.

The model picker uses the account CLI's model catalog and shows the newest reported release in each model family. Terra appears when the Codex account reports it. Reasoning and Codex speed choices remain per model.

## Appearance contract

`getAppearance` returns the current profile appearance. `setAppearance` accepts a nonempty patch of the declared fields. Unknown keys, invalid types, out-of-range values, or a field that the user cannot modify reject the entire patch before any writes. Both methods remain restricted to Breezer's component extension and regular profiles.

`sidebarFontSize` is an integer in pixels, default `15`, inclusive range `12..20`. Native storage is `breezer.workspace.sidebar_font_size`. The IDL, native constants, JavaScript validator, fallback appearance, and settings typography control share these bounds. Invalid stored native values are clamped on read. JavaScript treats malformed bridge values as the default. Changes publish the existing `appearance.rev` session notification so sidebar consumers can reload appearance.

The additional boolean fields map to fixed native preferences:

- `centeredAddressBar`: `helium.browser.centered_location_bar`, default `true`.
- `minimalUrl`: `helium.browser.minimal_location_bar`, default `true`.
- `showLoadProgress`: `helium.browser.show_progress_bar`, default `true`.
- `frameless`: `helium.browser.zen_mode`, default `true`.
- `alwaysShowSidebar`: `helium.browser.zen_mode_sidebar_pinned`, default `false`.
- `alwaysShowTopBar`: `helium.browser.zen_mode_top_chrome_pinned`, default `true`.

Fresh profiles start with vertical tabs on the left. `sidebarMode` keeps its existing `expanded`, `compact`, and `autoHide` values. Selecting `autoHide` continues to set `kVerticalTabsExpandOnHoverEnabled`. The disabled-looking native auto-expand switch does not define a new default. Frameless sidebar pinning is independent of `sidebarMode`.

The migration records `breezer.workspace.appearance_defaults_version = 2`. It preserves explicit saved preferences, managed or extension-controlled values, and custom themes. The old `breezer.workspace.initialized` marker prevents reapplying v1 layout, bookmark, width, and theme defaults. Version 2 initializes the new boolean defaults only where no explicit preference exists, then records completion. Font size uses its registered default, so existing explicit font sizes remain intact.

## Verify settings

`node --test tests/ai/workspace-store.test.mjs tests/ai/workspace-static.test.mjs` checks JavaScript bounds and static safety. The existing `tests/ai/workspace-browser.test.mjs` drives the shipped page with a deterministic browser API fixture. `python3 -B script/check_breezer_workspace.py --no-cache` downloads a pinned source fixture into temporary storage and checks overlay application, idempotence, interrupted application, and anchor drift without reading or writing the shared cache.

`tests/ai/settings-nav.test.mjs` checks settings routes, category pages and search ranking. `tests/ai/settings-redesign-browser.test.mjs` drives categories, Back, keyboard navigation, search results, no results, the All settings destination, persistence, dark mode and a 390 px layout in headless Chrome, and writes screenshots to `BREEZER_AI_EVIDENCE`.

`node --test tests/ai/windows-component.test.mjs` prepares the Windows component, starts its service worker with a browser API fixture, and checks setup, settings, and the dashboard in headless Chrome. Windows caption controls and native keyboard dispatch need the compiled Windows application.

`tests/ai/workspace-peek.test.mjs` checks peek-source syncing and saved favorite identity in the sidebar fixture. `script/check_breezer_workspace.py` checks the Peek source hooks, trigger conditions and the opacity-only, reduced-motion-aware entrance. `node tests/ai/peek-native.mjs /path/Breezer.app` drives the compiled app. App-owned native UI DevTools exercises Expand, Close, the backdrop and root Escape. Physical macOS pointer routing and focused-page keyboard dispatch remain unverified. Same-site and scripted-creation fixtures are required for the 1.1.3 candidate; authenticated Google Docs and Canvas/Reshet workflows require separate acceptance.

Native behavior requires a compiled Breezer app. `tests/ai/workspace-native.mjs` checks v1 saved choices by default. `BREEZER_TEST_FRESH_PROFILE=1` selects fresh defaults. Its settings checks include font boundaries and rejected mixed patches. Browser fixture and source checks do not prove native compilation, live policy enforcement, or window geometry.

Numbered favorite activation is covered by `tests/ai/workspace-browser.test.mjs` and the native dispatch contracts in `script/check_breezer_workspace.py`. The browser fixture replays the host's cancelable DOM command; it does not send a physical Command-number key through macOS. See [shortcut evidence and native acceptance](https://github.com/etphli/breezer/blob/v1.3.6/docs/evidence/favorite-shortcuts/README.md) for the remaining combined-build gate.

## Source layout

The workspace documents ship inside the built-in Breezer extension. A native view hosts one document per browser window. Ordinary `chrome.tabs` calls operate on Chromium's tab model; extension storage records spaces, folders, and favorites.

The private `chrome.breezerPrivate` API exposes bounded appearance choices and explicit current-page authorization. It accepts no arbitrary preference names, scripts, or destination window IDs. The extension retains its existing `activeTab` permission.

The workspace and assistant native overlays have separate preparation fingerprints. A first application keeps `out/`; a matching fingerprint verifies the installed source. A changed fingerprint refuses reuse until an explicit migration has been verified. Imported upstream source and tests remain intact.

The bookmarks bar defaults to **New tabs only**, including Breezer’s new-tab page and `about:blank`. Settings also offers **Always** and **Hidden**. The native bridge uses Chromium’s `bookmark_bar.visibility_state`; its older `showBookmarks` boolean remains a compatibility alias.
