#!/usr/bin/env python3
"""Bundle Breezer's private AI host and checksum-pinned Node runtime."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import plistlib
import shutil
import struct
import subprocess
import tarfile
import tempfile
import urllib.request
import assistant_component as assistant
from breezer_release import release_version


ROOT = Path(__file__).resolve().parent.parent
FEATURE = ROOT / "features/ai"
BUNDLE_ID = "io.github.etphli.breezer"
# Paths whose uncommitted changes make HEAD an inaccurate description of the build.
BUILD_INPUTS = ("features", "script", "upstream", "assets", "upstream.lock.json")


def git(*arguments):
    return subprocess.run(["git", *arguments], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def build_inputs_dirty():
    return bool(git("status", "--porcelain", "--untracked-files=all", "--", *BUILD_INPUTS).strip())


def copy_tracked_host(destination):
    """Stage the host and adjacent CLI from tracked inputs only."""
    host = FEATURE / "host"
    names = [name for name in git("ls-files", "-z", "--", "features/ai/host", "features/ai/cli").split("\0") if name]
    if not names:
        raise ValueError(f"No tracked AI host files under {host}.")
    for name in names:
        source = ROOT / name
        if not source.is_file():
            continue  # Deleted in the working tree; build_inputs_dirty() reports it.
        if source.is_symlink():
            raise ValueError(f"Unexpected symlink in AI host or CLI: {source}")
        target = destination.parent / source.relative_to(FEATURE)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)


def build_agent_peer(host, architecture):
    source = host / "agent-peer.m"
    if not source.exists():
        return
    if platform.system() == "Darwin":
        helper = host / "agent-peer"
        subprocess.run(["/usr/bin/xcrun", "clang", "-arch", {"arm64": "arm64", "x64": "x86_64"}[architecture],
                        "-mmacosx-version-min=11.0", "-O2", "-Wall", "-Wextra", "-Werror", "-fobjc-arc",
                        str(source), "-framework", "Foundation", "-framework", "Security", "-lbsm",
                        "-o", str(helper)], check=True)
        helper.chmod(0o755)
    source.unlink()


def verify_archive(archive, checksum):
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != checksum:
        raise ValueError(f"Node runtime checksum does not match its pin: {archive}")


def download_runtime(distribution, cache):
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / distribution["filename"]
    if archive.exists():
        verify_archive(archive, distribution["sha256"])
        return archive
    with tempfile.NamedTemporaryFile(dir=cache, prefix="node-", suffix=".part", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            with urllib.request.urlopen(distribution["url"], timeout=60) as response:
                shutil.copyfileobj(response, stream)
            stream.close()
            verify_archive(temporary, distribution["sha256"])
            temporary.replace(archive)
        finally:
            temporary.unlink(missing_ok=True)
    return archive


def unpack_runtime(archive, destination, distribution):
    verify_archive(archive, distribution["sha256"])
    prefix = distribution["filename"].removesuffix(".tar.gz")
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive, "r:gz") as source:
        for relative, output, limit in (("bin/node", "node", 200 * 1024 * 1024), ("LICENSE", "LICENSE", 2 * 1024 * 1024)):
            member = source.getmember(f"{prefix}/{relative}")
            if not member.isfile() or member.size > limit:
                raise ValueError(f"Invalid Node runtime archive member: {member.name}")
            with source.extractfile(member) as stream, (destination / output).open("wb") as target:
                shutil.copyfileobj(stream, target)
    (destination / "node").chmod(0o755)


def framework_resources(app):
    with (app / "Contents/Info.plist").open("rb") as stream:
        info = plistlib.load(stream)
    if info.get("CFBundleIdentifier") != BUNDLE_ID or info.get("CFBundleExecutable") != "Breezer":
        raise ValueError("Package the source-built Breezer app with its own bundle identity.")
    versions = app / "Contents/Frameworks/Breezer Framework.framework/Versions"
    resources = {path.resolve() for path in versions.glob("*/Resources") if path.is_dir()}
    if len(resources) != 1:
        raise ValueError("Expected exactly one Breezer framework version in the app bundle.")
    result = resources.pop()
    if not result.is_relative_to(app.resolve()):
        raise ValueError("The Breezer framework resources must stay inside the app bundle.")
    return result


def verify_memory_host(app, packet):
    manifest = json.loads((packet / 'host-update.json').read_text())
    if manifest.get('resource') != 'breezer_ai/host/protocol.mjs':
        raise ValueError('Unexpected host resource in memory packet')
    resources = manifest.get('hostResources')
    names = {path.name for path in (FEATURE / 'host').glob('*.mjs')}
    if not isinstance(resources, dict) or set(resources) != names or resources.get('protocol.mjs') != manifest['after']:
        raise ValueError('Unexpected native host resource set in memory packet')
    host = framework_resources(app) / 'breezer_ai/host'
    checked = {}
    archive = host / assistant.ARCHIVE
    packed = {}
    if archive.is_symlink():
        raise ValueError('Unexpected assistant archive link')
    if archive.exists():
        if not archive.resolve().is_relative_to(app.resolve()):
            raise ValueError('Assistant archive must remain inside the app')
        packed = assistant.unpack(archive)
    for name in sorted(names):
        if hashlib.sha256((packet / ('host-' + name)).read_bytes()).hexdigest() != resources[name]:
            raise ValueError('Host memory packet checksum mismatch: ' + name)
        installed = host / name
        if installed.is_symlink() or not installed.resolve().is_relative_to(app.resolve()):
            raise ValueError('Native host resource must remain inside the app')
        if name in packed:
            if installed.exists():
                raise ValueError('Unexpected loose assistant module: ' + name)
            content = packed[name].encode()
            installed = archive
        else:
            content = installed.read_bytes()
        if hashlib.sha256(content).hexdigest() != resources[name]:
            raise ValueError('Packaged native host does not match the tested memory change: ' + name)
        checked[name] = {'resource': str(installed), 'sha256': resources[name]}
    return {'resources': checked}


def arm64_macos_executable(data):
    if len(data) < 32:
        return False
    magic, cpu, subtype, kind, count, command_bytes, _, _ = struct.unpack_from("<8I", data)
    end = 32 + command_bytes
    # MH_MAGIC_64, CPU_TYPE_ARM64, and MH_EXECUTE.
    if ((magic, cpu, kind) != (0xFEEDFACF, 0x0100000C, 2) or subtype not in (0, 1)
            or end > len(data) or count > command_bytes // 8):
        return False
    offset = 32
    macos = False
    text_end = 0
    entry = None
    for _ in range(count):
        if offset + 8 > end:
            return False
        command, size = struct.unpack_from("<2I", data, offset)
        if size < 8 or size % 8 != 0 or offset + size > end:
            return False
        if command == 0x19:  # LC_SEGMENT_64
            if size < 72:
                return False
            file_offset, file_size = struct.unpack_from("<2Q", data, offset + 40)
            if file_offset + file_size > len(data):
                return False
            protections = struct.unpack_from("<2I", data, offset + 56)
            # Both maximum and initial VM protection must allow execution.
            if (data[offset + 8:offset + 24].rstrip(b"\0") == b"__TEXT"
                    and file_offset == 0 and all(mode & 4 for mode in protections)):
                text_end = file_size
        elif command == 0x32 and size >= 24:  # LC_BUILD_VERSION
            macos = struct.unpack_from("<I", data, offset + 8)[0] == 1
        elif command == 0x80000028 and size == 24:  # LC_MAIN
            entry = struct.unpack_from("<Q", data, offset + 8)[0]
        offset += size
    return offset == end and macos and entry is not None and end <= entry < text_end


def copy_rust_local_host(source, destination, architecture):
    if architecture != "arm64" or source.is_symlink() or not source.is_file():
        raise ValueError("The Rust local host requires an arm64 macOS executable.")
    data = source.read_bytes()
    if not arm64_macos_executable(data):
        raise ValueError("The Rust local host requires an arm64 macOS executable.")
    destination.write_bytes(data)
    destination.chmod(0o755)

def package(app, architecture, cache, memory_packet=None, rust_local_host=None):
    version = release_version(ROOT)
    lock = json.loads((FEATURE / "runtime.lock.json").read_text())
    archive = download_runtime(lock["distributions"][architecture], cache)
    resources = framework_resources(app)
    with tempfile.TemporaryDirectory(prefix=".breezer-ai-", dir=resources) as temporary:
        staged = Path(temporary) / "breezer_ai"
        staged.mkdir()
        copy_tracked_host(staged / "host")
        assistant.pack(staged / "host")
        build_agent_peer(staged / "host", architecture)
        shutil.copyfile(FEATURE / "integration/native-host-manifest.json", staged / "io.github.etphli.breezer.ai.json")
        (staged / "host/launch.sh").chmod(0o755)
        if rust_local_host is not None:
            # The framework resolves this path for the first-party native host.
            copy_rust_local_host(rust_local_host, staged / "host/launch.sh", architecture)
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        identity = {"commit": commit}
        if build_inputs_dirty():
            # A dirty tree is not the commit it names; release manifests must refuse it.
            identity["dirty"] = True
            print(f"Warning: build inputs differ from {commit}; build-identity.json is marked dirty.")
        (staged / "host/build-identity.json").write_text(json.dumps(identity) + "\n")
        unpack_runtime(archive, staged / "runtime", lock["distributions"][architecture])
        runtime = staged / "runtime/node"
        if platform.system() == "Darwin" and architecture == {"arm64": "arm64", "x86_64": "x64"}.get(platform.machine()):
            runtime_version = subprocess.check_output([str(runtime), "--version"], text=True).strip()
            actual_architecture = subprocess.check_output([str(runtime), "-p", "process.arch"], text=True).strip()
            if runtime_version != f'v{lock["version"]}' or actual_architecture != architecture:
                raise ValueError("The bundled Node binary does not match its pinned version and architecture.")
        shutil.copyfile(FEATURE / "runtime.lock.json", staged / "runtime/lock.json")
        # This tool owns only this generated directory inside the build output.
        target = resources / "breezer_ai"
        if target.is_symlink():
            raise ValueError("The generated AI resources directory must not be a symlink.")
        if target.exists():
            shutil.rmtree(target)
        staged.replace(target)
    if memory_packet is not None:
        verify_memory_host(app, memory_packet)
    stamp_bundle_version(app, version)
    print(f"Bundled Breezer {version}, private AI host and Node {lock['version']} for {architecture}: {target}")
    return target


def stamp_bundle_version(app, version):
    path = app / 'Contents/Info.plist'
    if path.is_symlink():
        raise ValueError('The app Info.plist must not be a symlink.')
    raw = path.read_bytes()
    info = plistlib.loads(raw)
    if info.get('CFBundleIdentifier') != BUNDLE_ID:
        raise ValueError('Only the Breezer app receives its release version.')
    info['CFBundleShortVersionString'] = version
    info['CFBundleVersion'] = version
    fmt = plistlib.FMT_BINARY if raw.startswith(b'bplist') else plistlib.FMT_XML
    path.write_bytes(plistlib.dumps(info, fmt=fmt))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("--arch", choices=("arm64", "x64"), default={"arm64": "arm64", "x86_64": "x64"}.get(platform.machine()))
    parser.add_argument("--cache", type=Path, default=ROOT / "build/ai-runtime")
    parser.add_argument("--memory-packet", type=Path, help="Require the tested native host receipt after packaging")
    parser.add_argument("--rust-local-host", type=Path, help="Use the Rust executable as the Apple Silicon native host")
    args = parser.parse_args()
    if args.arch is None:
        parser.error("Specify the target app architecture with --arch.")
    package(
        args.app.resolve(), args.arch, args.cache.resolve(),
        args.memory_packet.resolve() if args.memory_packet else None,
        rust_local_host=args.rust_local_host,
    )


if __name__ == "__main__":
    main()
