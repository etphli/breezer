"""Exercise the Mac integration against the pinned Chromium + Helium donor."""

import argparse
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'script'))
import apply_breezer_webkit as webkit
import check_ai_overlay as fixture


class Overlay(unittest.TestCase):
    offline = False

    def test_apply(self):
        with tempfile.TemporaryDirectory() as directory:
            tree = Path(directory)
            fixture.prepare(tree, offline=self.offline, wanted_paths=webkit.PATCHES)
            menu = tree / webkit.COCOA / 'main_menu_builder.mm'
            storage = tree / webkit.PROFILES / 'profile_attributes_storage.cc'
            original = storage.read_text()
            before = menu.read_bytes()
            self.assertNotIn(b'BZAddBrowserWebKitCommands', before)
            with self.assertRaises(ValueError):
                webkit.apply(tree, check=True)
            storage.write_text(original.replace('OnProfileWillBeRemoved', 'Changed'))
            with self.assertRaises(ValueError):
                webkit.apply(tree)
            self.assertEqual(menu.read_bytes(), before)
            storage.write_text(original)
            self.assertEqual(webkit.apply(tree), len(webkit.PATCHES) + len(webkit.FILES))
            self.assertEqual(webkit.apply(tree), 0)
            self.assertEqual(webkit.apply(tree, check=True), 0)
            for name, source in webkit.FILES.items():
                self.assertEqual((tree / name).read_bytes(), source.read_bytes())
            tabs = menu.read_text().split('NSMenuItem* BuildTabMenu(')[1].split('NSMenuItem* BuildHelpMenu(')[0]
            self.assertLess(tabs.index('if (is_pwa)'), tabs.index('BZAddBrowserWebKitCommands'))
            self.assertLess(tabs.index('BZAddBrowserWebKitCommands'), tabs.index('return item;'))
            self.assertIn('BZRemoveWebKitProfile', storage.read_text())
            for notification in ('NotifyIsSigninRequiredChanged', 'NotifyProfileIsManagedChanged'):
                method = storage.read_text().split('ProfileAttributesStorage::' + notification + '(')[1].split('\n}')[0]
                self.assertEqual(method.count('BZCloseWebKitWindows(profile_path.value().c_str());'), 1)
                self.assertNotIn('BZRemoveWebKitProfile', method)
            for folder in (webkit.COCOA, webkit.PROFILES):
                self.assertEqual((tree / folder / 'BUILD.gn').read_text().count(
                    '//chrome/browser/ui/breezer_webkit:webkit_host'), 1)
            adapter = tree / webkit.COCOA / 'WebKitBrowser.mm'
            adapter.write_text('local edit')
            with self.assertRaises(ValueError):
                webkit.apply(tree)
            self.assertEqual(adapter.read_text(), 'local edit')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', action='store_true')
    Overlay.offline = parser.parse_args().offline
    unittest.main(argv=[sys.argv[0]])
