#!/usr/bin/env python3
"""Stage the Mac Tabs menu, window host and profile hooks in prepared Chromium."""

import argparse
import hashlib
import os
from pathlib import Path
import tempfile

from apply_breezer_workspace import _reject_symlinks, source_file

HOST = Path(__file__).resolve().parents[1] / 'features/webkit'
COCOA = 'chrome/browser/ui/cocoa/'
PROFILES = 'chrome/browser/profiles/'
TARGET = 'chrome/browser/ui/breezer_webkit/'
FILES = {TARGET + name: HOST / name for name in (
    'BUILD.gn', 'BreezerWebKit.h', 'BreezerWebKit.m', 'WebKitMenu.h',
    'WebKitMenu.m', 'WebKitLifecycle.h')}
FILES.update({COCOA + name: HOST / name for name in ('WebKitBrowser.h', 'WebKitBrowser.mm')})

# Each anchor and inserted line must be unique, including on reapplication.
PATCHES = {
    COCOA + 'main_menu_builder.mm': [
        ('#import "chrome/browser/ui/cocoa/main_menu_builder.h"\n',
         '#import "chrome/browser/ui/cocoa/WebKitBrowser.h"\n'),
        ('  // clang-format on\n', '  BZAddBrowserWebKitCommands(item.submenu);\n',
         'NSMenuItem* BuildTabMenu(', 'NSMenuItem* BuildHelpMenu('),
    ],
    COCOA + 'BUILD.gn': [
        ('    "main_menu_builder.mm",\n', '    "WebKitBrowser.h",\n    "WebKitBrowser.mm",\n'),
        ('    "//chrome/browser/ui:browser_command_controller",\n',
         '    "//chrome/browser/policy",\n'
         '    "//chrome/browser/ui/breezer_webkit:webkit_host",\n'
         '    "//chrome/browser/ui/tabs:tab_enums",\n'
         '    "//chrome/browser/ui/tabs:tab_strip",\n'
         '    "//content/public/common",\n'
         '    "//url",\n', 'source_set("cocoa") {', '  if (enable_updater) {'),
    ],
    PROFILES + 'BUILD.gn': [
        ('    "//chrome/browser/browsing_data",\n  ]\n',
         '\n  if (is_mac) {\n'
         '    public_deps += [ "//chrome/browser/ui/breezer_webkit:webkit_host" ]\n'
         '  }\n', 'source_set("profile_util_impl") {', 'source_set("profiles_extra_parts") {'),
    ],
    PROFILES + 'profile_attributes_storage.cc': [
        ('#include "build/build_config.h"\n',
         '#if BUILDFLAG(IS_MAC)\n'
         '#include "chrome/browser/ui/breezer_webkit/WebKitLifecycle.h"\n'
         '#endif\n'),
        ('    observer.OnProfileWillBeRemoved(profile_path);\n',
         '#if BUILDFLAG(IS_MAC)\n'
         '  BZRemoveWebKitProfile(profile_path.value().c_str());\n'
         '#endif\n'),
        ('    observer.OnProfileSigninRequiredChanged(profile_path);\n',
         '#if BUILDFLAG(IS_MAC)\n'
         '  BZCloseWebKitWindows(profile_path.value().c_str());\n'
         '#endif\n'),
        ('    observer.OnProfileIsManagedChanged(profile_path);\n  }\n',
         '#if BUILDFLAG(IS_MAC)\n'
         '  // Re-evaluate eligibility on the next explicit WebKit launch.\n'
         '  BZCloseWebKitWindows(profile_path.value().c_str());\n'
         '#endif\n'),
    ],
}


def fingerprint():
    digest = hashlib.sha256(Path(__file__).read_bytes())
    for name, path in sorted(FILES.items()):
        digest.update(name.encode() + b'\0' + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def transform(name, data):
    text = data.decode()
    for anchor, addition, *scope in PATCHES[name]:
        start, end = 0, len(text)
        if scope:
            if any(text.count(bound) != 1 for bound in scope):
                raise ValueError(f'Changed Mac source boundaries in {name}')
            start, end = (text.index(bound) for bound in scope)
        section = text[start:end]
        if section.count(anchor) != 1:
            raise ValueError(f'Changed Mac source anchor in {name}: {anchor!r}')
        if section.count(addition):
            if section.count(addition) != 1 or anchor + addition not in section:
                raise ValueError(f'Conflicting WebKit changes in {name}')
            continue
        text = text[:start] + section.replace(anchor, anchor + addition) + text[end:]
    return text.encode()


def apply(tree, check=False):
    tree = Path(tree).resolve()
    originals = {name: source_file(tree, name).read_bytes() for name in PATCHES}
    expected = {name: transform(name, data) for name, data in originals.items()}
    for name, source in FILES.items():
        path = _reject_symlinks(tree, name)
        expected[name] = source.read_bytes()
        if path.exists() and (not path.is_file() or path.read_bytes() != expected[name]):
            raise ValueError(f'Conflicting WebKit file: {name}')
        originals[name] = expected[name] if path.exists() else None

    changed = [name for name in expected if originals[name] != expected[name]]
    if check and changed:
        raise ValueError(f'Missing WebKit overlay: {changed}')
    for name in changed:
        path = _reject_symlinks(tree, name)
        if (path.read_bytes() if path.exists() else None) != originals[name]:
            raise ValueError(f'Source changed during WebKit preparation: {name}')
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
            tmp = Path(output.name)
            output.write(expected[name])
        try:
            tmp.chmod(path.stat().st_mode if path.exists() else 0o644)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    return len(changed)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tree', nargs='?', type=Path)
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--fingerprint', action='store_true')
    args = parser.parse_args()
    if args.fingerprint and not args.tree and not args.check:
        print(fingerprint())
    elif args.tree and not args.fingerprint:
        print(f'WebKit overlay verified, {apply(args.tree, args.check)} files updated.')
    else:
        parser.error('Provide a prepared source tree or --fingerprint')
