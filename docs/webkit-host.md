# WebKit host for macOS

The [Mac build](../script/build_and_run.sh) applies and verifies the [WebKit overlay](../script/apply_breezer_webkit.py) after the workspace overlay. On macOS 14 or later the Tabs menu offers **Open in WebKit…** and **Open in Temporary WebKit…**. Each opens a separate AppKit window after confirmation. The default engine remains Chromium. Keep `ardia-29` and `ardia-30` open until integrated browser testing and media acceptance are complete.

## Window ownership and storage

The [native adapter](../features/webkit/WebKitBrowser.mm) accepts settled HTTP(S) tabs in unlocked regular profiles. Managed, child, private and named-container sources are excluded. The host further limits HTTP to loopback. The sheet shows the destination and defaults to Cancel. The source window, active document and address must still match when the user accepts.

Regular windows use a separate WebKit data store identified by a local UUID bound to the profile path and creation time. Returning to Chromium requires another confirmation and opens a fresh tab. Temporary windows start with empty storage and disable the return command. Handoffs pass only the reviewed URL. Chromium cookies, form bodies, extensions and filter lists do not transfer.

Closing the source window also closes its WebKit windows. The [menu controller](../features/webkit/WebKitMenu.m) cancels pending reviews on profile lock or a change of management status and closes that profile’s windows. Profile removal schedules deletion of the named store, with pending removals retried on the next launch.

## Site and media behavior

The host accepts HTTPS and HTTP loopback at localhost, 127.0.0.1 or [::1]. It checks actions and responses, rejects URL credentials, new windows, download actions and unshowable responses, and keeps system certificate handling. The policy applies to frame navigations. It does not filter all subresource schemes or replace browser network policy.

Pass a reviewed array of up to 1,000 DNS names to block for the entire tab, including subdomains and top-level requests. An empty array means no extra blocking. A nonempty list must compile before any load. The compiled list uses a unique scratch directory removed after compilation. This is a snapshot. Recreate the tab to apply changes. Chromium’s [filter lists](../features/ai/extension/filter-lists.js) have initiator and resource restrictions. Do not silently expand those grants into tab-wide blocks.

The Page menu can pause media, request Picture in Picture on a supported playing main-document video, print or enable inspection through Safari’s Develop menu. A main-document playback error displays advice. File selection uses a native sheet for individual files requested by the active main frame. Camera and microphone requests are denied. No notification bridge, credential or card provider, save prompts, session migration, automatic streaming routes, protected-media integration or DRM support is claimed. Sign in separately. System and service restrictions apply.

## Verification

Run `python3 script/test_webkit.py` on a Mac with a GUI session, Python 3 and a current macOS SDK. The [runner](../script/test_webkit.py) builds a temporary application under the ignored build directory, assigns a fresh bundle ID and home, serves loopback fixtures and removes the scratch directory. A nonactivating panel hosts the silent audio test. The [native tests](../tests/webkit/HostTests.m) run in two processes to exercise restart. The first closes the tab and allows two seconds for WebKit to write data before exiting. An abrupt exit during fixture development lost the last write, so this check covers normal shutdown only.

On Apple Silicon macOS 26.7.3 the checks covered persisted engine choice and local storage, domain precedence, invalid URLs, simulated consent and stale handoff, separate named and temporary stores, blocked script versus control, text input, inspection state, print operation creation, permission refusal, history, redirect rejection, actual audio progress and pause, unsupported media and deletion. Reopening a removed UUID exposed a surviving session cookie during development. The host now retains the named store for the profile lifetime, purges it before release and retries removal for up to four seconds of backoff while the network process releases it.

Run `python3 script/test_webkit.py --menu` to exercise the actual AppKit consent buttons with a simulated Chromium source. Run `python3 tests/webkit/overlay_test.py --offline` with the pinned source cache to verify staging and reapplication.

Before release, build and run the integrated browser. Verify native sheet clicks, tab switching and lock races, authorized file selection and cancellation, print output, Safari inspection, video PiP entry and exit, policy enforcement and authorized service playback on supported hardware. The fixture substitutes consent responses and rejected permission inputs. It supplies no evidence for protected playback, autofill, notifications, the full browser build or whole-browser performance.
