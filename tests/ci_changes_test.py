import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'script'))
from ci_changes import BROWSERS, FULL, affected


class Selection(unittest.TestCase):
    def test_shared_or_unknown_inputs_run_everything(self):
        for path in ['upstream.lock.json', 'script/ci_changes.py', 'docs/update-queue.md',
                     'docs/upstream-originals/macos.md', '.github/workflows/checks.yml',
                     'tests/ai/new-fixture.mjs', 'script/benchmark_browsers.mjs', 'unknown']:
            self.assertEqual(affected(['README.md', path]), FULL)
        self.assertEqual(affected([]), FULL)

    def test_focused_changes_accumulate(self):
        self.assertEqual(affected(['docs/building-windows.md', 'README.md']), set())
        self.assertEqual(affected(['site/index.html', 'docs/website.md']), {'site'})
        self.assertEqual(affected(['tests/benchmark-shards.test.mjs']), {'unit'})
        self.assertIn('assistant-panel', affected(['features/ai/host/attachments.mjs']))
        self.assertEqual(affected(['tests/windows/build_breezer_test.py', 'site/lib/metrics.js']),
                         {'site', 'windows', 'tooling'})
        self.assertTrue({'unit', 'overlays', 'tooling', 'windows', *BROWSERS}
                        <= affected(['features/ai/extension/workspace.js']))
        self.assertTrue({'unit', 'windows', 'tooling'} <= affected(['features/ai/host/main.mjs']))

    def test_full_browser_matrix_matches_planner(self):
        workflow = (ROOT / '.github/workflows/checks.yml').read_text()
        matrix = re.search(r"fromJSON\(needs.changes.outputs.browsers \|\| '([^']+)'", workflow)
        self.assertEqual(json.loads(matrix[1]), list(BROWSERS))
        self.assertEqual(len(set(BROWSERS)), len(BROWSERS))

    def test_missing_parent_and_cross_directory_rename(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                subprocess.run(['git', '-c', 'user.name=CI', '-c', 'user.email=ci@example.org',
                                '-c', 'commit.gpgsign=false', *args], cwd=folder, check=True)

            def plan(**env):
                output = Path(folder) / 'output'
                output.write_text('')
                subprocess.run([sys.executable, ROOT / 'script/ci_changes.py'], cwd=folder,
                               env={**os.environ, **env, 'GITHUB_OUTPUT': str(output)}, capture_output=True, check=True)
                return output.read_text()

            git('init', '-q')
            (Path(folder) / 'source').write_text('test\n')
            git('add', 'source')
            git('commit', '-qm', 'base')
            self.assertIn('upstream=true', plan())
            base = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=folder, text=True).strip()
            self.assertIn('upstream=true', plan(CI_INCREMENTAL='1', CI_BASE=''))
            self.assertIn('upstream=true', plan(CI_INCREMENTAL='1', CI_BASE='0' * 40))
            self.assertIn('upstream=false', plan(CI_INCREMENTAL='1', CI_BASE=base))
            git('mv', 'source', 'README.md')
            git('commit', '-qm', 'rename')
            self.assertIn('upstream=true', plan())
            (Path(folder) / 'README.md').write_text('updated\n')
            git('commit', '-qam', 'docs')
            self.assertIn('browsers=[]', plan())
            self.assertIn('"translation"', plan(CI_FORCE_FULL='true'))
            head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=folder, text=True).strip()
            self.assertIn('"translation"', plan(CI_FORCE_FULL='true', CI_INCREMENTAL='1', CI_BASE=head))
            # The documentation commit must not hide an earlier source change.
            self.assertIn('upstream=true', plan(CI_INCREMENTAL='1', CI_BASE=base))


if __name__ == '__main__':
    unittest.main()
