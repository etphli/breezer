"""Regressions for Windows payload staging, the memory update and unattended build launchers."""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'script/windows'))
import stage_breezer_ai  # noqa: E402

spec = importlib.util.spec_from_file_location('memory_update', ROOT / 'script/windows/apply-memory-update.py')
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class StagingLinkTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='breezer-stage-links-')
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)
        self.feature = self.work / 'feature'
        (self.feature / 'host').mkdir(parents=True)
        (self.feature / 'windows').mkdir()
        for name in stage_breezer_ai.assistant.MODULES:
            (self.feature / 'host' / name).write_text('fixture module')
        (self.feature / 'host/main.mjs').write_text('fixture host')
        (self.feature / 'windows/native-host-manifest.json').write_text('{}')
        self.node = b'dummy runtime'
        (self.feature / 'runtime.lock.json').write_text(json.dumps({'distributions': {
            'win-x64': {'filename': 'fake.zip', 'exe_sha256': hashlib.sha256(self.node).hexdigest()}}}))
        self.archive = self.work / 'fake.zip'
        with ZipFile(self.archive, 'w') as data:
            data.writestr('fake/node.exe', self.node)
            data.writestr('fake/LICENSE', 'dummy license')
        self.output = self.work / 'payload'
        (self.output / 'breezer_ai').mkdir(parents=True)

    def stage(self):
        with patch.object(stage_breezer_ai, 'FEATURE', self.feature), \
             patch.object(stage_breezer_ai, 'download_runtime', return_value=self.archive):
            stage_breezer_ai.stage(self.output, self.work / 'cache')

    def test_linked_runtime_directory_is_refused_without_writing_through_it(self):
        unrelated = self.work / 'unrelated'
        unrelated.mkdir()
        (unrelated / 'node.exe').write_bytes(b'existing unrelated bytes')
        (self.output / 'breezer_ai/runtime').symlink_to(unrelated, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'linked path'):
            self.stage()
        self.assertEqual((unrelated / 'node.exe').read_bytes(), b'existing unrelated bytes')
        self.assertEqual(sorted(path.name for path in unrelated.iterdir()), ['node.exe'])
        self.assertFalse((self.output / 'breezer_ai/host').exists(), 'nothing is staged before the check')

    def test_linked_directory_above_the_payload_is_refused(self):
        root = self.work / 'source'
        unrelated = self.work / 'elsewhere'
        unrelated.mkdir()
        (root / 'components').mkdir(parents=True)
        (root / 'components/breezer_ai_windows').symlink_to(unrelated, target_is_directory=True)
        with patch.object(stage_breezer_ai, 'FEATURE', self.feature), \
             patch.object(stage_breezer_ai, 'download_runtime', return_value=self.archive):
            with self.assertRaisesRegex(ValueError, 'linked path'):
                stage_breezer_ai.stage(root / stage_breezer_ai.GN_PAYLOAD_DIRECTORY, self.work / 'cache', root=root)
        self.assertEqual(list(unrelated.iterdir()), [])

    def test_linked_source_root_is_refused(self):
        real = self.work / 'real-source'
        (real / 'components').mkdir(parents=True)
        root = self.work / 'source-link'
        root.symlink_to(real, target_is_directory=True)
        with patch.object(stage_breezer_ai, 'FEATURE', self.feature), \
             patch.object(stage_breezer_ai, 'download_runtime', return_value=self.archive):
            with self.assertRaisesRegex(ValueError, 'linked path'):
                stage_breezer_ai.stage(root / stage_breezer_ai.GN_PAYLOAD_DIRECTORY, self.work / 'cache', root=root)
        self.assertFalse((real / stage_breezer_ai.GN_PAYLOAD_DIRECTORY).exists())

    def test_unlinked_payload_still_stages(self):
        self.stage()
        self.assertEqual((self.output / stage_breezer_ai.NODE).read_bytes(), self.node)

    def test_windows_reparse_point_counts_as_link(self):
        reparse = types.SimpleNamespace(st_file_attributes=stage_breezer_ai.stat.FILE_ATTRIBUTE_REPARSE_POINT)
        with patch.object(stage_breezer_ai.os.path, 'islink', return_value=False), \
             patch.object(stage_breezer_ai.os, 'lstat', return_value=reparse):
            self.assertTrue(stage_breezer_ai.linked(self.output / 'breezer_ai/runtime'))
        plain = types.SimpleNamespace(st_file_attributes=0)
        with patch.object(stage_breezer_ai.os.path, 'islink', return_value=False), \
             patch.object(stage_breezer_ai.os, 'lstat', return_value=plain):
            self.assertFalse(stage_breezer_ai.linked(self.output / 'breezer_ai'))


class MemoryUpdateRaceTest(unittest.TestCase):
    def test_source_edit_after_validation_is_preserved(self):
        with tempfile.TemporaryDirectory(prefix='breezer-memory-race-') as directory:
            root = Path(directory)
            packet = root / 'packet'
            packet.mkdir()
            names = ('page-context.js', 'translation-content.js', 'workspace.js', 'workspace-sync.js', 'workspace-sync-model.js',
                     'workspace-store.js', 'newtab.js', 'panel.js', 'render-message.js', 'native-provider-transport.cc')
            updates, plan = {}, {'sourceChanges': {}}
            targets = {}
            for name in names:
                relative = ('chrome/browser/sync/breezer_sync/provider_transport.cc' if name.endswith('.cc')
                            else 'components/breezer_ai/' + name)
                target = root / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text('old ' + name)
                (packet / name).write_text('new ' + name)
                old = hashlib.sha256(('old ' + name).encode()).hexdigest()
                updates[name] = {'before': old, 'after': hashlib.sha256(('new ' + name).encode()).hexdigest()}
                plan['sourceChanges'][relative] = {'after': old}
                targets[name] = target
            (packet / 'memory-update.json').write_text(json.dumps({'resources': updates}))
            plan_path = root / 'plan.json'
            plan_path.write_text(json.dumps(plan))
            edited = targets['workspace.js']
            replace = migration.replace_bytes

            def edit_after_validation(path, content, **options):
                if path == plan_path.with_suffix('.json.before-memory-update.bak'):
                    edited.write_text('user edit during update')
                replace(path, content, **options)

            with patch.object(migration, 'replace_bytes', side_effect=edit_after_validation):
                with self.assertRaisesRegex(ValueError, 'Source changed during update'):
                    migration.apply(root, plan_path, packet)
            self.assertEqual(edited.read_text(), 'user edit during update')
            self.assertEqual(json.loads(plan_path.read_text()), plan, 'pins are not advanced')

            # An edit made while the replacement itself is written and synced is kept too.
            edited.write_text('old workspace.js')
            fsync = migration.os.fsync
            triggered = []
            def edit_during_sync(descriptor):
                fsync(descriptor)
                if not triggered and edited.with_suffix('.js.memory-update.tmp').exists():
                    triggered.append(True)
                    edited.write_text('user edit during sync')
            with patch.object(migration.os, 'fsync', side_effect=edit_during_sync):
                with self.assertRaisesRegex(ValueError, 'Source changed during update'):
                    migration.apply(root, plan_path, packet)
            self.assertTrue(triggered, 'the edit happened while the replacement was being synced')
            self.assertEqual(edited.read_text(), 'user edit during sync')
            self.assertEqual(json.loads(plan_path.read_text())['sourceChanges']['components/breezer_ai/workspace.js'], plan['sourceChanges']['components/breezer_ai/workspace.js'])


class UnattendedLauncherTest(unittest.TestCase):
    def test_non_finite_delays_are_rejected(self):
        with tempfile.TemporaryDirectory(prefix='breezer-unattended-args-') as directory:
            base = [sys.executable, '-B', str(ROOT / 'script/windows/unattended_build.py'),
                    '--output', directory, '--worker', str(Path(directory) / 'worker.py'),
                    '--worker-state', str(Path(directory) / 'state.json')]
            for flag, value in (('--retry-delay', 'inf'), ('--retry-delay', 'nan'), ('--stop-grace', 'inf'), ('--stop-grace', 'nan')):
                with self.subTest(flag=flag, value=value):
                    result = subprocess.run(base + [flag, value], capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertIn('finite', result.stderr)
                    self.assertFalse((Path(directory) / '.breezer-checkpoints').exists())

    def test_powershell_launcher_fails_when_wsl_is_missing_or_cannot_start(self):
        # PowerShell cannot run here; check the launch contract in the source.
        source = (ROOT / 'script/windows/continue-pc-browser-unattended.ps1').read_text()
        resolve = source.index('Get-Command -Name wsl.exe')
        relaxed = source.index("$ErrorActionPreference = 'Continue'")
        self.assertLess(resolve, relaxed, 'wsl.exe is resolved while errors still stop the script')
        self.assertRegex(source[resolve:relaxed], r'-ErrorAction Stop')
        self.assertIsNone(re.search(r'^\s*wsl\.exe\b', source, re.MULTILINE), 'launch uses the resolved path')
        self.assertIn('& $wsl ', source)
        self.assertLess(source.index('$global:LASTEXITCODE = $null'), source.index('& $wsl '))
        self.assertRegex(source, r'if \(\$null -eq \$LASTEXITCODE\) \{ exit 1 \}\s*exit \$LASTEXITCODE\s*$')


if __name__ == '__main__':
    unittest.main()
