#!/usr/bin/env python3
"""Prepare Linux component settings or package a trusted, built amd64 Breezer."""

import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import tarfile
import tempfile

from breezer_release import release_version

ROOT = Path(__file__).resolve().parents[1]
LINUX = ROOT / 'packaging/linux'
COMPONENT = ROOT / 'features/ai/extension'
REQUIRED = {
    'helium', 'chrome_sandbox', 'helium_crashpad_handler', 'chrome_100_percent.pak',
    'chrome_200_percent.pak', 'icudtl.dat', 'resources.pak', 'locales/en-US.pak',
    'v8_context_snapshot.bin', 'libEGL.so', 'libGLESv2.so',
}
OPTIONAL = {'libvulkan.so.1', 'libvk_swiftshader.so', 'vk_swiftshader_icd.json',
            'snapshot_blob.bin'}
EXECUTABLES = {'helium', 'helium_crashpad_handler', 'chrome_sandbox'}
# Chromium adds a grammatical gender to some translations, as in fr_FEMININE.pak.
LOCALE = r'[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*(?:_(?:FEMININE|MASCULINE|NEUTER))?\.pak'
DESKTOP = {
    'usr/bin/breezer': LINUX / 'breezer',
    'usr/share/applications/breezer.desktop': LINUX / 'breezer.desktop',
    'usr/share/icons/hicolor/128x128/apps/breezer.png': COMPONENT / 'icon128.png',
    'usr/share/doc/breezer/copyright': ROOT / 'LICENSE',
    'usr/share/doc/breezer/LICENSE.ungoogled_chromium': ROOT / 'LICENSE.ungoogled_chromium',
}


def linux_platform():
    original = (COMPONENT / 'platform.js').read_bytes()
    if original.count(b"PLATFORM = 'mac'") != 1:
        raise ValueError('Review changed platform.js before enabling Linux')
    return original.replace(b"PLATFORM = 'mac'", b"PLATFORM = 'linux'")


def prepare(tree):
    target = tree / 'components/breezer_ai/platform.js'
    if target.is_symlink() or not target.resolve().is_relative_to(tree.resolve()):
        raise ValueError('Unsafe component path')
    current = target.read_bytes()
    if current == linux_platform():
        return
    if current != (COMPONENT / 'platform.js').read_bytes():
        raise ValueError('Expected the freshly staged Breezer platform.js')
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        staged = Path(tmp) / 'platform.js'
        staged.write_bytes(linux_platform())
        staged.replace(target)


def check_resources(build):
    """Check GRIT v5 entries in the final repack, not just the source tree."""
    identity = (build / 'gen/base/version_info/version_info_values.h').read_text().splitlines()
    if ('#define PRODUCT_NAME "Breezer"' not in identity or
            f'#define HELIUM_PRODUCT_VERSION "{release_version(ROOT)}"' not in identity):
        raise ValueError('Expected native Breezer branding and release version')
    header = (build / 'gen/components/breezer_ai/resources/grit/breezer_ai_resources.h').read_text()
    expected = {
        'MANIFEST_JSON': (COMPONENT / 'manifest.json').read_bytes(),
        'PLATFORM_JS': linux_platform(),
        'RELEASE_INFO_JS': (COMPONENT / 'release-info.js').read_bytes(),
        'WORKSPACE_JS': (COMPONENT / 'workspace.js').read_bytes(),
    }
    with (build / 'resources.pak').open('rb') as pak:
        version, count, aliases = struct.unpack('<I4xHH', pak.read(12))
        if version != 5:
            raise ValueError('Expected GRIT v5 resources.pak')
        index = list(struct.iter_unpack('<HI', pak.read((count + 1) * 6)))
        alias_table = dict(struct.iter_unpack('<HH', pak.read(aliases * 4)))
        if len(index) != count + 1 or index[-1][1] != os.fstat(pak.fileno()).st_size:
            raise ValueError('Truncated resources.pak')
        entries = {key: i for i, (key, _) in enumerate(index[:-1])}
        for name, data in expected.items():
            match = re.search(rf'^#define IDR_BREEZER_AI_{name} ([0-9]+)$', header, re.M)
            if not match:
                raise ValueError(f'Missing Breezer resource ID for {name}')
            key = int(match[1])
            i = entries.get(key, alias_table.get(key, count))
            if i >= count or not 0 < index[i + 1][1] - index[i][1] <= len(data) + 1024:
                raise ValueError(f'Invalid Breezer resource for {name}')
            pak.seek(index[i][1])
            payload = pak.read(index[i + 1][1] - index[i][1])
            if payload.startswith(b'\x1f\x8b'):
                with gzip.GzipFile(fileobj=io.BytesIO(payload)) as compressed:
                    payload = compressed.read(len(data) + 1)
            if payload != data:
                raise ValueError(f'Built Linux {name} differs from this checkout')


def check_elf(header, length, name):
    if (len(header) != 64 or not header.startswith(b'\x7fELF\x02\x01\x01')
            or header[7] not in (0, 3) or header[16:18] not in (b'\x02\0', b'\x03\0')
            or header[18:24] != b'\x3e\0\x01\0\0\0'):
        raise ValueError(f'Expected x86-64 Linux ELF in {name}')
    offset = struct.unpack_from('<Q', header, 32)[0]
    size, entry, count = struct.unpack_from('<HHH', header, 52)
    if (size != 64 or entry != 56 or not count or offset < size
            or offset + count * entry > length):
        raise ValueError(f'Invalid ELF program headers in {name}')


def check_swiftshader(names):
    if ('libvk_swiftshader.so' in names) != ('vk_swiftshader_icd.json' in names):
        raise ValueError('Incomplete SwiftShader runtime')


def payload(build):
    files = dict(DESKTOP)
    locales = build / 'locales'
    if locales.is_symlink() or not locales.is_dir():
        raise ValueError('Missing or linked locales directory')
    names = REQUIRED | {name for name in OPTIONAL if os.path.lexists(build / name)}
    for path in locales.glob('*.pak'):
        if not re.fullmatch(LOCALE, path.name):
            raise ValueError(f'Unexpected locale {path.name}')
        names.add(f'locales/{path.name}')
    check_swiftshader(names)
    for name in sorted(names):
        path = build / name
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or not info.st_size:
            raise ValueError(f'Expected nonempty regular file for {name}')
        if name in EXECUTABLES or '.so' in name:
            with path.open('rb') as binary:
                check_elf(binary.read(64), info.st_size, name)
        files[runtime_path(name)] = path
    check_resources(build)
    return files


def runtime_path(name):
    return 'opt/breezer/' + ('chrome-sandbox' if name == 'chrome_sandbox' else name)


def file_mode(name):
    if name == 'opt/breezer/chrome-sandbox':
        return 0o4755
    if name == 'usr/bin/breezer' or Path(name).name in EXECUTABLES:
        return 0o755
    return 0o644


def write_tar(path, files):
    # Specify portable owner, modes and timestamps without chmod/chown on the host.
    dirs = {p.as_posix() for name in files for p in Path(name).parents if p != Path('.')}
    with path.open('xb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0,
                                               compresslevel=6) as compressed:
        with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
            for name in sorted(dirs | files.keys()):
                entry = tarfile.TarInfo('./' + name)
                entry.uname = entry.gname = 'root'
                if name in dirs:
                    entry.type = tarfile.DIRTYPE
                    entry.mode = 0o755
                    archive.addfile(entry)
                else:
                    entry.mode = file_mode(name)
                    with files[name].open('rb') as source:
                        entry.size = os.fstat(source.fileno()).st_size
                        archive.addfile(entry, source)


def write_deb(path, stage):
    # deb(5) requires common ar headers. BSD ar can emit incompatible extensions.
    with path.open('xb') as out:
        out.write(b'!<arch>\n')
        for name in ('debian-binary', 'control.tar.gz', 'data.tar.gz'):
            with (stage / name).open('rb') as member:
                size = os.fstat(member.fileno()).st_size
                if size >= 10**10:
                    raise ValueError('Debian archive member too large')
                out.write(f'{name:<16}{0:<12}{0:<6}{0:<6}{100644:<8}{size:<10}`\n'.encode('ascii'))
                shutil.copyfileobj(member, out)
                if size % 2:
                    out.write(b'\n')


def sha256(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def package(build, destination):
    if os.path.lexists(destination):
        raise FileExistsError(f'Choose a new destination directory: {destination}')
    version = release_version(ROOT)
    files = payload(build)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp)
        artifacts = stage / 'artifacts'
        artifacts.mkdir()
        size = sum((path.stat().st_size + 1023) // 1024 for path in files.values())
        (stage / 'control').write_text((LINUX / 'control').read_text().format(version=version, size=size))
        (stage / 'debian-binary').write_bytes(b'2.0\n')
        write_tar(stage / 'control.tar.gz', {'control': stage / 'control'})
        write_tar(stage / 'data.tar.gz', files)
        deb = artifacts / f'Breezer-v{version}-linux-amd64.deb'
        write_deb(deb, stage)
        deb.with_suffix('.deb.sha256').write_text(f'{sha256(deb)}  {deb.name}\n', encoding='ascii')
        artifacts.rename(destination)
    return destination / deb.name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('prepare').add_argument('tree', type=Path)
    build = commands.add_parser('package')
    build.add_argument('build', type=Path)
    build.add_argument('destination', type=Path)
    args = parser.parse_args()
    try:
        if args.action == 'prepare':
            prepare(args.tree)
        else:
            print(package(args.build, args.destination))
    except (ValueError, OSError, EOFError, struct.error) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
