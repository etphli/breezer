#!/usr/bin/env python3
"""Create a verified, compressed Breezer disk image from an existing app."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

import install_breezer

ROOT = Path(__file__).resolve().parent.parent
BACKGROUND = ROOT / "assets" / "dmg" / "background.tiff"
VOLUME_NAME = "Breezer"
MOUNT_POINT = Path("/Volumes") / VOLUME_NAME
# Finder window content in points. background.tiff is drawn for this size, with
# extra artwork below it in case the title bar is shorter than TITLE_BAR.
WINDOW_SIZE = (660, 400)
TITLE_BAR = 28
WINDOW_ORIGIN = (200, 140)
ICON_SIZE = 112
# Icon centres in window coordinates, matched to the wells in background.html.
LAYOUT = {"Breezer.app": (165, 204), "Applications": (495, 204)}
HIDDEN_ITEMS = (".background", ".VolumeIcon.icns")
# FinderInfo with kHasCustomIcon (0x0400) set, so Finder shows .VolumeIcon.icns.
CUSTOM_ICON_FINDER_INFO = "00" * 8 + "0400" + "00" * 22

# Finder records the window design in the volume's .DS_Store. A reopened window
# can fall back to Finder's default size and bars before .DS_Store is written,
# so the script arranges and closes it several times; lay_out_window checks.
FINDER_LAYOUT_SCRIPT = """
on arrange(theDisk, winBounds, iconSize, appPosition, linkPosition)
    tell application "Finder"
        set theWindow to container window of theDisk
        tell theWindow
            set current view to icon view
            set toolbar visible to false
            set statusbar visible to false
        end tell
        -- Hiding the bars resizes the window, so set the size once that settles.
        delay 0.5
        set bounds of theWindow to winBounds
        set viewOptions to icon view options of theWindow
        set arrangement of viewOptions to not arranged
        set icon size of viewOptions to iconSize
        set text size of viewOptions to 13
        set label position of viewOptions to bottom
        set shows item info of viewOptions to false
        set shows icon preview of viewOptions to true
        set background picture of viewOptions to file ".background:background.tiff" of theDisk
        set position of item "Breezer.app" of theDisk to appPosition
        set position of item "Applications" of theDisk to linkPosition
        set bounds of theWindow to winBounds
    end tell
end arrange

on run argv
    set volumeName to item 1 of argv
    set winBounds to {(item 2 of argv) as integer, (item 3 of argv) as integer, (item 4 of argv) as integer, (item 5 of argv) as integer}
    set iconSize to (item 6 of argv) as integer
    set appPosition to {(item 7 of argv) as integer, (item 8 of argv) as integer}
    set linkPosition to {(item 9 of argv) as integer, (item 10 of argv) as integer}
    tell application "Finder"
        set theDisk to disk volumeName
        repeat 3 times
            open theDisk
            delay 1
            my arrange(theDisk, winBounds, iconSize, appPosition, linkPosition)
            update theDisk without registering applications
            delay 1
            close container window of theDisk
        end repeat
    end tell
end run
"""


def stage_window_assets(image_root, app):
    """Add the hidden background picture; return the app icon for the volume."""
    if not BACKGROUND.is_file():
        raise ValueError(f"Missing DMG background: {BACKGROUND}. Run script/render_dmg_background.sh.")
    icon = app / "Contents" / "Resources" / "app.icns"
    if not icon.is_file():
        raise ValueError(f"Breezer.app has no icon to use for the volume: {icon}")
    (image_root / ".background").mkdir()
    shutil.copyfile(BACKGROUND, image_root / ".background" / "background.tiff")
    return icon


def tree_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            total += os.lstat(os.path.join(root, name)).st_size
    return total


def attach(image, *options):
    result = subprocess.run([
        "/usr/bin/hdiutil", "attach", *options, "-noverify", "-noautoopen", "-plist", str(image),
    ], check=True, capture_output=True)
    for entity in plistlib.loads(result.stdout).get("system-entities", []):
        if entity.get("mount-point"):
            return entity["dev-entry"], Path(entity["mount-point"])
    raise ValueError(f"hdiutil did not mount {image.name}.")


def detach(device):
    for attempt in range(5):
        if subprocess.run(["/usr/bin/hdiutil", "detach", device], capture_output=True).returncode == 0:
            return
        time.sleep(1 + attempt)
    subprocess.run(["/usr/bin/hdiutil", "detach", device, "-force"], check=True, capture_output=True)


def window_bounds():
    left, top = WINDOW_ORIGIN
    width, height = WINDOW_SIZE
    return (left, top, left + width, top + TITLE_BAR + height)


def lay_out_window():
    (app_x, app_y), (link_x, link_y) = LAYOUT["Breezer.app"], LAYOUT["Applications"]
    subprocess.run([
        "/usr/bin/osascript", "-", VOLUME_NAME, *map(str, window_bounds()), str(ICON_SIZE),
        str(app_x), str(app_y), str(link_x), str(link_y),
    ], input=FINDER_LAYOUT_SCRIPT, text=True, check=True, capture_output=True)
    # Finder writes .DS_Store lazily, so wait until it holds the whole design.
    store = MOUNT_POINT / ".DS_Store"
    problems = ["Finder saved no layout"]
    for _ in range(60):
        if store.is_file():
            try:
                problems = layout_problems(store.read_bytes())
            except (ValueError, plistlib.InvalidFileException) as error:
                problems = [f"Finder is still writing .DS_Store: {error}"]  # retry
            if not problems:
                return
        time.sleep(0.5)
    raise ValueError(f"Finder did not save the DMG window layout ({'; '.join(problems)}). "
                     "Allow the terminal to control Finder and retry.")


def read_store(data):
    """Return {(name, code): value} from the live B-tree of a .DS_Store file.

    Freed blocks can still hold old records, so a byte search is not enough.
    Format: https://metacpan.org/dist/Mac-Finder-DSStore/view/DSStoreFormat.pod
    """
    try:
        return walk_store(data)
    except (IndexError, KeyError, UnicodeDecodeError, RecursionError) as error:
        raise ValueError(f"Not a complete .DS_Store file ({error!r}).") from error


def walk_store(data):
    def u32(offset):
        return int.from_bytes(data[offset:offset + 4], "big")

    if data[4:8] != b"Bud1" or u32(8) != u32(16):
        raise ValueError("Not a complete .DS_Store file.")
    root = u32(8) + 4
    count = u32(root)
    blocks = [u32(root + 8 + 4 * index) for index in range(count)]
    position = root + 8 + 4 * ((count + 255) // 256 * 256)
    directory = {}
    for _ in range(u32(position)):
        length = data[position + 4]
        directory[data[position + 5:position + 5 + length]] = u32(position + 5 + length)
        position += 5 + length

    def block(number):
        return (blocks[number] & ~0x1F) + 4

    records = {}

    def walk(node):
        start = block(node)
        right, position = u32(start), start + 8
        for _ in range(u32(start + 4)):
            if right:
                walk(u32(position))
                position += 4
            length = u32(position)
            name = data[position + 4:position + 4 + 2 * length].decode("utf-16-be")
            position += 4 + 2 * length
            code, kind = data[position:position + 4], data[position + 4:position + 8]
            position += 8
            if kind in (b"long", b"shor", b"type"):
                value, size = data[position:position + 4], 4
            elif kind == b"bool":
                value, size = data[position:position + 1], 1
            elif kind in (b"blob", b"ustr"):
                size = 4 + u32(position) * (2 if kind == b"ustr" else 1)
                value = data[position + 4:position + size]
            elif kind in (b"comp", b"dutc"):
                value, size = data[position:position + 8], 8
            else:
                raise ValueError(f"Unknown .DS_Store value type {kind!r}.")
            records[(name, code)] = value
            position += size
        if right:
            walk(right)

    walk(u32(block(directory[b"DSDB"])))
    return records


def layout_problems(data, private_paths=()):
    """Compare a saved .DS_Store with the intended window design."""
    store = read_store(data)
    problems = []
    for name, expected in LAYOUT.items():
        location = store.get((name, b"Iloc"))
        actual = tuple(int.from_bytes(location[i:i + 4], "big") for i in (0, 4)) if location else None
        if actual != expected:
            problems.append(f"{name} is at {actual}, expected {expected}")
    window = store.get((".", b"bwsp"))
    window = plistlib.loads(window) if window else {}
    # The path bar is a global Finder setting that .DS_Store cannot override;
    # background.html keeps its content clear of it instead.
    if window.get("ShowToolbar", True) or window.get("ShowStatusBar", True):
        problems.append("the toolbar or status bar is visible")
    size = re.fullmatch(r"\{\{-?\d+, -?\d+\}, \{(\d+), (\d+)\}\}", window.get("WindowBounds", ""))
    expected_size = (WINDOW_SIZE[0], WINDOW_SIZE[1] + TITLE_BAR)
    if not size or tuple(map(int, size.groups())) != expected_size:
        problems.append(f"the window is {window.get('WindowBounds')}, expected size {expected_size}")
    view = store.get((".", b"icvp"))
    view = plistlib.loads(view) if view else {}
    if view.get("backgroundType") != 2 or view.get("iconSize") != ICON_SIZE or (".", b"pBBk") not in store:
        problems.append("the background picture or icon size is missing")
    # The background alias records the path of the image Finder saw; match
    # whole POSIX and HFS (colon) paths so short user names do not misfire.
    for private in private_paths:
        forms = {private, private.strip("/").replace("/", ":")}
        if any(form.encode(codec) in data for form in forms for codec in ("utf-8", "utf-16-be")):
            problems.append("the layout records a local build path")
            break
    return problems


def build_designed_image(image_root, image, volume_icon):
    """Create a writable image, let Finder save its window design, then compress it."""
    if os.path.lexists(MOUNT_POINT):
        raise ValueError(f"Eject {MOUNT_POINT} first. Finder lays out the new image there.")
    # Finder's background alias records the writable image's path, so keep it
    # in a neutral temporary folder rather than under the user's home.
    neutral = Path(tempfile.mkdtemp(prefix="breezer-dmg-", dir="/private/tmp"))
    try:
        writable = neutral / "Breezer-rw.dmg"
        size_mb = tree_size(image_root) // (1024 * 1024) + 64
        subprocess.run([
            "/usr/bin/hdiutil", "create", "-volname", VOLUME_NAME, "-fs", "HFS+",
            "-srcfolder", str(image_root), "-format", "UDRW", "-size", f"{size_mb}m", str(writable),
        ], check=True, capture_output=True)
        lay_out_volume(writable, volume_icon)
        subprocess.run([
            "/usr/bin/hdiutil", "convert", str(writable), "-format", "UDZO",
            "-imagekey", "zlib-level=9", "-o", str(image),
        ], check=True, capture_output=True)
    finally:
        shutil.rmtree(neutral, ignore_errors=True)


def lay_out_volume(writable, volume_icon):
    # Mount at /Volumes/Breezer so the background bookmark Finder saves names the
    # same path people see, not this build's temporary folder.
    device, mountpoint = attach(writable, "-readwrite")
    try:
        if mountpoint != MOUNT_POINT:
            raise ValueError(f"The image mounted at {mountpoint}, expected {MOUNT_POINT}.")
        lay_out_window()
        # hdiutil -srcfolder skips .VolumeIcon.icns and Finder clears the
        # volume's custom-icon flag while it saves the layout, so add both last.
        shutil.copyfile(volume_icon, mountpoint / ".VolumeIcon.icns")
        subprocess.run(["/usr/bin/xattr", "-wx", "com.apple.FinderInfo", CUSTOM_ICON_FINDER_INFO, str(mountpoint)], check=True)
        subprocess.run(["/usr/bin/chflags", "hidden", *(str(mountpoint / name) for name in HIDDEN_ITEMS)], check=True)
        for name in (".fseventsd", ".Trashes"):
            shutil.rmtree(mountpoint / name, ignore_errors=True)
        subprocess.run(["/bin/sync"], check=True)
    finally:
        detach(device)


def check_designed_image(image, work):
    """Confirm the compressed image still carries the app, link and window design."""
    device, mountpoint = attach(image, "-readonly", "-nobrowse")
    try:
        missing = [name for name in ("Breezer.app", ".DS_Store", ".background/background.tiff", ".VolumeIcon.icns")
                   if not (mountpoint / name).exists()]
        if missing or os.readlink(mountpoint / "Applications") != "/Applications":
            raise ValueError(f"The DMG is missing part of its window design: {', '.join(missing) or 'Applications link'}")
        finder_info = subprocess.run(["/usr/bin/xattr", "-px", "com.apple.FinderInfo", str(mountpoint)],
                                     capture_output=True, text=True).stdout.split()
        if len(finder_info) != 32 or not int(finder_info[8], 16) & 0x04:
            raise ValueError("The DMG volume does not use its custom icon.")
        problems = layout_problems((mountpoint / ".DS_Store").read_bytes(), (str(work), str(Path.home())))
        if problems:
            raise ValueError(f"Finder saved an unexpected DMG layout: {'; '.join(problems)}.")
    finally:
        detach(device)


def resolve_paths(app_argument, output_argument):
    app_input = Path(app_argument).expanduser()
    if app_input.is_symlink():
        raise ValueError("The app path must point directly to a real Breezer.app directory.")
    try:
        app = app_input.resolve(strict=True)
    except OSError as error:
        raise ValueError(f"The app path does not exist: {app_input}") from error
    if app.name != "Breezer.app" or not app.is_dir():
        raise ValueError("The input must be a real Breezer.app directory.")

    output_input = Path(output_argument).expanduser()
    if not output_input.is_absolute():
        output_input = Path.cwd() / output_input
    if output_input.suffix.lower() != ".dmg" or output_input.name in ("", ".", ".."):
        raise ValueError("The output file must have a .dmg extension.")
    try:
        parent = output_input.parent.resolve(strict=True)
    except OSError as error:
        raise ValueError(f"The output directory must already exist: {output_input.parent}") from error
    if not parent.is_dir():
        raise ValueError(f"The output parent is not a directory: {parent}")
    output = parent / output_input.name
    checksum = Path(str(output) + ".sha256")

    if os.path.lexists(output):
        raise ValueError(f"Refusing to overwrite an existing output: {output}")
    if os.path.lexists(checksum):
        raise ValueError(f"Refusing to overwrite an existing checksum: {checksum}")
    if output == app or output.is_relative_to(app):
        raise ValueError("The DMG and checksum must be outside Breezer.app.")
    return app, output, checksum


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def package(app_argument, output_argument, verify_app=install_breezer.verify_app, update_manifest=None):
    if platform.system() != "Darwin":
        raise ValueError("DMG packaging requires macOS.")
    for executable in ("/usr/bin/ditto", "/usr/bin/hdiutil"):
        if not Path(executable).is_file():
            raise ValueError(f"Required macOS tool is missing: {executable}")

    app, output, checksum = resolve_paths(app_argument, output_argument)
    verify_app(app)
    identity = None
    if update_manifest is not None:
        update_manifest = Path(update_manifest).expanduser().absolute()
        if update_manifest.exists() or update_manifest.is_symlink():
            raise ValueError("Refusing to overwrite an update manifest.")
        identities = list(app.glob("Contents/Frameworks/*/Versions/*/Resources/breezer_ai/host/build-identity.json"))
        identities = {p.resolve() for p in identities}
        if len(identities) != 1:
            raise ValueError("App has no unique bundled build identity.")
        identity = json.loads(identities.pop().read_text())
        if len(identity.get("commit", "")) != 40 or any(c not in "0123456789abcdef" for c in identity["commit"]):
            raise ValueError("Invalid app commit.")
        if identity.get("dirty"):
            raise ValueError("Refusing to publish an update manifest for a build with uncommitted changes.")

    # Keep staging and the image on the output volume so final links are atomic.
    with tempfile.TemporaryDirectory(prefix=".breezer-dmg-", dir=output.parent) as temporary:
        work = Path(temporary)
        image_root = work / "image-root"
        image_root.mkdir()
        staged_app = image_root / "Breezer.app"
        subprocess.run(["/usr/bin/ditto", str(app), str(staged_app)], check=True)
        (image_root / "Applications").symlink_to("/Applications")
        verify_app(staged_app)

        volume_icon = stage_window_assets(image_root, staged_app)

        image = work / "Breezer.dmg"
        build_designed_image(image_root, image, volume_icon)
        subprocess.run(["/usr/bin/hdiutil", "verify", str(image)], check=True)
        check_designed_image(image, work)

        checksum_temp = work / "Breezer.dmg.sha256"
        checksum_temp.write_text(f"{sha256(image)}  {output.name}\n", encoding="utf-8")

        # Hard links create each final file without replacing a path created by
        # another process after the initial existence check.
        image_published = False
        try:
            os.link(image, output)
            image_published = True
            os.link(checksum_temp, checksum)
        except BaseException:
            if image_published:
                output.unlink(missing_ok=True)
            raise

    if update_manifest is not None:
        with update_manifest.open("x") as stream:
            json.dump({"schema": 1, "platform": "darwin-arm64", "commit": identity["commit"], "asset": output.name, "sha256": sha256(output)}, stream, indent=2)
            stream.write("\n")
    print(f"Created verified Breezer disk image: {output}")
    print(f"SHA-256 checksum: {checksum}")
    return output, checksum


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="Existing real Breezer.app directory")
    parser.add_argument("output", type=Path, help="New .dmg path; the parent directory must exist")
    parser.add_argument("--update-manifest", type=Path, help="Write breezer-update.json for the GitHub release")
    args = parser.parse_args()
    package(args.app, args.output, update_manifest=args.update_manifest)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        detail = (
            error.stderr.strip()
            if isinstance(error, subprocess.CalledProcessError) and error.stderr
            else str(error)
        )
        print(f"Breezer DMG: {detail}", file=sys.stderr)
        sys.exit(1)
