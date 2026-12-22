![A new profile opening with wind and light](https://raw.githubusercontent.com/etphli/breezer/v1.4.1/docs/evidence/desktop-1.4.1/first-launch.jpg)

**[Download Breezer 1.4.1 for Apple Silicon Macs](https://github.com/etphli/breezer/releases/download/v1.4.1/Breezer-v1.4.1-arm64.dmg)** · [Installation guide](https://breezer-browser.vercel.app/download)

The highlights come first. [Every change](#every-change-since-140) since 1.4.0 is listed below them.

## A new first launch

A new profile opens with wind, light and an evolving sound. On a Mac's first run it starts over your desktop. Press Enter or click to skip ahead. Setup is shorter and shows each choice in a sample window: your look, where tabs live, privacy, import and Breezer AI. To see it again, open **Settings → Setup guide**.

![Choosing where tabs live, with a sample window beside it](https://raw.githubusercontent.com/etphli/breezer/v1.4.1/docs/evidence/desktop-1.4.1/setup-tabs.jpg)

## Breezer AI when you want it

Breezer AI is optional. Install it during setup or later in Settings. Breezer then checks for Codex and Claude Code on your computer, helps you install or sign in, and explains that questions count towards that plan's usage limits. If you already use Breezer AI, it stays installed.

## Find a tab without losing your place

Hover over a closed folder, or focus it and press F4, to search inside it. When the active tab scrolls out of view, select the arrow at the edge of the sidebar to jump back.

## A floating address bar

Turn on **Settings → General → Tabs → Floating bar for New Tab** to search or type an address over the page you're on. Press Escape to go back to it.

![The floating address bar](https://raw.githubusercontent.com/etphli/breezer/v1.4.1/docs/evidence/desktop-1.4.1/floating-bar.png)

# Every change since 1.4.0

New page tools start off or run only when you choose them. Items marked † were tested with sample pages or simulated browser features, and still need checks with real sites or accounts.

## Setup and Settings

- One opening replaces the old setup guide and Helium's separate setup page.
- You choose whether Breezer connects to its services in the Privacy step. Skipping setup connects nothing. You can allow services later in **Settings → Privacy**.
- Organato stays off until you turn it on or connect it. If you already use it, it stays on.
- **Settings → Layout** has Left and Right for the sidebar's position.
- Browser setup can arrange Breezer like the browser you came from, add favorite apps and copy your layout to another device with a code.
- A keyboard shortcuts page lists Breezer's commands and points out conflicts.
- You can preview and apply layout and theme changes from a local JSON file.
- Overlapping and cramped controls are fixed in setup, Settings, chat and translation.

## Sidebar and tabs

- The Breezer AI button moved to the top right of the toolbar.
- Search a closed folder by title or address. Right-click a result to rename it, copy its link or move it out.
- Choose when folder previews open, show paths in results and hide the site name.
- Tidy groups loose pins from the same site. You can also sort tabs and remove duplicates, then undo it.
- Cleanup skips the page you're on and tabs playing sound. You can close only older tabs, and restore what you closed.
- Undo and redo work for changes to saved tabs and folders.
- A switcher shows tabs in recent or sidebar order, as cards or a list. With the sidebar focused, use Alt+Shift+J and K.
- Favorites can go in folders, and each space can hide its pins.
- Move a pin to another window while its page stays open.
- New tabs can open below the current tab. After closing a tab, Breezer can return to the last tab you used or the one above.
- Tabs opened from the same page stay in the order you opened them.
- Put tabs to sleep by hand. Breezer checks for unsaved edits first.
- Optional warnings point out background tabs that keep using a lot of CPU, with buttons to sleep or keep them.
- Show or hide icons, unread counts and sound badges. Double-click a favorite to reload its home page.
- Choose which tabs the number shortcuts open.
- Pick from nine sidebar gradients, with your own colors, texture and spacing.
- Choose a profile from the sidebar with Alt+Shift+P.
- **Tab containers** keep separate sign-ins for the same site in one window.†
- Sidebar plugins add your own approved links to the Organize tabs menu.

## Split View, Peek and windows

- Two split tabs share one sidebar row, and you can click either half.
- Save a pair with **Organize tabs → Saved splits** and reopen both later.
- Shift-drag a tab onto the active one to pair them. Double-click the divider for equal panes, or Shift-double-click to swap them.
- Peek works from pins inside closed folders.
- Open a link in a compact window, then return it to its place without losing what you typed.
- Link rules choose where links open when you select **Open link with rules**.

## Address bar, search and New Tab

- Type `>` in the command bar to close, move or bring over a tab, change the layout, open an extension's settings and more.
- Add your own site searches with a keyword. Suggestions from Wikipedia and Brave are optional.
- The New Tab shortcut dialog and classic layout no longer clip.

## Reading and page tools

- Capture a region, one element, the visible area or the whole page. Review the image, then copy, save or share it.
- Reader view shows a clean page. You can also hide parts of a page or darken a bright one.
- Translate with on-device models where the browser has them.†
- Copy, share and download links without tracking parameters.
- Site controls put sharing, find and permissions for the current site in one menu.
- Mouse gestures work on sites you allow.
- Add your own lists of domains to block on sites you choose.
- GitHub pull request lists can become live folders, separated by account.†
- Local sites get a striped label and a shortcut to the Network panel.
- Record a reading path on supported reference sites, replay it or export it as a CSV file.

## Media and downloads

- Media controls list the players on a page with play, seek, volume and time left. Mute one tab or a whole site.
- Allow a site to float its video when you switch tabs.†
- Resume an interrupted download from the sidebar. Rows also show speed and open the folder.

## Import, history and recovery

- Import bookmarks from Chrome, Brave, Vivaldi, Opera, Safari, Firefox and Zen files, including Safari's Reading List and Firefox's compressed backups.
- Import a Google Takeout history file, review it before saving and delete single visits. It stays separate from your browsing history.
- Review Recently Closed before clearing it.
- Breezer keeps a daily copy of your saved spaces and falls back to an older good copy if the newest is damaged.
- Share a pinned folder as a file, and merge changes someone sends back.

## Meetings and offline

- Meeting reminders count down in the sidebar. Add a meeting or import a calendar file.
- A meeting's tabs can share a temporary group that clears when only the call is left.
- When you're offline, the error page has a small game with four painted scenes.

## Breezer AI and translation

- Chat remembers your last model while it checks your account.
- Open ChatGPT Work or Claude Cowork from the model picker, with the option to copy your draft.
- A program needs your approval before it can control Breezer, and again before it uses a tab you already have open. Addresses you visit while signing in stay out of what it sees when it resumes.
- Turn browser control off completely in **Settings → Privacy**.
- Context Memory asks before its first use of a page and stops if the page changes.
- Translation skips temporary loading text.

## Safari's engine in a separate window

On macOS 14 or later, the Tabs menu can open a page in a separate WebKit window with its own storage. A temporary version starts with empty storage.†

## Faster in heavy use

These are lab measurements of single steps on a Mac, not of the whole browser.

| Step | Before | After |
|---|---:|---:|
| Restore 2,000 pins from the same page path | 36.9 ms | 2.6 ms |
| Translate 320 paragraphs with a fast provider | 2,278 ms | 102 ms |
| Draw a 60-item list as a reply arrives | 19.4 ms | 0.8 ms |
| Read a one-million-character page for the assistant | 5.3 ms | 0.2 ms |
| Update 60 background tab titles with 250 pins | 40.3 ms | 0.6 ms |

Closing many tabs at once, switching tabs with many pins and loading recent chats also do less work. New Tab and the sidebar were a few milliseconds slower to start in one test of an earlier 1.4.1 build.

## Updates and reports

- Update checks keep working when GitHub limits requests.
- **Report a Problem** prepares a report on your computer. Breezer sends nothing, and you choose whether to include diagnostics.

# Known limits

- Editing signed-in Google Docs and pressing Enter on Microsoft's password step still need verification.
- Website passkeys with Touch ID need signing entitlements that Breezer does not have yet.
- Encrypted sync checks remain pending. Passkeys are excluded from sync.
- WebKit windows use a separate sign-in, allow HTTPS pages only and don't support protected video.
- Tab containers share history, passwords and extensions with the rest of the profile.

# Download

Use **Breezer-v1.4.1-arm64.dmg** on Apple Silicon Macs. The app is ad hoc signed and has no Apple notarization. The SHA-256 checksum, build information and update manifest are attached.

This release is for Mac only. Windows and Linux downloads are planned for the next release. Windows users can continue using [1.3.6 for Windows](https://github.com/etphli/breezer/releases/tag/v1.3.6).

[Compare all code changes from 1.4.0](https://github.com/etphli/breezer/compare/v1.4.0...v1.4.1)
