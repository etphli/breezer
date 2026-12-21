"""Check the native sidebar against the offline Chromium + Helium fixture."""

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'script'))
import apply_breezer_workspace as workspace
import breezer_sidebar_frame as frame
import check_ai_overlay as fixture


class SidebarPlacementTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cache = Path(os.environ.get('BREEZER_WORKSPACE_PRISTINE', fixture.CACHE))
        if not cache.is_dir():
            raise unittest.SkipTest('Requires the pinned offline workspace fixture')
        paths = (frame.REGION, frame.REGION_HEADER, frame.LAYOUT,
                 workspace.VERTICAL_CONTROLLER, workspace.LAYOUT_CONTROLLER,
                 frame.TOOLBAR, frame.BROWSER_VIEW)
        with tempfile.TemporaryDirectory() as directory, patch.object(fixture, 'CACHE', cache):
            tree = Path(directory)
            fixture.prepare(tree, offline=True, wanted_paths=paths)
            (cls.region, cls.header, cls.layout, cls.controller, cls.defaults,
             cls.toolbar, cls.browser_view) = (
                workspace.transform(path, (tree / path).read_bytes()).decode()
                for path in paths
            )

    def test_toolbar_button_keeps_sidebar_pinning_in_frameless_windows(self):
        press = self.toolbar.split('void ToolbarView::VerticalTabsCollapseButtonPressed(', 1)[1].split('\n}', 1)[0]
        self.assertIn('browser_view_->IsZenModeEnabledForLayout()', press)
        self.assertIn('!browser_->GetProfile()->IsOffTheRecord()', press)
        self.assertIn('browser_view_->ToggleZenModeSideChrome();', press)
        toggle = self.browser_view.split('void BrowserView::ToggleZenModeSideChrome() {', 1)[1].split('\n}', 1)[0]
        self.assertIn('prefs::kHeliumZenModeSidebarPinned, !was_pinned', toggle)
        self.assertNotIn('prefs::kHeliumZenModeTopChromePinned', toggle)

    def test_alignment_is_a_live_profile_choice(self):
        self.assertIn('if (CanInitializePref(prefs, prefs::kHeliumVerticalRightAligned)) {\n'
                      '      prefs->SetBoolean(prefs::kHeliumVerticalRightAligned, false);',
                      self.defaults)
        self.assertIn('{prefs::kHeliumLayout, prefs::kHeliumVerticalRightAligned}', self.controller)
        self.assertIn('return pref_service_->GetBoolean(prefs::kHeliumVerticalRightAligned);',
                      self.controller)

    def test_right_edge_and_resize_follow_native_alignment(self):
        self.assertRegex(self.layout, r'vertical_right_aligned\s+\? params.visual_client_area.right\(\) -'
                                      r'\s+zen.vertical_tab_strip_padding - vertical_tab_strip_width')
        self.assertIn('hidden_x = right_aligned ? visual_client_area.right()', self.layout)
        self.assertIn('zen.side_chrome_ratio, vertical_right_aligned)', self.layout)
        self.assertRegex(self.region, r'resize_area_x = state_controller_->IsTabStripRightAligned\(\)'
                                      r'\s+\? 0')
        self.assertRegex(self.region, r'resize_delta = state_controller_->IsTabStripRightAligned\(\)'
                                      r'\s+\? -resize_amount\s+: resize_amount')
        self.assertIn('state_controller_->SetUncollapsedWidth(new_state.uncollapsed_width)', self.region)

    def test_animation_reserves_only_the_selected_rail_on_its_own_side(self):
        self.assertIn('int GetCollapsedWidthForLayout() const;', self.header)
        self.assertIn('VerticalTabStripRegionView::GetCollapsedWidthForLayout() const {\n'
                      '  return BreezerCollapsedWidth(browser_view()->browser());', self.region)
        self.assertRegex(self.layout, r'rail_width = views\(\).vertical_tab_strip_region_view'
                                      r'\s*->GetCollapsedWidthForLayout\(\);\s+'
                                      r'InsetHorizontal\(unclipped_contents_region, rail_width,'
                                      r'\s+!vertical_right_aligned\);')
        self.assertIn('width() > BreezerCollapsedWidth(browser_view()->browser())', self.region)


if __name__ == '__main__':
    unittest.main()
