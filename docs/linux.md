# Breezer for Linux

Breezer ships as a `.deb` for Debian and Ubuntu on x86-64, starting with 1.4.2. That version passed clean-install and desktop checks. An upgrade, a physical computer and a few other checks are [still outstanding](#evidence). Follow the [release policy](../RELEASE_POLICY.md) before each publication.

## Build from source

`script/linux/build_breezer.py` fetches pinned Chromium source, applies the Helium patches and the Breezer overlays, and compiles. Use an x86-64 Debian or Ubuntu host with at least 16 GB of memory. The 1.4.2 build used Ubuntu 24.04.5 with Python 3.12.3, Ninja 1.11.1, gperf 3.1, Bison 3.8.2, flex 2.6.4, zstd 1.5.5 and Pillow 10.2.0. Install those first. The packages come from the distribution and are not pinned.

```sh
sudo apt install git python3 python3-pil python3-requests ninja-build zstd gperf bison flex pkg-config desktop-file-utils
DIR="$HOME/breezer-linux"
python3 script/linux/build_breezer.py prepare --build-dir "$DIR"
python3 script/linux/build_breezer.py build --build-dir "$DIR" -j 8
python3 script/package_breezer_linux.py package "$DIR/src/out/Release" build/linux-candidate
```

[`upstream.linux.lock.json`](../upstream.linux.lock.json) pins the Helium Linux commit and the two Chromium archives. [`upstream.lock.json`](../upstream.lock.json) pins the shared Helium core. The `downloads.ini` and `deps.ini` files in those two commits hold the hashes of the remaining downloads.

Link-time optimization, profile-guided optimization and control-flow integrity are off, because linking with them needs more memory than the 16 GB build PC has. The sandbox is unaffected. Turn them on once a larger build host is available. The blocker runs without the [compiled filter lists](../features/performance/README.md), a Mac startup optimization, and uses the same lists.

## Package another tree

The builder above covers this section. Read it when packaging a tree prepared another way. Use Python 3.11 or newer, a trusted Linux build host and an isolated, clean checkout of the candidate commit. Record the commit, toolchain, GN args, engine revision and build logs. A full Linux Chromium checkout, Helium platform patches, Breezer branding, workspace, blocker, AI component and Linux GN configuration must already be available. The macOS preparation and signing scripts do not produce these inputs.

After staging the shared extension into `components/breezer_ai`, run the Linux preparation step **before** compiling. Repeat it if staging overwrites the component. It leaves the macOS updater and native helper disabled. Use a non-component Release build with an external V8 context snapshot, bundled ANGLE, Crashpad, sandbox helper and English locale. From the repository root with `SRC` pointing at the prepared tree, run

```sh
python3 script/package_breezer_linux.py prepare "$SRC"
(cd "$SRC" && autoninja -C out/Release chrome chrome_sandbox)
python3 script/package_breezer_linux.py package "$SRC/out/Release" build/linux-candidate
```

The [Helium Linux 0.20.1.1 patches](https://github.com/imputnet/helium-linux/blob/0.20.1.1/patches/helium/linux/rename-chrome-binary.patch) keep the `chrome` build target and emit `helium` and `helium_crashpad_handler`. Keep those filenames together. The launcher sets [`HELIUM_DESKTOP`](https://github.com/imputnet/helium-linux/blob/0.20.1.1/patches/helium/linux/change-chromium-branding.patch) to `breezer.desktop` and uses `breezer` for the window class and [Wayland app ID](https://github.com/chromium/chromium/blob/156.0.8078.47/chrome/browser/ui/views/frame/browser_native_widget_aura_linux.cc).

The destination must be new. Expect `Breezer-vVERSION-linux-amd64.deb` and its `.deb.sha256` sidecar. The version comes from the extension manifest and release metadata. Packaging checks the generated native identity, selected [GRIT resources](https://chromium.googlesource.com/chromium/src/+/HEAD/tools/grit/grit/format/data_pack.py) in the final pack and ELF headers. It packages only listed runtime files, locales, licenses, the existing 128 px Breezer icon, [launcher](../packaging/linux/breezer) and [desktop entry](../packaging/linux/breezer.desktop). These checks cannot attest the build or establish that its code runs.

All files in the [Debian archive](https://manpages.debian.org/bookworm/dpkg-dev/deb.5.en.html) are root-owned. Only the sandbox helper at `/opt/breezer/chrome-sandbox` has mode 4755. Review that helper against the trusted build before any install. Never package an untrusted output directory. There are no maintainer scripts, profile migrations, remote downloads or changes to system sandbox policy. The launcher supplies a dedicated [Chromium user data directory](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/user_data_dir.md) under `$XDG_CONFIG_HOME/breezer` or `~/.config/breezer`. An explicit user data directory takes precedence.

## Verify before installing

Obtain the expected SHA-256 from a separately authenticated build or release record. A sidecar alone can be replaced along with the package. Keep the candidate in a private directory. Use the matching source checkout and set `DEB` to the absolute package path, `VERSION` to the expected stable version and `DIGEST` to the trusted lowercase hash.

```sh
python3 script/verify_breezer_linux.py "$DEB" --version "$VERSION" --sha256 "$DIGEST"
dpkg-deb --info "$DEB"
dpkg-deb --contents "$DEB"
desktop-file-validate packaging/linux/breezer.desktop
```

The verifier reads the package via dpkg on Linux or bsdtar on macOS without extracting it. It checks the exact checksum record, name, Debian metadata, allowed paths, ownership and modes. On Linux, use `--installed` after installation to check dpkg status, architecture and version and compare each installed file against the package. Verify each older build with its own matching packaging sources if those have changed.

## Clean desktop and upgrade rehearsal

Only perform installation in an explicitly authorized, disposable amd64 desktop VM with no personal data or mounted host profiles. Take a VM snapshot first. Use Debian and Ubuntu images with normal sandbox policy. Record OS and display session versions and all command output. Install the test harness dependencies from the repository with Node 24 and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --prefix tests/ai`. The test launches the installed application under a regular account.

1. Check that Breezer is absent. Verify the candidate as above, review the apt simulation for dependency gaps and unexpected removals, then run the clean installation in the VM.

   ```sh
   apt -s install "$DEB"
   sudo apt install "$DEB"
   python3 script/verify_breezer_linux.py "$DEB" --version "$VERSION" --sha256 "$DIGEST" --installed
   BREEZER_TEST_CACHE=1 node tests/linux_desktop.mjs "$VERSION"
   ```

2. Check menu launch, desktop icon, window grouping, open-with for links and PDFs, private window and the actual default profile path in `chrome://version`. Check `chrome://sandbox`, absence of sandbox bypass flags and native Wayland on a Wayland session. Repeat on X11. Verify opt-in login launch via the desktop's startup applications settings, then remove that choice and log in again. Installation itself must leave login and default-browser choices alone.
3. On a second clean VM, install a verified earlier Breezer amd64 build. If no earlier Linux release exists, build an accurately versioned baseline from earlier source and label it as a rehearsal. Keep this separate from a released upgrade claim. Preserve a snapshot of the baseline with synthetic bookmarks, tabs and logins. Set `OLD` to the installed version and verify the new artifact before continuing.

   ```sh
   OLD="$(dpkg-query -W -f='${Version}' breezer)"
   python3 script/verify_breezer_linux.py "$DEB" --version "$VERSION" --sha256 "$DIGEST" --upgrade-from "$OLD"
   BREEZER_TEST_CACHE=1 node tests/linux_desktop.mjs "$OLD" "$VERSION"
   ```

   When the test pauses with all its windows closed, use another terminal in the VM to run the apt simulation, installation and installed verification from step 1. Confirm apt reports an upgrade of `breezer`. Resume the test. Check the separate baseline desktop profile and synthetic logins manually too.
4. Repeat with a corrupted copy. Verification must stop before apt. On a disposable snapshot, simulate startup failure by withholding a required runtime file, confirm failure and restore the complete pre-upgrade VM snapshot. Verify the baseline launches with its original data. Never open a migrated profile with an older executable. Record the recovery result before accepting rollback.

The [desktop test](../tests/linux_desktop.mjs) creates a private home and profile. It checks live renderer seccomp and no-new-privileges status, follows a loopback link, requires a blocked ad script with no request reaching the fixture, writes a pin through the packaged workspace store and checks its URL on relaunch and after upgrade. The optional cache run sends 640 MiB of loopback data and checks the observed HTTP disk cache after shutdown. Repeat on independent profiles and investigate path or accounting differences. Separately test dictionary download, interrupted download and retry, offline fallback, and a PDF link that opens a new tab with the PDF tab as opener. Record real native results, including any failures.

## Scope and integration

Run these checks without installing a package. The Python tests build synthetic archives and verify rejection cases. They never execute the fake ELF files.

```sh
python3 tests/linux_package_test.py -v
python3 tests/platform_cache_test.py -v
node --check tests/linux_desktop.mjs
```

The [Linux packaging workflow](../.github/workflows/linux-packaging.yml) runs on relevant pull requests and manual dispatch. It checks the desktop file, package commands, SHA-256 sidecar, dpkg metadata and unpacked fixture contents without installing Breezer. It checks the desktop harness syntax only. Reserve desktop tests for an authorized native runner.

## Evidence

Version 1.4.2 was built on 23 December 2026 from `4e2c31a3a69e3ed383c43dc41d5a03240b9a7240` plus the Linux builder: 57,213 steps and no failures. The package is 159,671,710 bytes with SHA-256 `1e8aecaaa84d19511a85af704f1dcf9e8c4cd1e07eab92b801f55ee99dd9fef9`. The tests ran as a regular account in new Ubuntu 24.04.5 and Debian 13 systems under WSL 2, with the Windows drives not mounted.

| Check, on both systems | Result |
| --- | --- |
| apt simulation, clean install and installed-file verification | Pass |
| `tests/linux_desktop.mjs` with the 640 MiB cache run, on X11 (Xvfb) and Wayland (Weston) | Pass |
| `tests/ai/sidebar-address-native.mjs` on X11 and Wayland | Pass |
| Menu entry launch, window class, default profile path, no sandbox bypass flag | Pass |
| First-run setup, settings, a page and a PDF in a new tab, checked in screenshots | Pass |
| Corrupted package | Rejected before install |
| Missing runtime file | Reported by the verifier, and Breezer does not start. A reinstall repairs it |
| Removal | Removes the app and keeps the profile |

`chrome://sandbox` reported an adequate sandbox on Ubuntu.

Outstanding acceptance checks:

- A physical Linux computer, a graphics card, sound, and the GNOME or KDE desktops.
- The upgrade rehearsal in step 3. 1.4.2 is the first Linux package, and no earlier baseline was built. Run it before the next release.
- Login launch, dictionary download and interrupted downloads.

WSLg, the display built into Windows, crashed in its own `weston` process during these tests and showed no frames. Use Xvfb or a separate Weston there.

Record the source SHA, OS, architecture, package digest, dpkg output and sandbox status for each native run. Keep fixture archives out of release assets. Updates are manual: download the new package and install it over the old one. There is no signed apt repository, nightly channel, delta update, automatic rollback, AppImage, RPM, Arch or Flatpak package.
