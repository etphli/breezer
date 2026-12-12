# Breezer 1.4.0 · Coast

![Coast on New Tab with the optional clock, a sailboat and a single search box](new-tab.jpg)

## A quieter New Tab

Choose **Settings → Appearance → Theme** for Coast, Mist, Night, Amber, Dusk sea or Fjord. All six scenes are stored in Breezer. Turn on **Settings → Experiments → New Tab clock** to show the local time and date. The clock stops updating when the tab is hidden.

Type to search. Press **Tab** or click the wind icon to ask Breezer AI. The screenshot shows Coast with the clock on and shortcuts hidden.

### Four classics and six landscapes

Charcoal, Plum, Sage and Umber keep their original artwork. If you used Fathom, Linen, Lune or Vesper, your browser keeps its color and light or dark setting. You can choose a new background at any time.

![The ten available backgrounds in dark mode](backgrounds.jpg)

## Start browsing in one click

![The first screen offers Start browsing and Customize setup against a coastal landscape](welcome.jpg)

**Start browsing** opens a new tab. **Customize setup** lets you try a tab layout, choose a color and bring over bookmarks and passwords. You can return to the guide from Settings.

![The guided setup previews sidebar and top tab layouts](layout.jpg)

## A sidebar built for two pages

Use the blue wind button to open Breezer AI. The neighboring Split View button lets you choose a second tab or leave a split. Downloads keep progress, pause and resume controls together in a smaller panel.

![Breezer sidebar showing the wind and split controls beside the address and a compact downloads list](downloads.png)

Full-page conversations now have a centered reading column. The side panel uses the same wind mark and keeps page sharing and browser control next to the composer.

![A conversation in the Breezer AI panel](chat.png)

## Where the switches went

Six features start on for new profiles. Existing saved choices stay in place, including older sets of preferences that stored every switch together.

| Settings page | Controls |
| --- | --- |
| Appearance | Glossy glass and opacity |
| Layout | Sidebar address search and space dock |
| New Tab | Search and ask box, recent conversations and site shortcuts |
| Assistant | Reply style and clearing saved chats |

The clock is optional. Standard remains the default reply style. Glass still respects reduced transparency.

## Performance preview

![Sidebar recovery at the 99th percentile](restore.png)

![New Tab search readiness at the 99th percentile](search.png)

![Renderer work during pin recovery](work.png)

The median time to first paint on New Tab was 40 ms in both versions. At the 99th percentile it rose from 52 to 56 ms.

These comparisons use the 1.3.7 release source and 1.4.0 candidate in headless Chromium with synthetic tabs. The pin case exercises recovery when saved assignments are missing. It does not measure loading the websites themselves. The [complete results](../../extension-latency.md) include ordinary tabs, first paint, retained JavaScript memory and reproduction commands.

Screenshots use the bundled pages with sample data and simulated browser APIs. Signed app performance and native integration still need verification.
