"""The password overlay refuses a hunk whose anchor appears more than once."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('password_overlay', ROOT / 'features/passwords/native-ui/apply.py')
overlay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(overlay)

NAME = 'components/example/feature.cc'
SECTION = (f'--- a/{NAME}\n+++ b/{NAME}\n@@ -2,3 +2,3 @@\n'
           ' int Setting() {\n-  return 0;\n+  return 1;\n }\n')
ANCHOR = 'int Setting() {\n  return 0;\n}\n'


class DuplicateAnchorTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='breezer-passwords-anchor-')
        self.addCleanup(temporary.cleanup)
        self.tree = Path(temporary.name)
        self.target = self.tree / NAME
        self.target.parent.mkdir(parents=True)

    def apply(self, **options):
        with patch.object(overlay, 'sections', return_value={NAME: SECTION}):
            return overlay.apply(self.tree, **options)

    def test_repeated_anchor_is_refused_before_any_write(self):
        original = '// header\n' + ANCHOR + '\n// copy\n' + ANCHOR
        self.target.write_text(original)
        for check in (False, True):
            with self.subTest(check=check), self.assertRaisesRegex(ValueError, 'Ambiguous overlay anchor'):
                self.apply(check=check)
            self.assertEqual(self.target.read_text(), original)

    def test_anchor_inside_a_longer_line_is_not_a_second_match(self):
        # Only whole lines count; "xint Setting() {" does not repeat the anchor.
        self.target.write_text('// header\n' + ANCHOR + 'x' + ANCHOR)
        self.assertEqual(self.apply(), 1)
        self.assertIn('return 1;', self.target.read_text())
        self.assertEqual(self.apply(), 0)
        self.assertEqual(self.apply(check=True), 0)


if __name__ == '__main__':
    unittest.main()
