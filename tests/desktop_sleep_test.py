"""Check Breezer's reload and discard guards against the pinned Chromium call site."""
from pathlib import Path
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "script"))
import apply_breezer_workspace as workspace

SOURCE = "chrome/browser/extensions/api/tabs/tabs_api.cc"
# The container overlay also edits tabs_api.cc. Keep its independent
# anchors in this minimal Chromium fixture so both edits run together.
BEFORE = b"""#include "content/public/browser/navigation_controller.h"
#include "chrome/browser/resource_coordinator/tab_lifecycle_unit_external.h"
  load_params.source_site_instance = content::SiteInstance::CreateForURL(
      web_contents->GetBrowserContext(),
      load_params.initiator_origin->GetURL());
  web_contents->GetController().Reload(
    contents = tab_list->DiscardTab(tab_list->GetTab(tab_index)->GetHandle());
"""


class SleepTests(unittest.TestCase):
    def test_pending_navigation_takes_priority_over_blocker_recovery(self):
        source = workspace.transform(SOURCE, BEFORE).decode()
        guard, reload_call = source.split('  web_contents->GetController().Reload(')
        self.assertIn('extension()->id() == "blockjmkbacgjkknlgpkjjiijinjdanf" &&', guard)
        self.assertIn('params->tab_id && !bypass_cache && !user_gesture() &&', guard)
        # A failed request can leave behind a pending entry. Only an
        # outstanding navigation should prevent a recovery reload.
        self.assertIn('web_contents->HasUncommittedNavigationInPrimaryMainFrame()', guard)
        self.assertNotIn('GetPendingEntry()', guard)
        self.assertIn('return RespondNow(NoArguments());', guard)
        self.assertNotIn('GetPendingEntry()', reload_call.split('#if')[0])
        with self.assertRaises(ValueError):
            workspace.transform(SOURCE, BEFORE.replace(b'Reload(', b'OtherReload('))

    def test_only_named_component_discards_are_guarded(self):
        after = workspace.transform(SOURCE, BEFORE)
        self.assertEqual(after, workspace.transform(SOURCE, after))
        branch = after.decode().split("#if BUILDFLAG(ENABLE_EXTENSIONS)")[1]
        self.assertIn(f'extension()->id() == "{workspace.COMPONENT_ID}"', branch)
        self.assertEqual(branch.count("tab_list->DiscardTab("), 1)
        self.assertLess(branch.index("HadUserEdits()"), branch.index("#endif"))
        self.assertLess(branch.index("#endif"), branch.index("DiscardTab("))
        with self.assertRaises(ValueError):
            workspace.transform(SOURCE, BEFORE.replace(b"DiscardTab(", b"Discard("))

    @unittest.skipUnless(shutil.which("clang++"), "requires clang++")
    def test_native_preconditions(self):
        # Evaluate the two actual boolean expressions with one condition
        # changed per case. Full API linkage requires the Chromium build.
        source = workspace.transform(SOURCE, BEFORE).decode()
        conditions = []
        for part in source.split('return RespondNow(Error("Protected tab')[:-1]:
            conditions.append(part.rsplit("if (", 1)[1].strip().removesuffix(") {"))
        self.assertEqual(len(conditions), 2)
        self.assertIn("GetPrimaryPageNodeForWebContents(contents)", source)
        self.assertNotIn("LiveState::", conditions[0])
        self.assertTrue(conditions[1].startswith("!page ||"))
        expressions = [
            "!performance_manager::PerformanceManager::IsAvailable()",
            "!lifecycle", "!lifecycle->IsAutoDiscardable()",
            "target->IsActivated()", "target->IsSplit()",
            "contents->GetVisibility() != content::Visibility::HIDDEN",
            "contents->GetController().GetPendingEntry()", "contents->IsLoading()",
            "contents->IsCurrentlyAudible()", "contents->IsBeingCaptured()",
            "LiveState::IsCapturingAudio(contents)", "LiveState::IsCapturingVideo(contents)",
            "LiveState::IsCapturingWindow(contents)", "LiveState::IsCapturingDisplay(contents)",
            "LiveState::IsBeingMirrored(contents)",
            "!contents->GetLastCommittedURL().SchemeIsHTTPOrHTTPS()",
            "!page", "page->HadUserEdits()", "page->UsesWebRTC()",
            "page->HasPictureInPicture()", "page->IsHoldingWebLock()",
            "page->IsHoldingBlockingIndexedDBLock()",
        ]
        body = " || ".join(conditions)
        for i in reversed(range(len(expressions))):
            self.assertEqual(body.count(expressions[i]), 1)
            body = body.replace(expressions[i], f"(state == {i})")
        program = f"constexpr bool blocked(int state) {{ return {body}; }}\n"
        program += "static_assert(!blocked(-1));\n"
        program += "".join(f"static_assert(blocked({i}));\n" for i in range(len(expressions)))
        subprocess.run(["clang++", "-std=c++20", "-fsyntax-only", "-x", "c++", "-"],
                       input=program, text=True, check=True)


if __name__ == "__main__":
    unittest.main()
