#!/usr/bin/env python3
"""Check offline retry preparation against pinned Chromium and Helium."""

from pathlib import Path
import re
import tempfile

import apply_breezer_offline_retry as overlay
from check_ai_overlay import prepare


def main():
    paths = re.findall(r"^--- a/(.+)$", overlay.PATCH.read_text(), re.MULTILINE)
    assert paths
    with tempfile.TemporaryDirectory(prefix="breezer-offline-retry-") as directory:
        tree = Path(directory)
        prepare(tree, wanted_paths=paths)
        strings = tree / "components/error_page_strings.grdp"
        strings.write_bytes(strings.read_text(encoding="utf-8").replace("\n", "\r\n").encode("utf-8"))
        try:
            overlay.apply(tree, check=True)
        except ValueError:
            pass
        else:
            raise AssertionError("Missing overlay unexpectedly passed verification")
        overlay.apply(tree)
        installed = {name: (tree / name).read_bytes() for name in paths}
        overlay.apply(tree, check=True)
        overlay.apply(tree)
        assert installed == {name: (tree / name).read_bytes() for name in paths}
    print(f"PASS: offline retry overlay on {len(paths)} pinned targets, check and repeat")


if __name__ == "__main__":
    main()
