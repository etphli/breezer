#!/usr/bin/env python3
"""Check a Breezer .deb against an independent digest, optionally compare installed files."""

import argparse
import hashlib
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile

import package_breezer_linux as linux


def version_tuple(version):
    if not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version):
        raise ValueError(f'Invalid stable version: {version}')
    return tuple(map(int, version.split('.')))


def read_tar(deb, kind, visit):
    # Use dpkg's own parser on Linux and libarchive on the Mac packaging host.
    if sys.platform == 'linux':
        option = '--ctrl-tarfile' if kind == 'control' else '--fsys-tarfile'
        command = ['dpkg-deb', option, str(deb)]
    else:
        command = ['bsdtar', '-xOf', str(deb), f'{kind}.tar.gz']
    seen = set()
    with subprocess.Popen(command, stdout=subprocess.PIPE) as proc:
        with tarfile.open(fileobj=proc.stdout, mode='r|*') as archive:
            for item in archive:
                name = item.name.removeprefix('./')
                if (not name or name in seen or item.uid or item.gid or
                        not (item.isdir() or item.isreg())):
                    raise ValueError(f'Unexpected {kind} entry: {item.name}')
                seen.add(name)
                visit(name, item, archive.extractfile(item) if item.isreg() else None)
        while proc.stdout.read(65536):
            pass
        if proc.wait():
            raise ValueError(f'Failed to read {kind} archive')
    return seen


def verify(deb, version, digest, *, previous=None, installed=False):
    target_version = version_tuple(version)
    if previous is not None and version_tuple(previous) >= target_version:
        raise ValueError('Upgrade requires a newer stable version')
    if (deb.name != f'Breezer-v{version}-linux-amd64.deb' or deb.is_symlink()
            or not deb.is_file()):
        raise ValueError('Expected a versioned amd64 Breezer package')
    deb = deb.absolute()
    sidecar = deb.with_suffix('.deb.sha256')
    if (not re.fullmatch('[0-9a-f]{64}', digest) or sidecar.is_symlink()
            or sidecar.read_bytes() != f'{digest}  {deb.name}\n'.encode()
            or linux.sha256(deb) != digest):
        raise ValueError('SHA-256 or checksum filename mismatch')

    if sys.platform != 'linux':
        entries = subprocess.check_output(['bsdtar', '-tf', str(deb)]).splitlines()
        if (entries != [b'debian-binary', b'control.tar.gz', b'data.tar.gz'] or
                subprocess.check_output(['bsdtar', '-xOf', str(deb), 'debian-binary']) != b'2.0\n'):
            raise ValueError('Invalid Debian archive')
    if installed:
        identity = subprocess.check_output(
            ['dpkg-query', '-W', '-f=${Status} ${Version} ${Architecture}', 'breezer'], text=True)
        if identity != f'install ok installed {version} amd64':
            raise ValueError(f'Unexpected installed Breezer: {identity}')

    required = {linux.runtime_path(n) for n in linux.REQUIRED}
    allowed = required | {linux.runtime_path(n) for n in linux.OPTIONAL} | linux.DESKTOP.keys()
    files = set()
    directories = set()
    size = 0

    def check_data(name, item, stream):
        nonlocal size
        if item.isdir():
            if item.mode != 0o755:
                raise ValueError(f'Unexpected directory permissions: {name}')
            directories.add(name)
            return
        if name not in allowed and not re.fullmatch(
                r'opt/breezer/locales/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\.pak', name):
            raise ValueError(f'Unexpected runtime file: {name}')
        if not item.size or item.mode != linux.file_mode(name):
            raise ValueError(f'Invalid payload size or permissions: {name}')
        files.add(name)
        size += (item.size + 1023) // 1024
        if Path(name).name in linux.EXECUTABLES | {'chrome-sandbox'} or '.so' in name:
            # Leave the stream positioned at byte zero for the installed-file comparison.
            linux.check_elf(stream.peek(64)[:64], item.size, name)
        digest = hashlib.file_digest(stream, 'sha256').hexdigest() if installed or name in linux.DESKTOP else None
        if name in linux.DESKTOP and digest != linux.sha256(linux.DESKTOP[name]):
            raise ValueError(f'Unexpected desktop integration: {name}')
        if installed:
            target = Path('/') / name
            info = target.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_gid
                    or stat.S_IMODE(info.st_mode) != item.mode or info.st_size != item.size
                    or linux.sha256(target) != digest):
                raise ValueError(f'Installed file differs from package: {name}')

    read_tar(deb, 'data', check_data)
    linux.check_swiftshader({name.removeprefix('opt/breezer/') for name in files})
    missing = (required | linux.DESKTOP.keys()) - files
    if missing:
        raise ValueError(f'Missing package files: {sorted(missing)}')
    if directories != {str(p) for name in files for p in Path(name).parents if p != Path('.')}:
        raise ValueError('Unexpected package directories')

    def check_control(name, item, stream):
        expected = (linux.LINUX / 'control').read_text().format(version=version, size=size).encode()
        if (name != 'control' or not item.isreg() or item.mode != 0o644
                or item.size != len(expected) or stream.read() != expected):
            raise ValueError(f'Unexpected Debian control metadata or maintainer script: {name}')

    if read_tar(deb, 'control', check_control) != {'control'}:
        raise ValueError('Missing Debian control metadata')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('deb', type=Path)
    parser.add_argument('--sha256', required=True, help='Trusted digest from the release record')
    parser.add_argument('--version', default=linux.release_version(linux.ROOT))
    parser.add_argument('--upgrade-from', help='Require a strictly newer package than this version')
    parser.add_argument('--installed', action='store_true', help='Also compare installed dpkg files')
    args = parser.parse_args()
    try:
        verify(args.deb, args.version, args.sha256, previous=args.upgrade_from, installed=args.installed)
    except (ValueError, OSError, EOFError, tarfile.TarError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(f'Checked Breezer {args.version} amd64 package and SHA-256' +
          (' and installed files' if args.installed else ''))


if __name__ == '__main__':
    main()
