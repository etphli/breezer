"""Offline Chromium 156 fixtures for native cache policy and PDF navigation."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "script"))
import apply_breezer_workspace as workspace
import breezer_platform_cache as policy


# Keep the pinned input independent of the overlay so anchor drift fails.
FIXTURE = {
    policy.HEADER: "// Returns the preferred max cache size given a cache path and type.\n",
    policy.CACHE: """base::ByteSize PreferredCacheSizeForPath(const base::FilePath& path,
                                         net::CacheType type) {
  std::optional<base::SysInfo::DiskSpaceInfo> disk_space =
      base::SysInfo::AmountOfDiskSpace(path);

  return PreferredCacheSize(
      disk_space ? std::make_optional(disk_space->available) : std::nullopt,
      type);
}
""",
    policy.BLOCKFILE: """  if (max_size_) {
    return;
  }
  max_size_ = PreferredCacheSize(available, GetCacheType()).InBytes();
""",
    policy.PDF: """    if (chrome.tabs) {
      chrome.tabs.create({url: url, active: active});
    } else {
      window.open(url);
    }
""",
}


class PlatformCacheTest(unittest.TestCase):
    def test_prepare_and_check(self):
        changes = policy.replacements()
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(workspace, "replacements", return_value=changes), \
                patch.object(workspace, "added_files", return_value={}):
            tree = Path(directory)
            for name, source in FIXTURE.items():
                path = tree / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(source)
            with self.assertRaises(ValueError):
                workspace.apply(tree, check=True)
            (tree / policy.PDF).write_text("changed")
            with self.assertRaises(ValueError):
                workspace.apply(tree)
            self.assertEqual((tree / policy.CACHE).read_text(), FIXTURE[policy.CACHE])
            (tree / policy.PDF).write_text(FIXTURE[policy.PDF])
            workspace.apply(tree)
            workspace.apply(tree, check=True)
            workspace.apply(tree)
            workspace.apply(tree, check=True)

    def transformed(self, name):
        return workspace.transform(name, FIXTURE[name].encode()).decode()

    @unittest.skipUnless(shutil.which("clang++"), "Clang required")
    def test_automatic_backend_limits(self):
        program = """
#include <algorithm>
#include <cassert>
#include <optional>
namespace base {
struct ByteSize {
  int bytes;
  constexpr int InBytes() const { return bytes; }
  constexpr bool operator<(ByteSize other) const { return bytes < other.bytes; }
};
constexpr ByteSize MiB(int n) { return {n * 1024 * 1024}; }
using FilePath = ByteSize;
struct SysInfo {
  struct DiskSpaceInfo { ByteSize available; };
  static constexpr DiskSpaceInfo AmountOfDiskSpace(FilePath path) { return {path}; }
};
}
namespace net { enum CacheType { DISK_CACHE, GENERATED_BYTE_CODE_CACHE }; }
#define NET_EXPORT_PRIVATE
// Supply the result of Chromium's platform and free-space calculation.
constexpr base::ByteSize PreferredCacheSize(std::optional<base::ByteSize> size, net::CacheType) {
  return size.value();
}
""" + self.transformed(policy.HEADER) + self.transformed(policy.CACHE) + """
constexpr net::CacheType GetCacheType() { return net::DISK_CACHE; }
constexpr void adjust(int& max_size_, base::ByteSize available) {
""" + self.transformed(policy.BLOCKFILE) + """
}
constexpr bool check_limits() {
  using base::MiB;
  for (int size : {0, 40, 320, 512, 800, 1280}) {
    int expected = MiB(std::min(size, 512)).InBytes();
    assert(PreferredCacheSizeForPath(MiB(size), net::DISK_CACHE).InBytes() == expected);
    assert(PreferredCacheSizeForPath(MiB(size), net::GENERATED_BYTE_CODE_CACHE)
               .InBytes() == MiB(size).InBytes());
    int automatic = 0;
    adjust(automatic, MiB(size));
    assert(automatic == expected);
    int configured = MiB(900).InBytes();
    adjust(configured, MiB(size));
    assert(configured == MiB(900).InBytes());
  }
  return true;
}
static_assert(check_limits());
"""
        # Evaluate the transformed functions at compile time, including on
        # systems that disallow running unsigned temporary binaries.
        program = program.replace("base::ByteSize PreferredBackendCacheSize(",
                                  "constexpr base::ByteSize PreferredBackendCacheSize(")
        program = program.replace("base::ByteSize PreferredCacheSizeForPath(",
                                  "constexpr base::ByteSize PreferredCacheSizeForPath(")
        subprocess.run(["clang++", "-std=c++20", "-x", "c++", "-fsyntax-only", "-"],
                       input=program, text=True, check=True)

    @unittest.skipUnless(shutil.which("node"), "Node required")
    def test_pdf_tab_ancestry(self):
        script = """
const assert = require('node:assert/strict');
const calls = [];
const chrome = {tabs: {create: options => calls.push(options)}};
const window = {open: url => calls.push(url)};
function navigate(url, active) {
""" + self.transformed(policy.PDF) + """
}
const url = 'https://example.org/';
for (const active of [true, false]) {
  for (const tabId of [0, 23, -1, undefined]) {
    navigate.call({browserApi_: {getStreamInfo: () => ({tabId})}}, url, active);
    assert.deepEqual(calls.shift(), tabId >= 0 ? {url, active, openerTabId: tabId}
                                              : {url, active});
  }
}
chrome.tabs = undefined;
navigate(url, true);
assert.deepEqual(calls, [url]);
"""
        subprocess.run(["node", "-e", script], check=True)


if __name__ == "__main__":
    unittest.main()
