# Breezer 1.4.0 release candidate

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

## Before publication

- [ ] Verify the merged revision against the [update queue](update-queue.md). Build that exact revision on the PC and package the matching Mac host.
- [ ] Check the native window material, sidebar address editing, split chooser, AI side panel, downloads and onboarding in a disposable profile. Check an upgraded profile with saved opt-outs.
- [ ] Verify startup, rollback, package identity, signatures, checksums and the release artifacts under the release policy. Keep the public download on the last published release until verification passes.
