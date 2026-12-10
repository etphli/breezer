# Breezer 1.3.7

Breezer 1.3.7 makes New Tab load about twice as fast, adds browser settings and an optional setup guide, and gives Breezer AI web search and richer replies. The sidebar now shows downloads and a media player.

## Faster

### New tabs fully load about twice as fast

![Chart: New Tab full load, Breezer 1.3.6 164 ms, Breezer 1.3.7 85 ms, Chrome 464 ms](speed-newtab.png)

New Tab draws its Organato panel straight away instead of waiting for the helper to refresh it. It also prepares date formatting at startup, so the first tab after launch is faster too.

- **Typical New Tab** (p50): 164 → 85 ms (−48%)
- **Slowest 1%** (p99): 264 → 117 ms (−56%)
- **First tab after launch** (p50): 264 → 110 ms (−58%)

The time until New Tab can be used is about the same as 1.3.6, about 5 ms slower at p50. Startup time and memory use are also unchanged.

### Ad-block filter lists compile 17% faster

![Chart: filter compiler, JavaScript 399 ms, Rust/Wasm 331 ms](speed-filters.png)

On Apple Silicon, the ad blocker compiles its filter lists with a new Rust compiler (Rust compiled to WebAssembly). Its output matches the old JavaScript compiler exactly, and it falls back to the JavaScript compiler if needed.

### Breezer AI's helper answers local requests about 10× faster

![Chart: AI helper local requests, Node 71.2 ms, Rust 6.5 ms](speed-helper.png)

On Apple Silicon, Breezer AI's background helper now starts as a small Rust program. It handles quick settings requests itself and passes everything else to the Node helper, so those requests start faster too (68.6 → 53.6 ms).

## New

### Settings for the browser itself

![Breezer Settings, Browser tools: default search engine, startup pages, page zoom and font size](settings-browser.png)

Choose your search engine, startup pages, zoom, fonts, downloads, spell check, privacy and autofill from **Settings → Browser tools**.

### Optional setup

![The Breezer welcome screen with Start browsing and Customize setup](setup.png)

Start browsing in one click, or choose **Customize setup** to pick your layout, import bookmarks and passwords, and set up Breezer AI.

### Search and ask from New Tab

![New Tab with the Search and Ask Breezer box and the Organato panel](newtab.png)

The **Search** and **Ask Breezer** box, recent chats and site shortcuts are on by default. Settings you've already saved are kept.

### Edit addresses in the sidebar

![The sidebar with an editable address above the tab list](sidebar-address.png)

Turn on **Address search in the sidebar** in Settings → Experiments to type addresses and searches in the sidebar. The top bar stays hidden while you browse.

### Downloads in the sidebar

![The sidebar downloads panel showing a file at 16% with a Pause button](downloads.png)

Downloads appear above the space dock. You can check progress, pause and resume, and open finished files even with the top bar hidden.

### A media player in the sidebar

![The sidebar media player with artwork, title, timeline and playback controls](media.png)

When a tab plays sound, open the player from the sidebar footer. It shows the artwork and title. Use it to jump to that tab, or to pause, skip, seek and mute.

### Web search in Breezer AI, no API key needed

![A Breezer AI reply with search results, snippets and a Search the web button](ai-search.png)

Choose **Search web, news and images** in Tools, or just ask. Replies include links and excerpts you can expand. If Brave Search is unavailable, Breezer can look up background on Wikipedia or open the search in a tab.

### Richer replies

![A Breezer AI reply with a heading, an ingredient slider, a timeline and a bar chart](ai-widgets.png)

Breezer AI can add headings, sliders that scale quantities, timelines, charts and diagrams to its replies. Expand a diagram to zoom in.

### Connectors

![Settings, Assistant: Connectors with RecallOS and Organato, and the Web search section](connectors.png)

**Settings → Assistant → Connectors** holds Organato and read-only RecallOS. You review each RecallOS excerpt before it's sent.

### Reload when you're back online

![The offline error page with a Reload when you're back online button](offline.png)

If a page fails to load while you're offline, choose **Reload when you're back online**, and Breezer reloads it once you reconnect.

## Fixed

- Long chats reopen at the latest reply, failed browser actions no longer end the chat, and a background error no longer marks a running reply as failed.
- Translation keeps working on pages that change constantly, and Restore puts back the original text.
- Undo works properly for favorites and Clear Today. A tab dragged to another window keeps its favorite or pin.
- In-app updates recover from an interrupted earlier update and always report a final status.
- Sync no longer replaces your spaces and theme with defaults when a new device joins.

The full list is in [docs/release-1.3.7-notes.md](https://github.com/etphli/breezer/blob/v1.3.7/docs/release-1.3.7-notes.md).

## About these images and numbers

- **Screenshots** come from this release (the signed 1.3.7 app) running with a fresh profile. In screenshots that show the sidebar, it's Breezer's own sidebar page, captured in a small window beside the page it tracks. The two Breezer AI replies use sample answers rendered by the app's chat view, so real answers will vary.
- **New Tab numbers** compare signed 1.3.7, signed 1.3.6 and Chrome on an M1 MacBook Air: 6 launches each, 40 new tabs per launch, in rotating order (`script/benchmark_browsers.mjs --new-tab-samples`).
- **Filter compiler numbers** were measured in the signed 1.3.7 app across 23 lists and test cases, 5 rounds.
- **AI helper numbers** come from a signed test build measured during development ([PR #57](https://github.com/etphli/breezer/pull/57)).

## Known limits

- The sidebar header shows a **Keep sidebar visible** pin again, which 1.3.6 had hidden.
- The download is for Apple Silicon Macs only. It has an ad hoc signature and is not Apple-notarized. A SHA-256 checksum is attached.

## Windows

There is no 1.3.7 build for Windows. Windows users can keep using [Breezer 1.3.6 for Windows](https://github.com/etphli/breezer/releases/tag/v1.3.6).
