# Breezer 1.4.0 · Coast

[Illustrated release notes](releases/1.4.0/README.md) · [Benchmark results](extension-latency.md) · [Release policy](../RELEASE_POLICY.md)

![The Coast welcome screen with Start browsing and Customize setup](releases/1.4.0/welcome.jpg)

## What changes for existing profiles

The 1.4 edition opens once on update in a regular window. New profiles go to setup. Patches in this series share the 1.4.0 seen key.

- Sidebar address search, the space dock, glass, Search and Ask, recent conversations and site shortcuts are standard settings. Glass starts at 67% opacity where supported.
- Version 1 preference records saved every switch. Breezer preserves those values because it cannot distinguish a deliberate opt-out from an old default. New writes store only choices present in the record and subsequent changes.
- The New Tab clock starts off. The six landscape looks are optional. Charcoal, Plum, Sage and Umber keep their artwork. Profiles using Fathom, Linen, Lune or Vesper retain their theme color and mode without the retired artwork.
- The blue wind button opens Breezer AI. Split View uses the native chooser where available. Downloads fit progress and actions into the sidebar.

## Performance evidence

![New Tab search readiness comparison](releases/1.4.0/search.png)

![Pinned tab recovery comparison](releases/1.4.0/restore.png)

The charts compare the extension with the source tagged v1.3.7. Use the [measurement protocol](extension-latency.md) for sample counts, first paint and memory. Keep these results separate from signed application benchmarks.

## Verified Apple Silicon release

[Download 1.4.0 and its checksum](https://github.com/etphli/breezer/releases/tag/v1.4.0) · [Build information](https://github.com/etphli/breezer/releases/download/v1.4.0/build-info.json) · [CI results](https://github.com/etphli/breezer/actions/runs/48902974384)

The PC built the tagged commit. On macOS we verified all 78 extension resources, the Rust launcher, the Node handoff and 23 filter compiler cases. Disposable profiles covered onboarding, saved opt-outs, sidebar search, Split View, the AI panel and downloads. All 381 files and links on the read-only disk image matched the tested app.

The app is ad hoc signed without Apple notarization. Automated tests covered startup failure and rollback. We did not replace an installed browser, exercise a live update, or verify physical pointer input, Touch ID or signed-in services. Windows users can continue using [1.3.6](https://github.com/etphli/breezer/releases/tag/v1.3.6).
