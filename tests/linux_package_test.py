"""Disposable amd64-shaped inputs. Never run the packaged ELF or install anything."""

import gzip
import json
import hashlib
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'script'))
import apply_breezer_workspace as workspace
import package_breezer_linux as linux
import verify_breezer_linux as verifier


def fixture(build, platform=None):
    elf = bytearray(120)
    elf[:7] = b'\x7fELF\x02\x01\x01'
    struct.pack_into('<HHIQQ', elf, 16, 3, 62, 1, 4096, 64)
    struct.pack_into('<HHH', elf, 52, 64, 56, 1)
    struct.pack_into('<II', elf, 64, 1, 5)
    # Model the Linux build independently of the packager's input list.
    executables = {'helium', 'helium_crashpad_handler', 'chrome_sandbox'}
    for name in executables | {
        'chrome_100_percent.pak', 'chrome_200_percent.pak', 'icudtl.dat', 'resources.pak',
        'locales/en-US.pak', 'locales/fr.pak', 'locales/pt-BR_FEMININE.pak', 'v8_context_snapshot.bin', 'libEGL.so',
        'libGLESv2.so', 'libvulkan.so.1',
    }:
        target = build / name
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(elf if name in executables or '.so' in name else b'fixture')
    identity = build / 'gen/base/version_info/version_info_values.h'
    identity.parent.mkdir(parents=True)
    identity.write_text('#define PRODUCT_NAME "Breezer"\n'
                        f'#define HELIUM_PRODUCT_VERSION "{linux.release_version(ROOT)}"\n')
    resources = {
        'MANIFEST_JSON': (linux.COMPONENT / 'manifest.json').read_bytes(),
        'PLATFORM_JS': platform or linux.linux_platform(),
        'RELEASE_INFO_JS': (linux.COMPONENT / 'release-info.js').read_bytes(),
        'WORKSPACE_JS': gzip.compress((linux.COMPONENT / 'workspace.js').read_bytes()),
    }
    header = build / 'gen/components/breezer_ai/resources/grit/breezer_ai_resources.h'
    header.parent.mkdir(parents=True)
    header.write_text(''.join(f'#define IDR_BREEZER_AI_{name} {i}\n' for i, name in enumerate(resources, 1)))
    offset = 12 + (len(resources) + 1) * 6
    table = bytearray(struct.pack('<I4xHH', 5, len(resources), 0))
    for i, data in enumerate(resources.values(), 1):
        table.extend(struct.pack('<HI', i, offset))
        offset += len(data)
    (build / 'resources.pak').write_bytes(table + struct.pack('<HI', 0, offset) + b''.join(resources.values()))


class LinuxPackageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.build = self.root / 'output with spaces'
        self.release = self.root / 'release'
        self.version = linux.release_version(ROOT)
        fixture(self.build)

    def test_component_can_use_settings_private_on_linux(self):
        name = 'chrome/common/extensions/api/_permission_features.json'
        before = b'{\n  "settingsPrivate": [{\n    "channel": "trunk"\n  }]\n}'
        after = workspace.transform(name, before)
        self.assertEqual(workspace.transform(name, after), after)
        entry, existing = json.loads(after.replace(b'// Breezer AI', b''))['settingsPrivate']
        self.assertEqual(existing, {'channel': 'trunk'})
        self.assertEqual(entry['allowlist'], [workspace.COMPONENT_ID_HASH])
        self.assertEqual(entry['location'], 'component')
        self.assertFalse(entry['component_extensions_auto_granted'])
        self.assertCountEqual(entry['platforms'], ['mac', 'win', 'linux'])

    def test_package_round_trip(self):
        (self.build / 'Default').mkdir()
        (self.build / 'Default/Login Data').write_bytes(b'never ship')
        deb = linux.package(self.build, self.release)
        digest = hashlib.sha256(deb.read_bytes()).hexdigest()
        self.assertEqual(deb.name, f'Breezer-v{self.version}-linux-amd64.deb')
        self.assertEqual(len(list(self.release.iterdir())), 2)
        self.assertEqual(deb.with_suffix('.deb.sha256').read_text(), f'{digest}  {deb.name}\n')
        verifier.verify(deb, self.version, digest, previous='1.3.7')
        modes = {}
        verifier.read_tar(deb, 'data', lambda name, item, stream: modes.update({name: item.mode}))
        self.assertEqual({name for name, mode in modes.items() if mode & 0o7000}, {'opt/breezer/chrome-sandbox'})
        self.assertEqual(modes['opt/breezer/chrome-sandbox'], 0o4755)
        self.assertEqual(modes['usr/bin/breezer'], 0o755)
        self.assertEqual(modes['opt/breezer/helium'], 0o755)
        self.assertEqual(modes['opt/breezer/helium_crashpad_handler'], 0o755)
        self.assertIn('opt/breezer/locales/fr.pak', modes)
        self.assertIn('opt/breezer/locales/pt-BR_FEMININE.pak', modes)
        self.assertIn('usr/share/icons/hicolor/128x128/apps/breezer.png', modes)
        self.assertFalse(any('Default' in path for path in modes))
        self.assertFalse((self.build / 'chrome_sandbox').stat().st_mode & 0o4000)
        (self.build / 'helium').chmod(0o777)
        self.assertEqual(deb.read_bytes(), linux.package(self.build, self.root / 'again').read_bytes())
        with self.assertRaises(FileExistsError):
            linux.package(self.build, self.release)

    def test_package_commands(self):
        command = [sys.executable, ROOT / 'script/package_breezer_linux.py', 'package', self.build, self.release]
        deb = Path(subprocess.check_output(command, text=True).strip())
        digest = hashlib.sha256(deb.read_bytes()).hexdigest()
        verify = [sys.executable, ROOT / 'script/verify_breezer_linux.py', deb, '--sha256', digest]
        subprocess.run([*verify, '--upgrade-from', '1.3.7'], check=True, capture_output=True)
        rejected = subprocess.run([*verify, '--upgrade-from', self.version], capture_output=True, text=True)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn('newer stable version', rejected.stderr)
        if sys.platform == 'linux':
            subprocess.run(['sha256sum', '--check', deb.name + '.sha256'], cwd=self.release, check=True)
            metadata = subprocess.check_output(
                ['dpkg-deb', '--show', '--showformat=${Package} ${Version} ${Architecture}', deb], text=True)
            self.assertEqual(metadata, f'breezer {self.version} amd64')
            unpacked = self.root / 'unpacked'
            subprocess.run(['dpkg-deb', '--extract', deb, unpacked], check=True)
            for name, path in linux.payload(self.build).items():
                self.assertEqual((unpacked / name).read_bytes(), path.read_bytes(), name)

    def test_prepare_only_staged_platform(self):
        target = self.root / 'components/breezer_ai/platform.js'
        target.parent.mkdir(parents=True)
        shutil.copyfile(linux.COMPONENT / 'platform.js', target)
        linux.prepare(self.root)
        linux.prepare(self.root)
        self.assertIn("PLATFORM = 'linux'", target.read_text())
        target.write_text('unrelated')
        with self.assertRaises(ValueError):
            linux.prepare(self.root)
        self.assertEqual(target.read_text(), 'unrelated')

    def test_reject_runtime_inputs_before_writing(self):
        mutations = {
            'branding': lambda p: (p / 'gen/base/version_info/version_info_values.h').write_text('Chromium'),
            'missing': lambda p: (p / 'icudtl.dat').unlink(),
            'arm': lambda p: (p / 'helium').write_bytes((p / 'helium').read_bytes().replace(b'\x3e', b'\xb7')),
            'sandbox': lambda p: (p / 'chrome_sandbox').write_bytes(b'#! /bin/sh'),
            'empty': lambda p: (p / 'chrome_100_percent.pak').write_bytes(b''),
            'truncated': lambda p: (p / 'libEGL.so').write_bytes((p / 'libEGL.so').read_bytes()[:64]),
            'link': lambda p: (p / 'locales/de.pak').symlink_to(self.build / 'helium'),
            'locale': lambda p: (p / 'locales/private info.pak').write_bytes(b'private'),
            'swiftshader': lambda p: (p / 'vk_swiftshader_icd.json').write_bytes(b'{}'),
            'resources': lambda p: (p / 'resources.pak').write_bytes(b'foreign browser'),
        }
        for case, change in mutations.items():
            with self.subTest(case=case):
                tree = self.root / case
                shutil.copytree(self.build, tree)
                change(tree)
                with self.assertRaises((ValueError, FileNotFoundError)):
                    linux.package(tree, self.release)
                self.assertFalse(self.release.exists())
        fixture(self.root / 'wrong-platform', (linux.COMPONENT / 'platform.js').read_bytes())
        with self.assertRaisesRegex(ValueError, 'PLATFORM_JS'):
            linux.package(self.root / 'wrong-platform', self.release)

    def test_reject_digest_drift_and_downgrade(self):
        deb = linux.package(self.build, self.release)
        digest = linux.sha256(deb)
        for old in [self.version, '99.0.0', '../1.0.0', '1.01.0', '1.0.0-beta']:
            with self.subTest(old=old), self.assertRaises(ValueError):
                verifier.verify(deb, self.version, digest, previous=old)
        with self.assertRaises(ValueError):
            verifier.verify(deb, '2.0.0', digest)
        with self.assertRaises(ValueError):
            verifier.verify(deb, self.version, '0' * 64)
        sidecar = deb.with_suffix('.deb.sha256')
        original = sidecar.read_bytes()
        sidecar.write_text(f'{digest}  unrelated.deb\n')
        with self.assertRaises(ValueError):
            verifier.verify(deb, self.version, digest)
        sidecar.write_bytes(original)
        with deb.open('ab') as package:
            package.write(b'tamper')
        with self.assertRaises(ValueError):
            verifier.verify(deb, self.version, digest)

    def test_reject_wrong_control_even_with_matching_digest(self):
        with patch.object(linux, 'release_version', return_value='9.9.9'), patch.object(linux, 'check_resources'):
            other = linux.package(self.build, self.release)
        deb = other.rename(self.release / f'Breezer-v{self.version}-linux-amd64.deb')
        digest = linux.sha256(deb)
        deb.with_suffix('.deb.sha256').write_text(f'{digest}  {deb.name}\n')
        with self.assertRaisesRegex(ValueError, 'control'):
            verifier.verify(deb, self.version, digest)

    def test_reject_unexpected_paths_and_bad_modes(self):
        for case in ['extra', 'mode']:
            with self.subTest(case=case):
                files = linux.payload(self.build)
                if case == 'extra':
                    files['etc/profile'] = linux.LINUX / 'breezer'
                mode = linux.file_mode
                with patch.object(linux, 'payload', return_value=files), patch.object(
                        linux, 'file_mode', lambda n: 0o755 if case == 'mode' and n.endswith('sandbox') else mode(n)):
                    deb = linux.package(self.build, self.root / case)
                with self.assertRaises(ValueError):
                    verifier.verify(deb, self.version, linux.sha256(deb))

    def test_verify_swiftshader_pair(self):
        library, config = 'libvk_swiftshader.so', 'vk_swiftshader_icd.json'
        shutil.copyfile(self.build / 'libEGL.so', self.build / library)
        (self.build / config).write_bytes(b'{}')
        complete = linux.package(self.build, self.release)
        verifier.verify(complete, self.version, linux.sha256(complete))
        for missing in (library, config):
            with self.subTest(missing=missing):
                files = linux.payload(self.build)
                del files['opt/breezer/' + missing]
                with patch.object(linux, 'payload', return_value=files):
                    deb = linux.package(self.build, self.root / missing)
                with self.assertRaisesRegex(ValueError, 'Incomplete SwiftShader'):
                    verifier.verify(deb, self.version, linux.sha256(deb))

    def test_reject_maintainer_scripts(self):
        original = linux.write_tar

        def with_postinstall(path, files):
            if 'control' in files:
                files['postinst'] = linux.LINUX / 'breezer'
            original(path, files)

        with patch.object(linux, 'write_tar', with_postinstall):
            deb = linux.package(self.build, self.release)
        with self.assertRaisesRegex(ValueError, 'postinst'):
            verifier.verify(deb, self.version, linux.sha256(deb))

    def test_installed_comparison_with_simulated_dpkg_and_root(self):
        deb = linux.package(self.build, self.release)
        digest = linux.sha256(deb)
        files = linux.payload(self.build)
        query = subprocess.check_output

        def dpkg(args, **kwargs):
            if args[0] == 'dpkg-query':
                return f'install ok installed {self.version} amd64'
            return query(args, **kwargs)

        class InstalledRoot:
            def __truediv__(self, name):
                source = files[name]
                metadata = SimpleNamespace(st_uid=0, st_gid=0, st_mode=0o100000 | linux.file_mode(name),
                                           st_size=source.stat().st_size)
                return SimpleNamespace(lstat=lambda: metadata, open=source.open)

        with patch.object(verifier.subprocess, 'check_output', dpkg), patch.object(
                verifier, 'Path', lambda path: InstalledRoot() if path == '/' else Path(path)):
            verifier.verify(deb, self.version, digest, installed=True)
            (self.build / 'helium').write_bytes(bytes(120))
            with self.assertRaisesRegex(ValueError, 'Installed file differs'):
                verifier.verify(deb, self.version, digest, installed=True)
            # --installed must still enforce architecture when disk and package agree.
            with patch.object(linux, 'payload', return_value=files):
                invalid = linux.package(self.build, self.root / 'invalid')
            with self.assertRaisesRegex(ValueError, 'x86-64 Linux ELF'):
                verifier.verify(invalid, self.version, linux.sha256(invalid), installed=True)

    def test_launcher_isolates_profile_and_preserves_arguments(self):
        script = (linux.LINUX / 'breezer').read_text()
        self.assertNotIn('sandbox', script)
        self.assertIn('exec /opt/breezer/helium ', script)
        # Check what the browser inherits, including which variables are exported.
        stub = """exec sh -c 'printf "%s\\n" "$CHROME_USER_DATA_DIR" "$HELIUM_DESKTOP" "$CHROME_WRAPPER" "$@"' helium"""
        launcher = script.replace('exec /opt/breezer/helium', stub)
        for config, expected in [('/tmp/test home', '/tmp/test home'), ('relative', '/fake/.config')]:
            result = subprocess.check_output(['sh', '-c', launcher, 'breezer', '--', 'https://example.test/a b'],
                                             env={'XDG_CONFIG_HOME': config, 'HOME': '/fake',
                                                  'CHROME_USER_DATA_DIR': '/unrelated'}, text=True)
            self.assertEqual(result.splitlines(), [expected + '/breezer', 'breezer.desktop', '/usr/bin/breezer',
                                                  '--class=breezer', '--', 'https://example.test/a b'])
        desktop = linux.LINUX / 'breezer.desktop'
        self.assertIn('StartupWMClass=breezer\n', desktop.read_text())
        self.assertIn('Exec=/usr/bin/breezer -- %U\n', desktop.read_text())
        if shutil.which('desktop-file-validate'):
            subprocess.run(['desktop-file-validate', desktop], check=True)


if __name__ == '__main__':
    unittest.main()
