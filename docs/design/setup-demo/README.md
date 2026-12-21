# Breezer desktop setup: interactive demo

A proposal for a redesigned first run, and a working Breezer window to try the result. It is a local design demo only. It is not wired into the app, the update page or any release.

## What it shows

- **Setup, in this order:** look (ten looks plus Match system, Light or Dark, with a live preview), then tabs (Sidebar or Across the top). The Tabs step also has **Floating bar for New Tab** with the production wording; when it's on, the preview shows the bar over a page. Only Sidebar asks **Left or Right**, along with **Address bar: At the top or In the sidebar** (production's "Address search in the sidebar", where the toolbar appears when you hover the top edge). Then import (simulated), Breezer AI, Name (only when installing AI), and a Ready summary with a Change button on each row.
- **Breezer AI is optional:** "Install Breezer AI" runs a clearly labelled simulated install of a small local pack. Nothing is downloaded. "Continue without AI" skips the Name step, the AI tips and Ask. You can install it later in Settings under Assistant, and New Tab, the sidebar and ⌘K adapt.
- **Organato is off by default:** it appears only under Settings → Experiments.
- **The finished Breezer window** is filled with sample spaces, folders, tabs, favorites and pages. You can open, close and switch tabs, use the floating bar, open Settings, ask the AI (sample replies), and run a simulated restart.
- **Demo controls** (the yellow pill): switch tabs, side and address bar, look, appearance, the floating bar, AI install or removal, restart, run setup again, reduce motion, and reset. Yellow always marks something that exists only in the demo.

## Motion

Every press shows what changed:

- **Look or appearance:** the new screen grows in a circle from the control you pressed (a flat view transition with a clip-path reveal).
- **Layout changes** (tabs, side, Breezer AI, new or closed tabs, folders, spaces): parts of the window move on a damped spring. Tabs and favorites fly between the top strip, the sidebar and the bookmarks bar in a short cascade. New parts pop in, removed parts shrink away.
- **Steps** slide in the direction you move, the content settles in a short cascade, and the progress dot glides to the next step. **Open Breezer** grows the preview into the full window. A restart powers the window off and back on.
- **Reduce motion**, either from the system or from the demo switch, turns all of this off. Changes then apply instantly.

## Known gaps

- Tested in Chromium only. Safari 18+ supports view transitions, but `view-transition-class` and `linear()` easing were not checked there. Firefox without view transitions falls back to instant changes.
- Not tested with a real screen reader. The roles, labels, live announcements and focus order were checked in the accessibility tree.
- Import, AI installation, AI replies, search results and restart are simulated, and each is labelled as such. The real install API (`assistant-component.js` on `t3/141-optional-ai`) is not called.
- Desktop only. Mobile, the website, release 1.4.1, Apple Passwords and iCloud passkeys are out of scope.

## Run the demo

From the repository root, run this command with Node.js 22.

```sh
node docs/design/setup-demo/serve.mjs
```

Open [http://127.0.0.1:4870/](http://127.0.0.1:4870/). The server listens only on this computer. If the port is in use, set `PORT` and open the URL printed in the terminal. Stop the server with Control-C.

The demo saves choices in local storage for this address. Choose **Settings → General → Run setup again** to revisit them, or press **Reset demo** twice to start fresh. Import, AI installation and restart are simulations. They leave your installed browser and its data alone.

## QA results

- Checked the loopback server with curl. The page and all seven approved art URLs returned 200. Traversal attempts, hidden files and unknown art returned 404. POST returned 405. A second server on the same port exited with a clear error.
- Tested Settings in an isolated Chromium session. Keyboard navigation, theme and layout choices, experiment switches, simulated install and cancellation, name editing, removal, restart and reset confirmation passed.
- Ran the assembled demo in Chromium at 1440×900 and 1024×700 in light and dark mode. The preview followed look and mode changes. Top tabs removed the side step. Switching back to a sidebar restored the chosen side. Back and Forward preserved choices, as did reloading after setup choices had settled.
- Completed setup with the keyboard. Focus moved to the next heading, and keyboard controls showed a focus ring. Both the system preference and the demo setting suppressed sliding transitions.
- Verified both AI paths. Installation continued in the background during setup. Continuing without AI gave a search-only New Tab. Installing from Assistant enabled Ask and the panel without a reload.
- Verified that default setup and New Tab showed no Organato content. Enabling the experiment showed sample deadlines. A simulated restart restored the session, layout, theme and AI state.
- All recorded requests stayed on the loopback server. The final runs logged no console errors or content security policy violations.
- Found issues in the surrounding demo during testing. Returning directly from Settings could leave a blank tab. Reloading during installation could lose the AI choice and name. Pressing Enter on an import source could skip the import, going back during import could advance again, and choosing Start fresh after a previous import could retain its results. Demo controls also exposed the Organato switch. The setup document had 15 pixels of extra vertical scroll.
