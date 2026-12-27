# Named tab containers

This is the desktop source for `ardia-02`. The same-window path needs a rebuilt candidate. Keep the item open until the candidate passes the two-login test.

## Using the sidebar

Tab containers are off by default. Turn them on in **Settings → Layout → Sidebar tools → Tab containers**. Turning them off hides the button. Tabs already in a container stay in it and keep their storage.

Choose **Tab containers** above the space dock. Enter a name and colour, save, then choose **New blank tab**. Type an address in that tab. The button shows the active container’s name and colour. An existing container can be selected from any space in the same profile. **Regular tabs** refers to this profile’s ordinary site storage.

**Open a copy** and **Move this tab** reopen the full current address in the chosen container. If the address includes a query or fragment, both actions stay disabled until you agree to include it. Changing the destination or reopening the picker resets that choice. A link can contain personal data and sign-in codes, even in its path. Use **New blank tab** to avoid transferring the address. Neither operation clones form data, opener, referrer, cookies, navigation history or the session storage namespace. Move requests a normal close only after Chromium accepts the new load. A failed load or cancelled unload may leave both tabs open. A started navigation does not guarantee a successful response.

Moves require an ordinary, unpinned, ungrouped and unsplit tab without edits, active capture, audio, calls, picture-in-picture or held locks. Use a copy when the original must stay open. Only settled HTTP(S) pages without embedded credentials or POST data and literal `about:blank` are eligible. A pending load or changed document invalidates the selection.

## Boundary and limits

Chromium 156.0.8078.47 supports `SiteInstance::CreateForFixedStoragePartition`. Each container has a local random UUID under the profile’s `breezercontainers` storage domain. The browser selects its persistent partition **before** creating WebContents. The overlay assigns the partition even to empty documents. Chromium’s navigation request and process swap code then carry the fixed configuration forward. When an extension navigates a named tab to `about:blank`, Chromium creates the initiating SiteInstance with the extension origin and the tab’s fixed partition. Main-frame navigation excludes reuse candidates from other partitions. An explicit page initiator and renderer-created windows, including noopener, retain the source partition. The overlay excludes this domain from extension garbage collection while all its tabs are closed.

Live drag moves retain the WebContents. Tab recreation on discard, session rebuild, incremental session writes, and recently closed tabs carry native identity. Session storage is associated with the matching partition in both directions. An invalid stored ID creates a fresh isolation context. The sidebar calls it **Unlisted container** if no local label matches. Losing the entire metadata record makes a tab indistinguishable from a regular tab.

- Names and colours stay in extension local storage, separately from site data. The picker allows twelve local containers, requires a distinct name and an explicit destination, and has no account discovery, deletion, rename or sync. A stale label never establishes the partition.
- History, permissions, password manager, downloads, extensions and the rest of the profile remain shared. This feature does not provide profile-level confidentiality.
- When a recently closed group or window contains a named tab, its entire affected group reopens as individual tabs from the native records. This also protects a mixed group with a regular tab first. Restoring one tab leaves a closed group closed, even for a regular tab, because a single record has no information about its siblings’ logins. A named tab always reopens outside its old group. The original saved group remains a separate URL-only entry.
- Ordinary New Tab commands, bookmarks, workspace entries, saved groups and other URL-only reconstructions have no container ID. Avoid using those paths to resume a login. Chromium session restore and recently closed tabs use native metadata. Validate any path that replaces native tabs with saved URLs separately.
- The current indicator lives in the expanded sidebar. Verify compact and horizontal layouts, server redirects, child windows, cross-site navigations, prerender, extension access, browsing-data clearing and recovery from interrupted session writes on the candidate. The storage domain persists even when no tab is open. A dedicated per-container erasure flow remains open.

## Integration

The workspace overlay merges the container changes with tab group session restore. Native files use the workspace overlay’s existing copy and fingerprint checks. The extension ships the controls with the sidebar and loads the module only when both native methods are available.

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
             'content/public/browser/site_instance.h',
             'components/sessions/core/tab_restore_service_impl.cc']:
    fixture.fetch(path, cache=Path(os.environ['BREEZER_WORKSPACE_PRISTINE']))
PY
python3 tests/containers_test.py -v
export PLAYWRIGHT_BROWSERS_PATH="$PWD/build/pw-browsers"
node --test tests/containers.test.mjs tests/ai/container-sidebar-browser.test.mjs
node tests/containers-native.mjs --fixture
```

The Python checks exercise real source anchors and repeat application with the pinned Helium patches. The sidebar tests use a simulated bridge. Fixture mode validates a loopback HTTP-only cookie, localStorage, sessionStorage and IndexedDB with two separate disposable Chromium profiles. None of these checks runs the new native code.

Run the workspace and AI overlay checks and build a candidate. Run `node tests/containers-native.mjs /absolute/path/to/Breezer` with the executable, on an interactive desktop. This creates one temporary profile, drives the embedded sidebar API, uses one loopback site for two named logins and an ordinary control, navigates through an extension-initiated blank page, reopens a closed tab and a window with a mixed group, and relaunches with session restore. Check the printed first-request accounts and retain the output with the candidate commit. Repeat a discard and wake, a cross-window drag, and a cancelled beforeunload manually. Measure additional processes and startup memory against the browser benchmark before release.
