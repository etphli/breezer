#!/usr/bin/env python3
"""Prepare and compile a Linux x86-64 Breezer. Package it with package_breezer_linux.py."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "script"), str(ROOT / "script/windows")]
import apply_breezer_branding as branding
from build_breezer import build_lock, git, read_marker, run, write_marker

SOURCE_MARKER = ".breezer-linux-source.json"
OUTPUT = "out/Release"
OVERLAYS = (
    ("script/apply_breezer_ai.py", "--platform", "linux"),
    ("script/apply_breezer_omnibox.py", "--allow-missing-upstream-test"),
    ("script/apply_breezer_workspace.py",),
    ("script/apply_breezer_ai_ui.py",),
    ("features/passwords/native-ui/apply.py",),
    ("script/apply_breezer_sync.py",),
    ("script/apply_breezer_offline_retry.py",),
)
# Link-time optimization needs more memory than the 16 GB build PC has.
# Control-flow integrity depends on it, so it is off as well.
BREEZER_FLAGS = """is_component_build=false
symbol_level=0
use_siso=false
use_thin_lto=false
is_cfi=false
concurrent_links=1
target_cpu="x64"
v8_target_cpu="x64"
"""


def platform_checkout(build_dir, lock, core_commit):
    platform = build_dir / "helium-linux"
    if not platform.exists():
        with tempfile.TemporaryDirectory(prefix="helium-linux-", dir=build_dir) as temporary:
            clone = Path(temporary) / "checkout"
            run("git", "init", "-q", clone)
            run("git", "-C", clone, "fetch", "-q", "--depth=1", lock["repository"], lock["commit"])
            run("git", "-C", clone, "-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD")
            clone.rename(platform)
    if git(platform, "rev-parse", "HEAD") != lock["commit"]:
        raise ValueError(f"Unexpected Helium Linux Git revision at {platform}.")
    git(platform, "diff", "--quiet", "HEAD", "--")
    if git(platform, "ls-tree", "HEAD", "helium-chromium") != f"160000 commit {core_commit}\thelium-chromium":
        raise ValueError("The Helium Linux patch set requires a different shared Helium core.")
    return platform


def fetch(build_dir, core, platform, lock):
    import downloads

    cache = build_dir / "download_cache"
    cache.mkdir(exist_ok=True)
    info = downloads.DownloadInfo((core / "downloads.ini", platform / "downloads.ini", core / "deps.ini"))
    components = tuple(info)
    downloads.retrieve_downloads(info, cache, components, show_progress=False)
    for archive, checksum in lock["source_sha256"].items():
        if (cache / f"{archive}.hashes").read_text().split() != ["sha256", checksum, archive]:
            raise ValueError(f"The published checksum for {archive} differs from upstream.linux.lock.json.")
    downloads.check_downloads(info, cache, components)
    return info, cache, components


def apply_breezer(tree):
    branding.brand_product(tree, macos=False)
    branding.brand_version(tree)
    branding.brand_internal_urls(tree)
    branding.brand_strings(tree)
    branding.brand_native_labels(tree)
    branding.brand_onboarding(tree)
    branding.brand_vector_icons(tree)
    branding.brand_shared_icons(tree)
    for script, *options in OVERLAYS:
        run(sys.executable, ROOT / script, *options, tree)


def prepare(build_dir, core, platform, lock, expected):
    import domain_substitution
    import downloads
    import generate_resources
    import helium_version
    import i18n_apply
    import name_substitution
    import patches
    import prune_binaries
    import replace_resources

    source = build_dir / "src"
    if source.exists():
        read_marker(source / SOURCE_MARKER, expected)
        print(f"Reusing prepared Linux sources in {source}", flush=True)
        return
    info, cache, components = fetch(build_dir, core, platform, lock)
    stage = Path(tempfile.mkdtemp(prefix="src-preparing-", dir=build_dir))
    print(f"Preparing Linux sources in {stage}", flush=True)
    downloads.unpack_downloads(info, cache, components, stage)
    prune_binaries.prune_dirs(stage, False, None, keep_build_dependencies=True)
    pruning_list = filter(None, (core / "pruning.list").read_text(encoding="utf-8").splitlines())
    prune_binaries.prune_files(stage, pruning_list, keep_build_dependencies=True)
    for directory in (core / "patches", platform / "patches"):
        patches.apply_patches(patches.generate_patches_from_series(directory, resolve=True), stage)
    domain_substitution.apply_substitution(core / "domain_regex.list", core / "domain_substitution.list", stage, None)
    name_substitution.do_substitution(stage, tarpath=None, workers=os.cpu_count() or 1, dry_run=False)
    i18n_apply.apply_translations(stage)
    version_file = stage / "chrome/VERSION"
    helium_version.check_existing_version(version_file)
    with version_file.open("a", encoding="utf-8") as stream:
        for name, version in helium_version.get_version_parts(core, platform).items():
            helium_version.append_version(stream, name, version)
    with tempfile.TemporaryDirectory(prefix="resources-", dir=build_dir) as temporary:
        resources = Path(temporary) / "resources"
        run("cp", "-R", core / "resources", resources)
        generate_resources.generate_resources(resources / "generate_resources.txt", resources)
        replace_resources.copy_resources(resources / "helium_resources.txt", resources, stage)
    apply_breezer(stage)
    write_marker(stage / SOURCE_MARKER, expected)
    stage.rename(source)
    print(f"Prepared Linux sources in {source}", flush=True)


def strip_symbols(source, output):
    # The names of internal functions nearly double the size of the browser.
    names = ["helium", "helium_crashpad_handler", "chrome_sandbox", *(path.name for path in output.glob("*.so*") if path.suffix != ".TOC")]
    run(source / "third_party/llvm-build/Release+Asserts/bin/llvm-strip", "--strip-unneeded", *names, cwd=output)


def build(build_dir, core, platform, expected, jobs, gen_only):
    source = build_dir / "src"
    read_marker(source / SOURCE_MARKER, expected)
    output = source / OUTPUT
    output.mkdir(parents=True, exist_ok=True)
    replaced = {line.split("=")[0] for line in BREEZER_FLAGS.splitlines()}
    flags = [line for name in (core / "flags.gn", platform / "flags.linux.gn")
             for line in name.read_text(encoding="utf-8").splitlines() if line.split("=")[0].strip() not in replaced]
    arguments = "\n".join(flags) + "\n" + BREEZER_FLAGS
    # Unchanged arguments must not make Ninja regenerate the build graph.
    if not (output / "args.gn").is_file() or (output / "args.gn").read_text() != arguments:
        (output / "args.gn").write_text(arguments)
    run(source / "buildtools/linux64/gn", "gen", OUTPUT, "--fail-on-unused-args", cwd=source)
    if gen_only:
        return
    # Continue past failures so that a later retry has little left to do.
    for limit in dict.fromkeys((jobs, max(1, jobs // 2), 1)):
        command = ["ninja", "-C", OUTPUT, f"-j{limit}", "-k0", "chrome", "chrome_sandbox"]
        if subprocess.run(command, cwd=source).returncode == 0:
            strip_symbols(source, output)
            write_marker(output / ".breezer-linux-built.json", expected)
            return
    raise ValueError("Compilation failed. Ninja's output above names each failed step.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("fetch", "prepare", "build"))
    parser.add_argument("--build-dir", type=Path, default=ROOT / "build/linux-x64")
    parser.add_argument("-j", "--jobs", type=int, default=4)
    parser.add_argument("--gen-only", action="store_true", help="Generate the build graph and exit")
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be at least one")
    if not sys.platform.startswith("linux"):
        parser.error("Build on Linux x86-64")
    lock = json.loads((ROOT / "upstream.linux.lock.json").read_text())
    shared = json.loads((ROOT / "upstream.lock.json").read_text())["helium"]
    core = ROOT / shared["path"]
    sys.path.insert(0, str(core / "utils"))
    build_dir = args.build_dir.resolve()
    expected = {**lock, "helium": shared["commit"], "breezer_commit": git(ROOT, "rev-parse", "HEAD")}
    try:
        with build_lock(build_dir):
            platform = platform_checkout(build_dir, lock, shared["commit"])
            if args.command == "fetch":
                fetch(build_dir, core, platform, lock)
            elif args.command == "prepare":
                prepare(build_dir, core, platform, lock, expected)
            else:
                build(build_dir, core, platform, expected, args.jobs, args.gen_only)
    except (ImportError, KeyError, OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Linux build {args.command} failed: {error}\n")


if __name__ == "__main__":
    main()
