# Named tab containers

This is the desktop source for `ardia-02`. The same-window path needs shared wiring and a rebuilt candidate. Keep the item open until the candidate passes the two-login test.

## Using the sidebar

Choose **Tab containers** above the space dock. Enter a name and colour, save, then choose **New blank tab**. Type an address in that tab. The button shows the active container’s name and colour. An existing container can be selected from any space in the same profile. **Regular tabs** refers to this profile’s ordinary site storage.

**Open a copy** and **Move this tab** send the current address, including its query and fragment, to a new tab in the chosen container. An address can itself contain personal or sign-in data. Neither operation clones form data, opener, referrer, cookies, navigation history or the session storage namespace. Move requests a normal close only after Chromium accepts the new load. A failed load or cancelled unload may leave both tabs open. A started navigation does not guarantee a successful response.

Moves require an ordinary, unpinned, ungrouped and unsplit tab without edits, active capture, audio, calls, picture-in-picture or held locks. Use a copy when the original must stay open. Only settled HTTP(S) pages without embedded credentials or POST data and literal `about:blank` are eligible. A pending load or changed document invalidates the selection.

## Boundary and limits

Chromium 156.0.8078.47 supports `SiteInstance::CreateForFixedStoragePartition`. Each container has a local random UUID under the profile’s `breezercontainers` storage domain. The browser selects its persistent partition **before** creating WebContents. The overlay assigns the partition even to empty documents. Chromium’s navigation request and process swap code then carry the fixed configuration forward. An explicit page initiator and renderer-created windows, including noopener, retain the source partition. The overlay excludes this domain from extension garbage collection while all its tabs are closed.

Live drag moves retain the WebContents. Tab recreation on discard, session rebuild, incremental session writes, and recently closed tabs carry native identity. Session storage is associated with the matching partition in both directions. An invalid stored ID creates a fresh isolation context. The sidebar calls it **Unlisted container** if no local label matches. Losing the entire metadata record makes a tab indistinguishable from a regular tab.

- Names and colours stay in extension local storage, separately from site data. The picker allows twelve local containers, requires a distinct name and an explicit destination, and has no account discovery, deletion, rename or sync. A stale label never establishes the partition.
- History, permissions, password manager, downloads, extensions and the rest of the profile remain shared. This feature does not provide profile-level confidentiality.
- Ordinary New Tab commands, bookmarks, workspace entries, saved groups and other URL-only reconstructions have no container ID. Avoid using those paths to resume a login. Chromium session restore and recently closed tabs use native metadata. Validate any path that replaces native tabs with saved URLs separately.
- The current indicator lives in the expanded sidebar. Verify compact and horizontal layouts, server redirects, child windows, cross-site navigations, prerender, extension access, browsing-data clearing and recovery from interrupted session writes on the candidate. The storage domain persists even when no tab is open. A dedicated per-container erasure flow remains open.

## Shared integration

These steps belong to the coordinator in this shared checkout. Keep the native and sidebar changes in the same build.

1. In `script/apply_breezer_workspace.py` import `breezer_containers`. Wrap the existing result of `replacements()` with `breezer_containers.merge(...)` so tab-group changes to session restore remain intact. Add `files.update(breezer_containers.added_files())` in `added_files()`. Include `ROOT / "script/breezer_containers.py"` and all files under `breezer_containers.FEATURE` in `fingerprint()`.
2. In the existing native `breezer_private/BUILD.gn` add `"container_api.cc"` to sources and `"//chrome/browser/ui/tabs:tab_enums"` and `"//content/public/common"` to deps. In `breezer_private_api.h` follow `BreezerPrivateOpenNetworkPanelFunction` for `BreezerPrivateGetTabContainerFunction` and `BreezerPrivateOpenTabContainerFunction`. Use `DECLARE_EXTENSION_FUNCTION` with `"breezerPrivate.getTabContainer"` and `"breezerPrivate.openTabContainer"`, respectively, and `UNKNOWN`. Both need only a default destructor and `ResponseAction RunFunction() override`.
3. Add the dictionary and callback in `breezer_private.idl` before the existing Functions interface and the two methods inside it.

```idl
dictionary TabContainer {
  long tabId;
  DOMString containerId;
  DOMString documentId;
  DOMString url;
};
callback TabContainerCallback = void(TabContainer tab);

// Inside interface Functions
static void getTabContainer(TabContainerCallback callback);
static void openTabContainer(DOMString containerId, DOMString action, long tabId,
                             DOMString documentId, DOMString expectedUrl,
                             optional VoidCallback callback);
```

4. In `script/apply_breezer_ai.py` include the two extension files before checking the GRIT allocation. In `resources()` replace the source file list construction and the copy line with the corresponding statements below. Preserve the existing limit, loop and generated BUILD.gn.

```python
sources = {p.relative_to(source).as_posix(): p for p in source.rglob('*') if p.is_file()}
for name in ('containers.js', 'containers.css'):
    sources[name] = ROOT / 'features/containers/extension' / name
files = sorted(sources)
# In the existing for file in files loop
shutil.copyfile(sources[file], destination)
```

5. Load `containers.css` from `workspace.html`. Just after `mountTabCost` in `initSidebar` in `workspace.js`, mount only with the bridge present. The conditional import lets source-only fixtures run without packaged files.

```js
if (api.breezerPrivate?.getTabContainer && api.breezerPrivate.openTabContainer) {
  void import('./containers.js').then(({ mountContainers }) =>
    mountContainers({ api, windowId: state.windowId }));
}
```

## Verification

Run the source checks from the project root. The pinned fixture is small and can live outside the checkout. The Python suite skips when it is absent. The setup below populates a disposable cache using the existing version-pinned fetcher.

```sh
export BREEZER_WORKSPACE_PRISTINE="$(mktemp -d)"
PYTHONPATH=script python3 - <<'PY'
import os
from pathlib import Path
import breezer_containers as containers
import check_ai_overlay as fixture
fixture.check_upstream_version()
for path in [*containers.replacements(),
             'content/browser/renderer_host/navigation_request.cc',
             'content/browser/renderer_host/render_frame_host_manager.cc',
             'content/public/browser/site_instance.h',
             'components/sessions/core/tab_restore_service_impl.cc']:
    fixture.fetch(path, cache=Path(os.environ['BREEZER_WORKSPACE_PRISTINE']))
PY
python3 tests/containers_test.py -v
export PLAYWRIGHT_BROWSERS_PATH="$PWD/build/pw-browsers"
node --test tests/containers.test.mjs
node tests/containers-native.mjs --fixture
```

The Python checks exercise real source anchors and repeat application with the pinned Helium patches. The sidebar tests use a simulated bridge. Fixture mode validates a loopback HTTP-only cookie, localStorage, sessionStorage and IndexedDB with two separate disposable Chromium profiles. None of these checks runs the new native code.

After shared integration, run the workspace and AI overlay checks and build a candidate. Run `node tests/containers-native.mjs /absolute/path/to/Breezer` with the executable, on an interactive desktop. This creates one temporary profile, drives the embedded sidebar API, uses one loopback site for two named logins and an ordinary control, and relaunches with session restore. Check the printed first-request accounts and retain the output with the candidate commit. Repeat a close and reopen, a discard and wake, a cross-window drag, and a cancelled beforeunload manually. Measure additional processes and startup memory against the browser benchmark before release.
