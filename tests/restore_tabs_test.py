"""Exercise Helium's native session restore policy without a browser or network."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "script"))
import check_ai_overlay as overlay


DELEGATE = "chrome/browser/sessions/session_restore_delegate.cc"
# Chromium 156.0.8078.47, starting at line 84. Apply the real pinned patch series
# so removing the lazy restore patch also removes its behavior in this test.
PRISTINE = """void SessionRestoreDelegate::RestoreTabs(
    const std::vector<RestoredTab>& tabs,
    const base::TimeTicks& restore_started) {
  if (tabs.empty())
    return;

  SessionRestoreStatsCollector::GetOrCreateInstance(
      restore_started,
      std::make_unique<
          SessionRestoreStatsCollector::UmaStatsReportingDelegate>())
      ->TrackTabs(tabs);

  std::vector<content::WebContents*> web_contents_vector;
  web_contents_vector.reserve(tabs.size());
  for (const auto& tab : tabs) {
    CHECK(tab.contents());
    web_contents_vector.push_back(tab.contents());
  }
  performance_manager::policies::ScheduleLoadForRestoredTabs(
      std::move(web_contents_vector));
}
"""

HARNESS = """
#include <cassert>
#include <vector>
#define CHECK assert
namespace base { struct TimeTicks {}; }
namespace content {
enum class Visibility { VISIBLE, OCCLUDED, HIDDEN };
struct WebContents {
  Visibility visibility;
  bool loading = false;
  constexpr Visibility GetVisibility() const { return visibility; }
  constexpr bool IsLoading() const { return loading; }
};
}
using content::WebContents;
struct RestoredTab {
  WebContents* page;
  constexpr WebContents* contents() const { return page; }
};
constexpr auto scheduled(const std::vector<RestoredTab>& tabs) {
"""

CASES = """
  return tabs_to_load;
}
constexpr bool check_restore() {
  using enum content::Visibility;
  WebContents selected{VISIBLE}, partner{VISIBLE}, covered{OCCLUDED};
  WebContents background{HIDDEN}, loading{HIDDEN, true};
  const auto pages = scheduled(
      {{&background}, {&selected}, {&partner}, {&covered}, {&loading}});
  assert((pages == std::vector<WebContents*>{&selected, &partner, &covered, &loading}));
  assert(scheduled({{&background}}).empty());
  return true;
}
static_assert(check_restore());
"""


def patched_delegate():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        source = root / "pristine" / DELEGATE
        source.parent.mkdir(parents=True)
        source.write_text("\n" * 83 + PRISTINE)
        tree = root / "patched"
        with patch.object(overlay, "CACHE", root / "pristine"):
            overlay.prepare(tree, offline=True, wanted_paths=[DELEGATE])
        return (tree / DELEGATE).read_text()


class RestoreTabsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.delegate = patched_delegate()

    def test_restore_completion_and_tracking(self):
        finish = "performance_manager::policies::FinishSchedulingRestoredTabs();"
        for condition in ("tabs.empty()", "tabs_to_load.empty()"):
            self.assertIn(f"if ({condition}) {{\n    {finish}", self.delegate)
        self.assertIn("->TrackTabs(tabs);", self.delegate)
        self.assertIn("ScheduleLoadForRestoredTabs(\n        std::move(tabs_to_load));",
                      self.delegate)

    @unittest.skipUnless(shutil.which("clang++"), "Clang required")
    def test_native_restore_scheduling(self):
        # Evaluate the patched selection loop at compile time, including on
        # hosts which prohibit executing binaries in temporary directories.
        start = self.delegate.index("  std::vector<content::WebContents*> tabs_to_load;")
        end = self.delegate.index("  SessionRestoreStatsCollector::", start)
        program = HARNESS + self.delegate[start:end] + CASES
        subprocess.run(["clang++", "-std=c++20", "-x", "c++", "-fsyntax-only", "-"],
                       input=program, text=True, check=True)


if __name__ == "__main__":
    unittest.main()
