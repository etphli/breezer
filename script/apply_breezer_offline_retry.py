#!/usr/bin/env python3
"""Apply or verify the native offline retry overlay on prepared Chromium."""

import argparse
import hashlib
import os
from pathlib import Path
import subprocess


PATCH = Path(__file__).resolve().parents[1] / "features/offline-retry/net-error.patch"
GAME = PATCH.with_name("field-guide.ts")
GAME_TARGET = "components/neterror/resources/field_guide.ts"


def fingerprint():
    digest = hashlib.sha256()
    for path in (Path(__file__), PATCH, GAME):
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def apply(tree, check=False):
    tree = Path(tree).resolve()
    # Treat a prepared tree as standalone even if it lives inside a worktree.
    env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(tree.parent)}
    # Windows preparation can rewrite individual Chromium files with CRLF.
    patch = PATCH.read_text(encoding="utf-8").encode("utf-8")
    # Existing prepared trees may already have the native retry half.
    boundary = patch.index(b"--- a/components/neterror/resources/BUILD.gn")
    for part in (patch[:boundary], patch[boundary:]):
        apply_patch(tree, env, part, check)
    target = tree / GAME_TARGET
    source = GAME.read_bytes()
    if not target.is_file() or target.read_bytes() != source:
        if check:
            raise ValueError(f"Missing or stale {GAME_TARGET}")
        target.write_bytes(source)


def apply_patch(tree, env, patch, check):
    command = ["git", "-c", "core.autocrlf=input", "apply", "--whitespace=nowarn"]
    reverse = subprocess.run([*command, "--check", "--reverse", "-"],
                             input=patch, cwd=tree, env=env, capture_output=True)
    if reverse.returncode == 0:
        return
    if check:
        raise ValueError(reverse.stderr.decode(errors="replace").strip())
    subprocess.run([*command, "-"], input=patch, cwd=tree, env=env, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_tree", nargs="?", type=Path)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--fingerprint", action="store_true")
    args = parser.parse_args()
    if args.fingerprint:
        if args.source_tree is not None or args.check:
            parser.error("--fingerprint does not take a source tree or --check")
        print(fingerprint())
        return
    if args.source_tree is None:
        parser.error("Provide the prepared Chromium source tree")
    try:
        apply(args.source_tree, args.check)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Cannot prepare Breezer offline retry: {error}\n")


if __name__ == "__main__":
    main()
