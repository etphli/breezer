#!/usr/bin/env python3
"""Native replacements for Breezer's full-height sidebar frame.

Imported by apply_breezer_workspace.py, which merges these replacements after
its own and validates them the same way. The region view anchors below match
the vertical tab strip region after the workspace replacements have run.

- An expanded, left-aligned sidebar that shows the Breezer document runs the
  full window height. The toolbar and bookmarks bar sit beside it and the
  window controls are drawn over the document's top band. That band drags the
  window and is reported to the document as CSS titlebar-area-* variables.
- A floating sidebar is inset and rounded. When the top bar is visible, the
  floating sidebar opens below it.
- The sidebar address replaces the top bar. Nothing reveals the bar while the
  sidebar document is available: not the top edge, a menu or a shortcut. The
  document leaves a band for the window controls, which also drags the window,
  and puts the toolbar's buttons in it. A floating sidebar keeps that band by
  meeting the window's top corner, and on macOS the window controls hide and
  show with it. Window controls that are not over the sidebar get their own
  strip above the page, which drags the window too.
- The document fills the region edge to edge, so no frame-colored bands show
  above or below it, and it takes the region's rounded floating shape.
- The unpinned (zen mode) sidebar keeps its native resize edge, placed at the
  region's own right edge rather than in its parent's coordinates.

- First-run setup (first-run.html) has the whole window: no tabs, toolbar or
  rounded page frame. They slide in when it closes. chrome://setup is not opened.

A hidden floating sidebar, fullscreen,
a collapsed rail, a hidden autoHide sidebar, a right-aligned sidebar, and
windows that show Chromium's own tab rows keep the upstream layout.
"""

REGION = "chrome/browser/ui/views/frame/vertical_tab_strip_region_view.cc"
REGION_HEADER = "chrome/browser/ui/views/frame/vertical_tab_strip_region_view.h"
REGION_TEST = "chrome/browser/ui/views/frame/vertical_tab_strip_region_view_browsertest.cc"
BROWSER_VIEW = "chrome/browser/ui/views/frame/browser_view.cc"
BROWSER_VIEW_HEADER = "chrome/browser/ui/views/frame/browser_view.h"
EXTENSIONS_TOOLBAR = "chrome/browser/ui/views/extensions/extensions_toolbar_desktop.cc"
LAYOUT = "chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc"
TOOLBAR = "chrome/browser/ui/views/toolbar/toolbar_view.cc"
UI_FEATURES = "chrome/browser/ui/ui_features.cc"
FRAME_MATERIALS = "chrome/browser/ui/views/helium/native_frame_materials.cc"
MAC_WIDGET = "chrome/browser/ui/views/frame/browser_native_widget_mac.mm"
MAC_FRAME = "chrome/browser/ui/views/frame/browser_frame_view_mac.mm"
WINDOWS_FRAME = "chrome/browser/ui/views/frame/browser_frame_view_win.cc"
EXTENSION_HOST = "chrome/browser/extensions/extension_view_host.cc"
EXTENSION_HOST_HEADER = "chrome/browser/extensions/extension_view_host.h"


def _browser_view_replacements():
    pinned = """bool BrowserView::IsZenModeTopChromePinned() const {
  return zen_mode_enabled_ && browser_->GetProfile()->GetPrefs()->GetBoolean(
                                  prefs::kHeliumZenModeTopChromePinned);
}
"""
    sidebar_address = """bool BrowserView::UsesBreezerSidebarAddress() const {
#if BUILDFLAG(ENABLE_EXTENSIONS)
  const Profile* profile = GetProfile();
  return !profile->IsOffTheRecord() && ShouldDrawVerticalTabStrip() &&
         profile->GetPrefs()->GetBoolean(
             breezer_workspace::prefs::kSidebarAddressSearch) &&
         BreezerWorkspaceView::FromBrowser(browser_);
#else
  return false;
#endif
}

namespace {

bool UsesBreezerNewTabSearch(const BrowserView& view,
                            content::WebContents& contents) {
  if (view.GetProfile()->IsOffTheRecord()) {
    return false;
  }
  const GURL& url = contents.GetVisibleURL();
  return url == GURL(chrome::kChromeUINewTabURL) ||
         (url.SchemeIs("chrome-extension") &&
          url.host() == breezer_workspace::kExtensionId &&
          url.path() == "/newtab.html");
}

}  // namespace

""" + pinned.replace(
        "return zen_mode_enabled_ &&",
        "return zen_mode_enabled_ && !breezer_setup_ && !UsesBreezerSidebarAddress() &&",
    )
    watch_top_chrome = """  registrar_.Add(
      prefs::kHeliumZenModeTopChromePinned,
      base::BindRepeating(&BrowserView::OnZenModeTopChromePinnedPrefChanged,
                          base::Unretained(this)));
"""
    watch_sidebar_address = """  registrar_.Add(
      breezer_workspace::prefs::kSidebarAddressSearch,
      base::BindRepeating(&BrowserView::OnBreezerSidebarAddressChanged,
                          base::Unretained(this)));
"""
    side_pinned = """bool BrowserView::IsZenModeSideChromePinned() const {
  return zen_mode_enabled_ && browser_->GetProfile()->GetPrefs()->GetBoolean(
                                  prefs::kHeliumZenModeSidebarPinned);
}
"""
    ratio = """float BrowserView::GetSideChromeRevealRatio() const {
"""
    caption_buttons = """void BrowserView::ReleaseBreezerAddressFocus() {
  breezer_address_lock_.reset();
}

void BrowserView::UpdateBreezerCaptionButtons() {
  if (auto* frame_view = GetFrameView()) {
    frame_view->SetCaptionButtonsOpacity(GetBreezerCaptionButtonsOpacity());
  }
}

float BrowserView::GetBreezerCaptionButtonsOpacity() const {
  if (breezer_setup_) {
    return 1.0f;
  }
  if (!UsesBreezerSidebarAddress()) {
    return GetTopChromeRevealRatio();
  }
#if BUILDFLAG(IS_MAC) && BUILDFLAG(ENABLE_EXTENSIONS)
  // On a left sidebar they come and go with it. A right one leaves them in
  // their own strip.
  if (!IsFullscreen() && !IsVerticalTabStripRightAligned()) {
    auto* workspace = BreezerWorkspaceView::FromBrowser(browser_);
    return workspace && workspace->GetVisible() ? GetSideChromeRevealRatio()
                                                : 0.0f;
  }
#endif
  return 1.0f;
}

"""
    menu_shown = """void BrowserView::AppMenuShown() {
"""
    reveal_for_menu = """void BrowserView::OnBreezerSidebarAddressChanged() {
  if (browser_->IsDeleteScheduled()) {
    return;
  }
  UpdateZenModeState();
  OnZenModeTopChromePinnedPrefChanged();
  InvalidateLayout();
}

void BrowserView::UpdateBreezerSetup(content::WebContents* contents) {
  const GURL& url = contents->GetVisibleURL();
  const bool setup = GetIsNormalType() && !GetProfile()->IsOffTheRecord() &&
                     url.SchemeIs("chrome-extension") &&
                     url.host() == breezer_workspace::kExtensionId &&
                     url.path() == "/first-run.html";
  if (setup == breezer_setup_) {
    return;
  }
  breezer_setup_ = setup;
  UpdateZenModeState();
  if (setup) {
    zen_top_chrome_animation_.Reset(0);
    zen_side_chrome_animation_.Reset(0);
    if (auto* frame_view = GetFrameView()) {
      frame_view->SetCaptionButtonsOpacity(1.0f);
    }
  } else {
    // The chosen layout slides in around the first page.
    UpdateZenModeReveal(/*reveal_top=*/false, /*reveal_side=*/false);
  }
  UpdateZenModeExpandOnHoverLock();
  if (multi_contents_view_) {
    multi_contents_view_->OnBreezerSetupChanged();
  }
  InvalidateLayout();
}

void BrowserView::RevealTopChromeForExtensionsMenu() {
  // The menu is anchored to the toolbar, which needs its shown bounds first.
  // The open bubble then keeps the top bar revealed until it closes. With the
  // sidebar address the menu opens at the window's top edge instead.
  if (zen_mode_enabled_ && !UsesBreezerSidebarAddress()) {
    RevealZenModeTopChromeImmediately();
  }
}

"""
    focus = """  // In zen mode, snap the toolbar to fully shown so the omnibox is visible"""
    return [
        (
            '#include "chrome/browser/ui/layout_constants.h"\n',
            '#include "chrome/browser/ui/helium/breezer_workspace_prefs.h"\n'
            '#include "chrome/browser/ui/layout_constants.h"\n',
        ),
        (
            '#include "chrome/browser/ui/views/frame/browser_view.h"\n',
            '#include "chrome/browser/ui/views/frame/browser_view.h"\n'
            '#include "extensions/buildflags/buildflags.h"\n'
            '#if BUILDFLAG(ENABLE_EXTENSIONS)\n'
            '#include "chrome/browser/ui/views/frame/breezer_workspace_view.h"\n'
            '#endif\n',
        ),
        (watch_top_chrome, watch_top_chrome + watch_sidebar_address),
        (pinned, sidebar_address),
        (
            "return controller && controller->IsZenModeEnabled() && GetIsNormalType() &&",
            "return controller && GetIsNormalType() &&\n"
            "         (controller->IsZenModeEnabled() || breezer_setup_ ||\n"
            "          UsesBreezerSidebarAddress()) &&",
        ),
        (
            side_pinned,
            """bool BrowserView::IsZenModeSideChromePinned() const {
  auto* controller = HeliumLayoutStateController::From(browser_);
  return zen_mode_enabled_ && !breezer_setup_ &&
         ((controller && !controller->IsZenModeEnabled()) ||
          browser_->GetProfile()->GetPrefs()->GetBoolean(
              prefs::kHeliumZenModeSidebarPinned));
}
""",
        ),
        (
            "void BrowserView::ToggleZenModeTopChrome() {\n  if (!IsZenModeEnabled()) {",
            "void BrowserView::ToggleZenModeTopChrome() {\n"
            "  if (!IsZenModeEnabled() || UsesBreezerSidebarAddress()) {",
        ),
        (
            "  const bool in_top_trigger = IsPointInZenTopTrigger(cursor);\n"
            "  const bool in_top_chrome = IsPointInZenTopChromeBounds(cursor);",
            """  // The sidebar address replaces the top bar, so the top edge is ordinary
  // page or sidebar area.
  const bool has_top_chrome = !UsesBreezerSidebarAddress();
  const bool in_top_trigger = has_top_chrome && IsPointInZenTopTrigger(cursor);
  const bool in_top_chrome =
      has_top_chrome && IsPointInZenTopChromeBounds(cursor);""",
        ),
        (
            "  if (reveal_top) {\n"
            "    if (!zen_top_chrome_animation_.IsShowing()) {\n",
            "  // The sidebar address replaces the top bar under every condition above.\n"
            "  if (UsesBreezerSidebarAddress()) {\n"
            "    reveal_top = false;\n"
            "  }\n"
            "\n"
            "  if (reveal_top) {\n"
            "    if (!zen_top_chrome_animation_.IsShowing()) {\n",
        ),
        (
            "  // Pinned VTS stays visible regardless of cursor position.\n",
            """#if BUILDFLAG(ENABLE_EXTENSIONS)
  if (UsesBreezerSidebarAddress()) {
    auto* workspace = BreezerWorkspaceView::FromBrowser(browser_);
    // Typing keeps it open. A clicked button leaves focus here too, and then
    // the sidebar should close when the pointer leaves.
    reveal_side |= workspace && workspace->GetFocusableView()->HasFocus() &&
                   (breezer_address_lock_ || workspace->IsEditingText());
  }
#endif

  // First-run setup has the whole window. Nothing slides in over it.
  if (breezer_setup_) {
    reveal_top = false;
    reveal_side = false;
  }

  // Pinned VTS stays visible regardless of cursor position.
""",
        ),
        # A hidden view keeps keyboard focus, and the browser's shortcuts with it.
        (
            "  } else if (zen_side_chrome_animation_.IsShowing()) {\n"
            "    zen_side_chrome_animation_.Hide();\n"
            "  }\n",
            """  } else if (zen_side_chrome_animation_.IsShowing()) {
    zen_side_chrome_animation_.Hide();
#if BUILDFLAG(ENABLE_EXTENSIONS)
    // A clicked button left keyboard focus in the sidebar. Hidden, it would
    // swallow Ctrl+L and every other shortcut.
    auto* workspace = UsesBreezerSidebarAddress()
                          ? BreezerWorkspaceView::FromBrowser(browser_)
                          : nullptr;
    auto* contents = GetActiveWebContents();
    if (workspace && contents && workspace->GetFocusableView()->HasFocus()) {
      contents->Focus();
    }
#endif
  }
""",
        ),
        *[
            (
                f"\n{indent}frame_view->SetCaptionButtonsOpacity(GetTopChromeRevealRatio());",
                f"\n{indent}frame_view->SetCaptionButtonsOpacity(\n"
                f"{indent}    GetBreezerCaptionButtonsOpacity());",
            )
            for indent in ("      ", "        ")
        ],
        (
            "  UpdateZenModeExpandOnHoverLock();\n\n  GetFrameView()->OnTabStripStateChanged();",
            "  UpdateZenModeExpandOnHoverLock();\n"
            "  OnBreezerSidebarAddressChanged();\n\n"
            "  GetFrameView()->OnTabStripStateChanged();",
        ),
        (menu_shown, reveal_for_menu + menu_shown),
        (ratio, caption_buttons + ratio),
        # Also before zen mode starts, and while its animation still runs.
        (
            "float BrowserView::GetTopChromeRevealRatio() const {\n",
            "float BrowserView::GetTopChromeRevealRatio() const {\n"
            "  if (UsesBreezerSidebarAddress()) {\n"
            "    return 0.f;\n"
            "  }\n",
        ),
        (
            "  // For apps with window-controls-overlay or unframed display mode, see if\n"
            "  // we're in an app defined draggable region so we can return `HTCAPTION`.\n",
            "  // Breezer: the strip beside the window controls. HTNOWHERE lets the frame\n"
            "  // test those before falling back to HTCAPTION.\n"
            "  if (point_in_browser_view_coords.y() < breezer_controls_strip_height_) {\n"
            "    return HTNOWHERE;\n"
            "  }\n"
            "\n"
            "  // For apps with window-controls-overlay or unframed display mode, see if\n"
            "  // we're in an app defined draggable region so we can return `HTCAPTION`.\n",
        ),
        # Resetting an animation notifies nobody, but it is always laid out.
        (
            "  LayoutSuperclass<views::View>(this);\n"
            "\n"
            "  // TODO(jamescook): Why was this in the middle of layout code?\n",
            "  LayoutSuperclass<views::View>(this);\n"
            "  UpdateBreezerCaptionButtons();\n"
            "\n"
            "  // TODO(jamescook): Why was this in the middle of layout code?\n",
        ),
        (
            "  zen_expand_on_hover_lock_.reset();\n"
            "  app_menu_control_observation_.Reset();\n",
            "  zen_expand_on_hover_lock_.reset();\n"
            "  breezer_address_lock_.reset();\n"
            "  app_menu_control_observation_.Reset();\n",
        ),
        (
            "  UpdateAccessibleNameForRootView();\n"
            "  if (zen_mode_enabled_) {\n"
            "    UpdateZenModeRevealFromCursor();\n",
            "  UpdateAccessibleNameForRootView();\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "  if (breezer_address_lock_) {\n"
            "    auto* workspace = BreezerWorkspaceView::FromBrowser(browser_);\n"
            "    if (!workspace ||\n"
            "        (focused_now && focused_now != workspace->GetFocusableView())) {\n"
            "      breezer_address_lock_.reset();\n"
            "    }\n"
            "  }\n"
            "#endif\n"
            "  if (zen_mode_enabled_) {\n"
            "    UpdateZenModeRevealFromCursor();\n",
        ),
        (
            '#include "chrome/browser/ui/views/frame/browser_frame_view.h"\n',
            '#include "chrome/browser/ui/views/frame/breezer_launch.h"\n'
            '#include "chrome/browser/ui/views/frame/browser_frame_view.h"\n',
        ),
        (
            "  auto weak_ptr = weak_ptr_factory_.GetWeakPtr();\n"
            "  browser_widget_->Show();\n",
            "  auto weak_ptr = weak_ptr_factory_.GetWeakPtr();\n"
            "  breezer_launch::HoldFirstWindow(browser_);\n"
            "  browser_widget_->Show();\n",
        ),
        (
            "  WebContentsObserver::Observe(new_contents);\n",
            "  WebContentsObserver::Observe(new_contents);\n"
            "  UpdateBreezerSetup(new_contents);\n",
        ),
        (
            "  if (AppUsesUnframedMode() && !window_management_subscription_id_) {\n",
            "  UpdateBreezerSetup(navigation_handle->GetWebContents());\n\n"
            "  if (AppUsesUnframedMode() && !window_management_subscription_id_) {\n",
        ),
        (
            focus,
            """  // First-run setup has no address bar to show.
  if (breezer_setup_) {
    return;
  }
  if (!is_user_initiated) {
    auto* contents = GetActiveWebContents();
    const bool new_tab_search =
        contents && UsesBreezerNewTabSearch(*this, *contents);
    if (new_tab_search ||
        (zen_mode_enabled_ && UsesBreezerSidebarAddress())) {
      // Automatic New Tab focus belongs to the page.
      if (contents) {
        contents->Focus();
      }
      return;
    }
  }
#if BUILDFLAG(ENABLE_EXTENSIONS)
  if (zen_mode_enabled_ && UsesBreezerSidebarAddress()) {
    // Open a floating, collapsed or auto-hidden sidebar and keep it open
    // while its address has focus. OnDidChangeFocus releases it.
    zen_side_chrome_animation_.Reset(1);
    breezer_address_lock_ = vertical_tab_strip_region_view_->GetExpandOnHoverLock(
        ExpandOnHoverLockType::kKeepExpanded);
    vertical_tab_strip_region_view_->InvalidateLayout();
    DeprecatedLayoutImmediately();
    auto* workspace = BreezerWorkspaceView::FromBrowser(browser_);
    if (!workspace || !workspace->FocusAddress()) {
      breezer_address_lock_.reset();
    }
    return;
  }
#endif
""" + focus,
        ),
    ]


def _browser_view_header_replacements():
    toggle = "  void ToggleZenModeTopChrome();\n"
    return [(
        toggle,
        toggle +
        "\n"
        "  bool UsesBreezerSidebarAddress() const;\n"
        "  void OnBreezerSidebarAddressChanged();\n"
        "  // Breezer: with the sidebar address, macOS window controls belong to the\n"
        "  // sidebar and hide with it.\n"
        "  void UpdateBreezerCaptionButtons();\n"
        "  float GetBreezerCaptionButtonsOpacity() const;\n"
        "  // Breezer: the sidebar's address no longer has the focus it was given.\n"
        "  void ReleaseBreezerAddressFocus();\n"
        "  // Breezer: the strip kept above the page for window controls.\n"
        "  void SetBreezerControlsStripForLayout(int height) {\n"
        "    breezer_controls_strip_height_ = height;\n"
        "  }\n"
        "  // Breezer: first-run setup fills the window, without tabs or toolbar.\n"
        "  bool IsBreezerSetup() const { return breezer_setup_; }\n"
        "  void UpdateBreezerSetup(content::WebContents* contents);\n"
        "  // Breezer: shows an unpinned top bar before the extensions menu opens.\n"
        "  void RevealTopChromeForExtensionsMenu();\n",
    ), (
        "  bool zen_mode_enabled_ = false;\n",
        "  bool zen_mode_enabled_ = false;\n"
        "  std::unique_ptr<ExpandOnHoverLock> breezer_address_lock_;\n"
        "  bool breezer_setup_ = false;\n"
        "  int breezer_controls_strip_height_ = 0;\n",
    )]


def _extensions_toolbar_replacements():
    # ToggleExtensionsMenu is the entry point for callers outside the toolbar.
    # Clicking the toolbar button itself does not come through here.
    toggle = "void ExtensionsToolbarDesktop::ToggleExtensionsMenu() {\n"
    return [(
        toggle,
        toggle +
        "  if (BrowserView* const browser_view =\n"
        "          BrowserView::GetBrowserViewForBrowser(browser_)) {\n"
        "    browser_view->RevealTopChromeForExtensionsMenu();\n"
        "  }\n",
    )]


def _region_header_replacements():
    return [
        (
            '#include "base/memory/raw_ptr.h"\n',
            '#include "base/memory/raw_ptr.h"\n'
            '#include "base/memory/weak_ptr.h"\n',
        ),
        (
            '  base::CallbackListSubscription paint_as_active_subscription_;\n',
            '  base::CallbackListSubscription paint_as_active_subscription_;\n'
            '\n'
            '  base::WeakPtrFactory<VerticalTabStripRegionView> weak_factory_{this};\n',
        ),
        (
            "  void SetFloatingStyleForLayout(FloatingStyle style,\n"
            "                                 int corner_radius,\n"
            "                                 bool below_toolbar);\n",
            "  // Breezer: `at_window_top` squares the top of a strip that runs from\n"
            "  // the window top under the window controls, even a detached one.\n"
            "  void SetFloatingStyleForLayout(FloatingStyle style,\n"
            "                                 int corner_radius,\n"
            "                                 bool below_toolbar,\n"
            "                                 bool at_window_top);\n"
            "\n"
            "  // Breezer: whether this region shows the Breezer sidebar document.\n"
            "  bool HostsBreezerWorkspace() const;\n"
            "  bool IsBreezerAutoHideSidebar() const;\n"
            "  // Breezer: the window title bar band drawn over the top of the\n"
            "  // document, with the window controls covering `controls_width` at the\n"
            "  // leading edge. Zero height when the region starts below the toolbar.\n"
            "  void SetBreezerTitlebarForLayout(int height, int controls_width);\n",
        ),
        (
            "  bool floating_below_toolbar_ = false;\n",
            "  bool floating_below_toolbar_ = false;\n"
            "  bool floating_at_window_top_ = false;\n",
        ),
    ]


def _region_replacements():
    hover_decision = """  const bool should_expand =
      !suppress_expand_on_hover_ &&
"""
    return [
        (
            '#include "components/tabs/public/tab_interface.h"\n',
            '#include "components/tabs/public/tab_interface.h"\n'
            '#include "content/public/browser/web_contents.h"\n',
        ),
        (
            hover_decision,
            """#if BUILDFLAG(ENABLE_EXTENSIONS)
  // With the frame visible, the strip itself handles auto-hide. On pointer
  // exit, a clicked button must not hold the strip open like an editor does.
  if (hovered == false && is_expanded_on_hover_ && IsBreezerAutoHideSidebar() &&
      browser_view()->UsesBreezerSidebarAddress()) {
    auto* workspace = FindBreezerWorkspace(this);
    auto* contents = browser_view()->GetActiveWebContents();
    if (workspace && contents && workspace->GetFocusableView()->HasFocus() &&
        !workspace->IsEditingText()) {
      contents->Focus();
    }
  }
#endif

""" + hover_decision,
        ),
        (
            '#include "base/time/time.h"\n',
            '#include "base/location.h"\n'
            '#include "base/task/sequenced_task_runner.h"\n'
            '#include "base/time/time.h"\n',
        ),
        (
            '  if (state == tabs::VerticalTabStripCollapseState::kExpanded ||\n'
            '      state == tabs::VerticalTabStripCollapseState::kCollapsed) {\n'
            '    UpdateExpandOnHoverState();\n'
            '  }\n',
            '  if (state == tabs::VerticalTabStripCollapseState::kExpanded ||\n'
            '      state == tabs::VerticalTabStripCollapseState::kCollapsed) {\n'
            '    // Collapse completion notifies us inside GroupData::OnAnimationEnded.\n'
            '    // A floating zen sidebar holds a keep-expanded lock, so evaluating\n'
            '    // hover here can start a new motion before the old callback clears\n'
            '    // current_motion_, leaving the new animator without a motion.\n'
            '    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(\n'
            '        FROM_HERE,\n'
            '        base::BindOnce(&VerticalTabStripRegionView::UpdateExpandOnHoverState,\n'
            '                       weak_factory_.GetWeakPtr(), std::nullopt));\n'
            '  }\n',
        ),
        (
            '  if (IsHitInView(bottom_button_container_, point)) {\n',
            '  if (bottom_button_container_->GetVisible() &&\n'
            '      IsHitInView(bottom_button_container_, point)) {\n',
        ),
        (
            "      region->GetViewByID(BreezerWorkspaceView::kViewId));\n"
            "}\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n",
            "      region->GetViewByID(BreezerWorkspaceView::kViewId));\n"
            "}\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "// The document fills the region, so it takes the region's floating shape:\n"
            "// rounded except along an attached window edge, and square at the top\n"
            "// where it joins the toolbar or the window top.\n"
            "gfx::RoundedCornersF BreezerWorkspaceCorners(\n"
            "    VerticalTabStripRegionView::FloatingStyle style,\n"
            "    int corner_radius,\n"
            "    bool below_toolbar,\n"
            "    bool at_window_top) {\n"
            "  using FloatingStyle = VerticalTabStripRegionView::FloatingStyle;\n"
            "  if (style == FloatingStyle::kNone) {\n"
            "    return gfx::RoundedCornersF();\n"
            "  }\n"
            "  const bool rtl = base::i18n::IsRTL();\n"
            "  const bool round_top =\n"
            "      (style == FloatingStyle::kDetached && !at_window_top) || !below_toolbar;\n"
            "  const bool round_left =\n"
            "      style != (rtl ? FloatingStyle::kAttachedTrailing\n"
            "                    : FloatingStyle::kAttachedLeading);\n"
            "  const bool round_right =\n"
            "      style != (rtl ? FloatingStyle::kAttachedLeading\n"
            "                    : FloatingStyle::kAttachedTrailing);\n"
            "  const float radius = corner_radius;\n"
            "  return gfx::RoundedCornersF(round_top && round_left ? radius : 0,\n"
            "                              round_top && round_right ? radius : 0,\n"
            "                              round_right ? radius : 0,\n"
            "                              round_left ? radius : 0);\n"
            "}\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n",
        ),
        # The band under the window controls drags the window. On macOS this
        # also routes the click past the document's native view.
        (
            "  if (IsHitInView(resize_area_, point)) {\n"
            "    return false;\n"
            "  }\n",
            "  if (resize_area_->GetVisible() && IsHitInView(resize_area_, point)) {\n"
            "    return false;\n"
            "  }\n"
            "\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "  // Classify the document before hidden native controls, which can retain\n"
            "  // stale bounds. AppKit drops caption hits before reaching the WebView.\n"
            "  if (BreezerWorkspaceView* const workspace = FindBreezerWorkspace(this);\n"
            "      workspace && workspace->IsDrawn() && IsHitInView(workspace, point)) {\n"
            "    return workspace->IsPointInTitlebar(\n"
            "        views::View::ConvertPointToTarget(this, workspace, point));\n"
            "  }\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n",
        ),
        (
            "void VerticalTabStripRegionView::AddedToWidget() {\n",
            "bool VerticalTabStripRegionView::HostsBreezerWorkspace() const {\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "  const auto* const workspace = views::AsViewClass<BreezerWorkspaceView>(\n"
            "      GetViewByID(BreezerWorkspaceView::kViewId));\n"
            "  return workspace && workspace->is_available();\n"
            "#else\n"
            "  return false;\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "}\n"
            "\n"
            "bool VerticalTabStripRegionView::IsBreezerAutoHideSidebar() const {\n"
            "  return browser_view()->browser()->GetProfile()->GetPrefs()->GetString(\n"
            "             breezer_workspace::prefs::kSidebarMode) == \"autoHide\";\n"
            "}\n"
            "\n"
            "void VerticalTabStripRegionView::SetBreezerTitlebarForLayout(\n"
            "    int height,\n"
            "    int controls_width) {\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "  if (BreezerWorkspaceView* const workspace = FindBreezerWorkspace(this)) {\n"
            "    workspace->SetTitlebar(height, controls_width);\n"
            "  }\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "}\n"
            "\n"
            "void VerticalTabStripRegionView::AddedToWidget() {\n",
        ),
        # Breezer's document spaces its own content; the native margins would
        # show as frame-colored bands above and below it.
        (
            "  available.Inset(interior_margin_);\n",
            "  if (!HostsBreezerWorkspace()) {\n"
            "    available.Inset(interior_margin_);\n"
            "  }\n",
        ),
        (
            "  shadow_frame_->SetBoundsRect(GetLocalBounds());\n",
            "  shadow_frame_->SetBoundsRect(GetLocalBounds());\n"
            "#if BUILDFLAG(ENABLE_EXTENSIONS)\n"
            "  // Also runs after the document is (re)created or becomes available,\n"
            "  // which a style change alone would miss. Both calls are no-ops unless\n"
            "  // something changed.\n"
            "  UpdateResizeAreaVisibility();\n"
            "  // The edge is placed in local coordinates; the region is inset from the\n"
            "  // window edge when it floats (zen mode).\n"
            "  if (!state_controller_->IsTabStripRightAligned()) {\n"
            "    resize_area_->SetX(width() - resize_area_width_);\n"
            "  }\n"
            "  if (BreezerWorkspaceView* const workspace = FindBreezerWorkspace(this)) {\n"
            "    // A hidden auto-hide strip is only a reveal edge. Do not paint\n"
            "    // a six-pixel slice of the document's controls into that edge.\n"
            "    // An unavailable (closed or crashed) document stays hidden, as\n"
            "    // UpdateAvailability() left it, so the native tabs keep the space.\n"
            "    workspace->SetVisible(\n"
            "        workspace->is_available() &&\n"
            "        (!IsBreezerAutoHideSidebar() ||\n"
            "         is_expanded_on_hover_ ||\n"
            "         width() > BreezerCollapsedWidth(browser_view()->browser())));\n"
            "    workspace->SetCornerRadii(BreezerWorkspaceCorners(\n"
            "        floating_style_, floating_corner_radius_, floating_below_toolbar_,\n"
            "        floating_at_window_top_));\n"
            "    browser_view()->UpdateBreezerCaptionButtons();\n"
            "  }\n"
            "#endif  // BUILDFLAG(ENABLE_EXTENSIONS)\n",
        ),
        (
            "void VerticalTabStripRegionView::UpdateResizeAreaVisibility() {\n"
            "  if (floating_style_ != FloatingStyle::kNone) {\n",
            "void VerticalTabStripRegionView::UpdateResizeAreaVisibility() {\n"
            "  // Breezer's unpinned (zen mode) sidebar keeps its resize edge.\n"
            "  if (floating_style_ != FloatingStyle::kNone &&\n"
            "      !(HostsBreezerWorkspace() &&\n"
            "        browser_view()->IsZenModeEnabledForLayout() &&\n"
            "        !browser_view()->IsZenModeSideChromePinned())) {\n",
        ),
        (
            "void VerticalTabStripRegionView::SetFloatingStyleForLayout(FloatingStyle style,\n"
            "                                                           int corner_radius,\n"
            "                                                           bool below_toolbar) {\n"
            "  if (floating_style_ == style && floating_corner_radius_ == corner_radius &&\n"
            "      floating_below_toolbar_ == below_toolbar) {\n"
            "    return;\n"
            "  }\n"
            "  floating_style_ = style;\n"
            "  floating_corner_radius_ = corner_radius;\n"
            "  floating_below_toolbar_ = below_toolbar;\n",
            "void VerticalTabStripRegionView::SetFloatingStyleForLayout(FloatingStyle style,\n"
            "                                                           int corner_radius,\n"
            "                                                           bool below_toolbar,\n"
            "                                                           bool at_window_top) {\n"
            "  if (floating_style_ == style && floating_corner_radius_ == corner_radius &&\n"
            "      floating_below_toolbar_ == below_toolbar &&\n"
            "      floating_at_window_top_ == at_window_top) {\n"
            "    return;\n"
            "  }\n"
            "  floating_style_ = style;\n"
            "  floating_corner_radius_ = corner_radius;\n"
            "  floating_below_toolbar_ = below_toolbar;\n"
            "  floating_at_window_top_ = at_window_top;\n",
        ),
        (
            "    const bool round_top = style == FloatingStyle::kDetached || !below_toolbar;\n",
            "    // Breezer: a detached strip running from the window top joins it square.\n"
            "    const bool round_top =\n"
            "        (style == FloatingStyle::kDetached && !at_window_top) ||\n"
            "        !below_toolbar;\n",
        ),
    ]


def _region_test_replacements():
    anchor = (
        'IN_PROC_BROWSER_TEST_F(VerticalTabStripRegionViewTest,\n'
        '                       SeparatorVisibilityChangesWithCollapsedState) {\n'
    )
    tests = '''IN_PROC_BROWSER_TEST_F(VerticalTabStripRegionViewTest,
                       BreezerFloatingCollapseKeepsHoverMotion) {
  auto rich_animations = gfx::AnimationTestApi::SetRichAnimationRenderMode(
      gfx::Animation::RichAnimationRenderMode::FORCE_ENABLED);
  gfx::ScopedAnimationDurationScaleMode duration(
      gfx::ScopedAnimationDurationScaleMode::NORMAL_DURATION);
  auto* prefs = browser()->GetProfile()->GetPrefs();
  prefs->SetBoolean(prefs::kHeliumZenMode, true);
  prefs->SetBoolean(prefs::kHeliumZenModeSidebarPinned, false);
  SetupExpandedVerticalTabStrip();

  for (int attempt = 0; attempt < 3; ++attempt) {
    state_controller()->RequestCollapse(true);
    // Collapse completion holds a zen keep-expanded lock. The hover motion
    // must start after GroupData has finished clearing the collapse motion.
    ASSERT_TRUE(base::test::RunUntil([&]() {
      return state_controller()->IsCollapsed() &&
             region_view()->is_expanded_on_hover() && !IsAnimatingSize();
    }));
    state_controller()->RequestCollapse(false);
    ASSERT_TRUE(base::test::RunUntil([&]() {
      return !state_controller()->IsCollapsed() && !IsAnimatingSize();
    }));
  }
}

IN_PROC_BROWSER_TEST_F(VerticalTabStripRegionViewTest,
                       BreezerHiddenControlsDoNotClaimCaption) {
  SetupExpandedVerticalTabStrip();
  auto* bottom = region_view()->GetBottomContainer();
  // Hidden Views retain their old bounds and HitTestPoint ignores visibility.
  bottom->SetBoundsRect(gfx::Rect(0, 0, 200, 200));
  for (views::View* child : bottom->children()) {
    child->SetVisible(false);
  }
  bottom->SetVisible(false);
  gfx::Point point(20, 100);
  views::View::ConvertPointToTarget(bottom, region_view(), &point);
  ASSERT_TRUE(region_view()->GetLocalBounds().Contains(point));
  EXPECT_FALSE(region_view()->IsPositionInWindowCaption(point));
}

'''
    return [
        (
            '#include "chrome/browser/ui/views/tabs/vertical/vertical_tab_strip_top_container.h"\n',
            '#include "chrome/browser/ui/views/tabs/vertical/vertical_tab_strip_top_container.h"\n'
            '#include "chrome/browser/ui/views/tabs/vertical/vertical_tab_strip_bottom_container.h"\n'
            '#include "components/prefs/pref_service.h"\n'
            '#include "ui/gfx/animation/animation_test_api.h"\n',
        ),
        (anchor, tests + anchor),
    ]


def _layout_replacements():
    return [
        (
            "void InsetHorizontal(gfx::Rect& rect, int amount, bool leading) {\n"
            "  rect.Inset(\n"
            "      gfx::Insets::TLBR(0, leading ? amount : 0, 0, !leading ? amount : 0));\n"
            "}\n",
            "void InsetHorizontal(gfx::Rect& rect, int amount, bool leading) {\n"
            "  rect.Inset(\n"
            "      gfx::Insets::TLBR(0, leading ? amount : 0, 0, !leading ? amount : 0));\n"
            "}\n"
            "\n"
            "// Breezer: `params` narrowed to start at `leading_edge`. Unchanged when the\n"
            "// edge is at or before the client area's leading edge.\n"
            "BrowserLayoutParams BesideBreezerSidebar(BrowserLayoutParams params,\n"
            "                                         int leading_edge) {\n"
            "  params.InsetHorizontal(\n"
            "      std::max(0, leading_edge - params.visual_client_area.x()),\n"
            "      /*leading=*/true);\n"
            "  return params;\n"
            "}\n",
        ),
        (
            "  const ZenModeLayoutState zen = GetZenModeLayoutState(\n"
            "      delegate(), layout_data_->tab_strip_type == TabStripType::kVertical);\n"
            "  std::optional<int> dynamic_tab_strip_top;\n",
            "  ZenModeLayoutState zen = GetZenModeLayoutState(\n"
            "      delegate(), layout_data_->tab_strip_type == TabStripType::kVertical);\n"
            "  // Breezer: the sidebar address replaces the top bar. A floating sidebar\n"
            "  // then meets the window's edges, so the window controls sit at the same\n"
            "  // place on it as on an attached one.\n"
            "  auto* const breezer_view =\n"
            "      views::AsViewClass<BrowserView>(views().browser_view.get());\n"
            "  const bool breezer_sidebar_address =\n"
            "      zen.enabled && breezer_view && breezer_view->UsesBreezerSidebarAddress();\n"
            "  if (breezer_sidebar_address) {\n"
            "    zen.vertical_tab_strip_padding = 0;\n"
            "    zen.vertical_tab_strip_top_padding = 0;\n"
            "  }\n"
            "  // Window controls that are not over the sidebar get a strip above the\n"
            "  // page. On macOS they are drawn over a sidebar on their side and hide\n"
            "  // with it. Elsewhere it would cover them, so it starts below them.\n"
            "  int breezer_controls_strip = 0;\n"
            "  bool breezer_sidebar_below_strip = false;\n"
            "  // First-run setup fills the window, so it needs the strip as well.\n"
            "  if ((breezer_sidebar_address ||\n"
            "       (breezer_view && breezer_view->IsBreezerSetup())) &&\n"
            "      !is_fullscreen(layout_data_->window_state)) {\n"
            "    const auto leading = params.leading_exclusion.ContentWithPadding();\n"
            "    const auto trailing = params.trailing_exclusion.ContentWithPadding();\n"
            "    const bool controls_beside_sidebar =\n"
            "        delegate().IsVerticalTabStripRightAligned() ? !trailing.IsEmpty()\n"
            "                                                    : !leading.IsEmpty();\n"
            "#if BUILDFLAG(IS_MAC)\n"
            "    const bool needs_strip =\n"
            "        breezer_sidebar_address && !controls_beside_sidebar;\n"
            "#else\n"
            "    const bool needs_strip = true;\n"
            "    breezer_sidebar_below_strip = controls_beside_sidebar;\n"
            "#endif\n"
            "    if (needs_strip) {\n"
            "      breezer_controls_strip =\n"
            "          base::ClampCeil(std::max(leading.height(), trailing.height()));\n"
            "    }\n"
            "  }\n"
            "  if (breezer_view) {\n"
            "    breezer_view->SetBreezerControlsStripForLayout(breezer_controls_strip);\n"
            "  }\n"
            "  std::optional<int> dynamic_tab_strip_top;\n",
        ),
        (
            "    if (zen.floating_vertical_tab_strip) {\n"
            "      floating_style = FloatingStyle::kDetached;\n",
            "    if (zen.floating_vertical_tab_strip && breezer_sidebar_address) {\n"
            "      floating_style = vertical_right_aligned\n"
            "                           ? FloatingStyle::kAttachedTrailing\n"
            "                           : FloatingStyle::kAttachedLeading;\n"
            "    } else if (zen.floating_vertical_tab_strip) {\n"
            "      floating_style = FloatingStyle::kDetached;\n",
        ),
        (
            "  const bool vertical_right_aligned =\n"
            "      delegate().IsVerticalTabStripRightAligned();\n"
            "\n"
            "  if (IsParentedTo(views().organizer_tray, views().browser_view)) {\n",
            "  const bool vertical_right_aligned =\n"
            "      delegate().IsVerticalTabStripRightAligned();\n"
            "  // Breezer: the sidebar document runs the full window height. The window\n"
            "  // controls are drawn over its top and the toolbar sits beside it. In zen\n"
            "  // mode a floating sidebar keeps its inset below the toolbar. Fullscreen,\n"
            "  // a collapsed rail or right-aligned sidebar, and\n"
            "  // Chromium's own tab rows keep the upstream layout.\n"
            "  // Hover expansion leaves the controller collapsed. Keep autoHide\n"
            "  // full height through its reveal and closing animation.\n"
            "  const bool breezer_full_height_sidebar =\n"
            "      layout_data_->tab_strip_type == TabStripType::kVertical &&\n"
            "      !zen.floating_vertical_tab_strip &&\n"
            "      (!zen.enabled || (delegate().IsZenModeTopChromePinned() &&\n"
            "                        zen.top_chrome_ratio >= 1.0f)) &&\n"
            "      zen.ShouldLayoutVerticalTabStrip() && !vertical_right_aligned &&\n"
            "      !base::i18n::IsRTL() && !is_fullscreen(layout_data_->window_state) &&\n"
            "      delegate().IsToolbarVisible() &&\n"
            "      IsParentedTo(views().top_container, views().browser_view) &&\n"
            "      IsParentedTo(views().vertical_tab_strip_region_view,\n"
            "                   views().browser_view) &&\n"
            "      (!delegate().IsVerticalTabStripCollapsed() ||\n"
            "       (views().vertical_tab_strip_region_view->IsBreezerAutoHideSidebar() &&\n"
            "        (views().vertical_tab_strip_region_view->is_expanded_on_hover() ||\n"
            "         layout_data_->vertical_tab_strip_animation.expand_on_hover_width >\n"
            "             0.0))) &&\n"
            "      views().vertical_tab_strip_region_view->HostsBreezerWorkspace();\n"
            "  // Where the top bar starts beside a full-height sidebar, including\n"
            "  // hover expansion over the page and a floating zen sidebar.\n"
            "  int breezer_sidebar_edge = 0;\n"
            "\n"
            "  if (IsParentedTo(views().organizer_tray, views().browser_view)) {\n",
        ),
        (
            "      int top_offset = vertical_tab_strip_animation.top_offset;\n"
            "      if (zen.enabled) {\n"
            "        top_offset = ScaleExtent(top_offset, zen.top_chrome_ratio);\n"
            "      }\n"
            "\n"
            "      const int vertical_tab_strip_height =\n"
            "          std::max(0, params.visual_client_area.height() - top_offset -\n"
            "                          zen.vertical_tab_strip_top_padding -\n"
            "                          zen.vertical_tab_strip_padding);\n"
            "      vertical_tab_strip_bounds = {\n"
            "          vertical_tab_strip_x,\n"
            "          params.visual_client_area.y() + top_offset +\n"
            "              zen.vertical_tab_strip_top_padding,\n"
            "          vertical_tab_strip_width, vertical_tab_strip_height};\n",
            "      int top_offset = vertical_tab_strip_animation.top_offset;\n"
            "      if (zen.enabled) {\n"
            "        top_offset = ScaleExtent(top_offset, zen.top_chrome_ratio);\n"
            "      }\n"
            "      // An attached full-height sidebar starts at the window top.\n"
            "      if (breezer_full_height_sidebar) {\n"
            "        top_offset = 0;\n"
            "      }\n"
            "      if (breezer_sidebar_below_strip) {\n"
            "        top_offset = breezer_controls_strip;\n"
            "      }\n"
            "\n"
            "      const int vertical_tab_strip_height =\n"
            "          std::max(0, params.visual_client_area.height() - top_offset -\n"
            "                          zen.vertical_tab_strip_top_padding -\n"
            "                          zen.vertical_tab_strip_padding);\n"
            "      vertical_tab_strip_bounds = {\n"
            "          vertical_tab_strip_x,\n"
            "          params.visual_client_area.y() + top_offset +\n"
            "              zen.vertical_tab_strip_top_padding,\n"
            "          vertical_tab_strip_width, vertical_tab_strip_height};\n",
        ),
        (
            "      if (zen.floating_vertical_tab_strip) {\n"
            "        vertical_tab_strip_bounds = SlideBoundsFromSide(\n"
            "            vertical_tab_strip_bounds, params.visual_client_area,\n"
            "            zen.side_chrome_ratio, vertical_right_aligned);\n"
            "      }\n",
            "      if (zen.floating_vertical_tab_strip) {\n"
            "        vertical_tab_strip_bounds = SlideBoundsFromSide(\n"
            "            vertical_tab_strip_bounds, params.visual_client_area,\n"
            "            zen.side_chrome_ratio, vertical_right_aligned);\n"
            "      }\n"
            "      // The toolbar clears the visible width, including hover expansion\n"
            "      // which overlaps the page without changing the content inset.\n"
            "      if (breezer_full_height_sidebar) {\n"
            "        breezer_sidebar_edge = vertical_tab_strip_bounds.right();\n"
            "      }\n",
        ),
        # The top container is laid out beside the sidebar, in the area left
        # after the sidebar's inset, so it needs no bookmarks or separator shift.
        (
            "    // Calculate the params for laying out the top container.\n"
            "    const BrowserLayoutParams& parent_params =\n"
            "        layout_data_->tab_strip_type == TabStripType::kVertical\n"
            "            ? top_container_parent_params\n"
            "            : params;\n",
            "    // Calculate the params for laying out the top container.\n"
            "    const BrowserLayoutParams breezer_beside_sidebar_params =\n"
            "        BesideBreezerSidebar(params, breezer_sidebar_edge);\n"
            "    const BrowserLayoutParams& parent_params =\n"
            "        layout_data_->tab_strip_type == TabStripType::kVertical &&\n"
            "                !breezer_full_height_sidebar\n"
            "            ? top_container_parent_params\n"
            "            : breezer_beside_sidebar_params;\n",
        ),
        (
            "    if (layout_data_->tab_strip_type == TabStripType::kVertical &&\n"
            "        !zen.floating_vertical_tab_strip) {\n"
            "      auto& top_container_children = top_container_layout.children;\n",
            "    if (layout_data_->tab_strip_type == TabStripType::kVertical &&\n"
            "        !zen.floating_vertical_tab_strip && !breezer_full_height_sidebar) {\n"
            "      auto& top_container_children = top_container_layout.children;\n",
        ),
        (
            "    views().vertical_tab_strip_region_view->SetHasLeadingExclusionForLayout(\n"
            "        has_leading_exclusion);\n",
            "    views().vertical_tab_strip_region_view->SetHasLeadingExclusionForLayout(\n"
            "        has_leading_exclusion);\n"
            "    // The band matches the toolbar row beside the sidebar. A full-height\n"
            "    // sidebar starts at the window top, so the row's height is the band's.\n"
            "    int breezer_titlebar_height =\n"
            "        breezer_full_height_sidebar ? vertical_tab_strip_animation.top_offset\n"
            "                                    : 0;\n"
            "    if (breezer_sidebar_address &&\n"
            "        !is_fullscreen(layout_data_->window_state)) {\n"
            "      // Without a top bar the sidebar itself has to clear the window\n"
            "      // controls, and its band is the only place left to drag the window.\n"
            "      breezer_titlebar_height = std::max(\n"
            "          0, base::ClampCeil(std::max(\n"
            "                 browser_params.leading_exclusion.ContentWithPadding()\n"
            "                     .height(),\n"
            "                 browser_params.trailing_exclusion.ContentWithPadding()\n"
            "                     .height())) -\n"
            "                 tabstrip_bounds->y());\n"
            "    }\n"
            "    views().vertical_tab_strip_region_view->SetBreezerTitlebarForLayout(\n"
            "        breezer_titlebar_height,\n"
            "        base::ClampCeil(\n"
            "            browser_params.leading_exclusion.ContentWithPadding().width()) -\n"
            "            std::max(0, tabstrip_bounds->x()));\n",
        ),
        # The hidden top bar ends at the window's top edge. The page and side
        # panel start below the strip instead.
        (
            "  // Lay out the main area background.\n"
            "  ProposedLayout* main_background_layout = nullptr;\n",
            "  params.SetTop(\n"
            "      std::max(params.visual_client_area.y(), breezer_controls_strip));\n"
            "\n"
            "  // Lay out the main area background.\n"
            "  ProposedLayout* main_background_layout = nullptr;\n",
        ),
        (
            "    params.SetTop(top_container_layout.bounds.bottom());\n"
            "  }\n"
            "\n"
            "  if (layout_data_->tab_strip_type == TabStripType::kVertical &&\n",
            "    params.SetTop(std::max(top_container_layout.bounds.bottom(),\n"
            "                           breezer_controls_strip));\n"
            "  }\n"
            "\n"
            "  if (layout_data_->tab_strip_type == TabStripType::kVertical &&\n",
        ),
        # A top bar replaced by the sidebar address is not drawn. Keyboard focus
        # skips it, and prompts use the places Chromium has for a missing toolbar.
        (
            "  // Make final visual adjustments required for child views to paint.\n",
            "  if (const auto it = layout.children.find(views().top_container);\n"
            "      it != layout.children.end()) {\n"
            "    it->second.visibility = !breezer_sidebar_address;\n"
            "  }\n"
            "\n"
            "  // Make final visual adjustments required for child views to paint.\n",
        ),
        # A full-height floating sidebar starts at the window top, beside the
        # top bar rather than below it.
        (
            "    if (zen.floating_vertical_tab_strip && zen.TopChromeVisible() &&\n"
            "        top_container_layout.bounds.height() > 0) {\n",
            "    if (zen.floating_vertical_tab_strip && zen.TopChromeVisible() &&\n"
            "        !breezer_full_height_sidebar &&\n"
            "        top_container_layout.bounds.height() > 0) {\n",
        ),
        # The top container is laid out here instead while the assistant panel
        # shares the toolbar row.
        (
            "    const gfx::Rect top_container_local_bounds = CalculateTopContainerLayout(\n"
            "        top_container_layout,\n"
            "        params.InLocalCoordinates(params.visual_client_area), needs_exclusion);\n"
            "    top_container_layout.bounds =\n"
            "        GetTopContainerBoundsInParent(top_container_local_bounds, params);\n",
            "    const BrowserLayoutParams top_container_params =\n"
            "        BesideBreezerSidebar(params, breezer_sidebar_edge);\n"
            "    const gfx::Rect top_container_local_bounds = CalculateTopContainerLayout(\n"
            "        top_container_layout,\n"
            "        top_container_params.InLocalCoordinates(\n"
            "            top_container_params.visual_client_area),\n"
            "        needs_exclusion);\n"
            "    top_container_layout.bounds = GetTopContainerBoundsInParent(\n"
            "        top_container_local_bounds, top_container_params);\n",
        ),
        (
            "    views().vertical_tab_strip_region_view->SetFloatingStyleForLayout(\n"
            "        floating_style, floating_corner_radius, below_toolbar);\n",
            "    views().vertical_tab_strip_region_view->SetFloatingStyleForLayout(\n"
            "        floating_style, floating_corner_radius, below_toolbar,\n"
            "        /*at_window_top=*/breezer_full_height_sidebar);\n",
        ),
    ]



def _toolbar_replacements():
    press = "void ToolbarView::VerticalTabsCollapseButtonPressed(const ui::Event& event) {\n"
    return [
        (
            '#include "ui/gfx/paint_vector_icon.h"\n',
            '#include "ui/gfx/paint_vector_icon.h"\n'
            '#include "ui/gfx/vector_icon_types.h"\n'
            '#include "base/scoped_observation.h"\n'
            '#include "chrome/browser/extensions/api/side_panel/side_panel_service.h"\n'
            '#include "chrome/browser/ui/helium/breezer_workspace_prefs.h"\n'
            '#include "extensions/common/extension.h"\n',
        ),
        (
            "  if (extensions_container) {\n",
            """  // Keep the assistant beside Extensions even with horizontal tabs.
  if (!browser_->GetProfile()->IsOffTheRecord() &&
      !browser_->GetProfile()->IsGuestSession()) {
    static constexpr gfx::PathElement kWindPath[] = {
        gfx::CANVAS_DIMENSIONS, 24, gfx::STROKE, 2,
        gfx::MOVE_TO, 9.8f, 4.4f, gfx::ARC_TO, 2, 2, 0, 1, 1, 11, 8,
        gfx::H_LINE_TO, 2,
        gfx::MOVE_TO, 17.5f, 8, gfx::ARC_TO, 2.5f, 2.5f, 0, 1, 1, 19.5f, 12,
        gfx::H_LINE_TO, 2,
        gfx::MOVE_TO, 12.8f, 19.6f, gfx::ARC_TO, 2, 2, 0, 1, 0, 14, 16,
        gfx::H_LINE_TO, 2};
    static constexpr gfx::VectorIconRep kWindReps[] = {{kWindPath}};
    static constexpr gfx::VectorIcon kWindIcon(kWindReps, 1, "BreezerAI");
    // A window can be created before the extension worker has checked the
    // installed component, or after another window has already installed it.
    class AssistantButton final : public ToolbarButton,
                                  public extensions::SidePanelService::Observer {
     public:
      using ToolbarButton::ToolbarButton;

      void Observe(Profile* profile) {
        SetVisible(false);
        auto* service = extensions::SidePanelService::Get(profile);
        if (!service) {
          return;
        }
        observation_.Observe(service);
        const auto* extension = extensions::ExtensionRegistry::Get(profile)
                                    ->enabled_extensions().GetByID(
                                        breezer_workspace::kExtensionId);
        if (extension) {
          OnPanelOptionsChanged(extension->id(),
                                service->GetOptions(*extension, std::nullopt));
        }
      }

      void OnPanelOptionsChanged(
          const extensions::ExtensionId& id,
          const extensions::api::side_panel::PanelOptions& options) override {
        if (id == breezer_workspace::kExtensionId && !options.tab_id) {
          SetVisible(options.enabled.value_or(false) &&
                     options.path == "panel.html");
        }
      }

      void OnSidePanelServiceShutdown() override {
        observation_.Reset();
        SetVisible(false);
      }

     private:
      base::ScopedObservation<extensions::SidePanelService,
                              extensions::SidePanelService::Observer>
          observation_{this};
    };
    auto button = std::make_unique<AssistantButton>(
        base::BindRepeating(callback, browser_, IDC_TOGGLE_BREEZER_AI));
    auto* assistant = button.get();
    // AddChildView needs view metadata, which a local class can't declare.
    AddChildView(std::unique_ptr<ToolbarButton>(std::move(button)));
    assistant->Observe(browser_->GetProfile());
    assistant->SetVectorIcon(kWindIcon);
    assistant->SetHorizontalAlignment(gfx::ALIGN_CENTER);
    const auto label = l10n_util::GetStringUTF16(IDS_BREEZER_AI);
    assistant->SetTooltipText(label);
    assistant->GetViewAccessibility().SetName(label);
  }

  if (extensions_container) {
""",
        ),
        (
            press,
            press +
            "  if (browser_view_->IsZenModeEnabledForLayout() &&\n"
            "      !browser_->GetProfile()->IsOffTheRecord()) {\n"
            "    browser_view_->ToggleZenModeSideChrome();\n"
            "    return;\n"
            "  }\n",
        ),
        (
            "  const bool should_show = controller && IsVerticalLayout() &&\n"
            "                           show_vertical_tabs_collapse_button_.GetValue() &&\n"
            "                           !zen_hide;\n",
            "  const bool breezer_sidebar = !browser_->GetProfile()->IsOffTheRecord();\n"
            "  const bool should_show = controller && IsVerticalLayout() &&\n"
            "      (breezer_sidebar ||\n"
            "       (show_vertical_tabs_collapse_button_.GetValue() && !zen_hide));\n",
        ),
        (
            "  const int text_id = controller->IsCollapsed() ? IDS_EXPAND_VERTICAL_TABS\n"
            "                                                : IDS_COLLAPSE_VERTICAL_TABS;\n",
            "  const bool collapsed = breezer_sidebar &&\n"
            "                                 browser_view_->IsZenModeEnabledForLayout()\n"
            "                             ? zen_hide\n"
            "                             : controller->IsCollapsed();\n"
            "  const int text_id = collapsed ? IDS_EXPAND_VERTICAL_TABS\n"
            "                                : IDS_COLLAPSE_VERTICAL_TABS;\n",
        ),
    ]


def _extension_host_replacements():
    """Lets the sidebar document mark its title bar buttons with app-region CSS."""
    return {
        EXTENSION_HOST_HEADER: [(
            "  void set_view(ExtensionView* view) { view_ = view; }\n",
            "  // Breezer: receives the document's app-region areas.\n"
            "  using DraggableRegionsCallback = base::RepeatingCallback<void(\n"
            "      const std::vector<blink::mojom::DraggableRegionPtr>&)>;\n"
            "  void SetDraggableRegionsCallback(DraggableRegionsCallback callback);\n"
            "\n"
            "  void set_view(ExtensionView* view) { view_ = view; }\n",
        ), (
            "  void ResizeDueToAutoResize(content::WebContents* source,\n"
            "                             const gfx::Size& new_size) override;\n",
            "  void ResizeDueToAutoResize(content::WebContents* source,\n"
            "                             const gfx::Size& new_size) override;\n"
            "  void DraggableRegionsChanged(\n"
            "      const std::vector<blink::mojom::DraggableRegionPtr>& regions,\n"
            "      content::WebContents* contents) override;\n",
        ), (
            "  std::unique_ptr<Delegate> delegate_;\n",
            "  std::unique_ptr<Delegate> delegate_;\n"
            "  DraggableRegionsCallback draggable_regions_callback_;\n",
        ), (
            '#include <memory>\n\n#include "base/memory/raw_ptr.h"\n',
            '#include <memory>\n#include <vector>\n\n'
            '#include "base/functional/callback.h"\n'
            '#include "base/memory/raw_ptr.h"\n',
        ), (
            '#include "extensions/buildflags/buildflags.h"\n\n#if !BUILDFLAG(IS_ANDROID)\n',
            '#include "extensions/buildflags/buildflags.h"\n'
            '#include "third_party/blink/public/mojom/page/draggable_region.mojom-forward.h"\n'
            '\n#if !BUILDFLAG(IS_ANDROID)\n',
        )],
        EXTENSION_HOST: [(
            "ExtensionViewHost::~ExtensionViewHost() = default;\n",
            "ExtensionViewHost::~ExtensionViewHost() = default;\n"
            "\n"
            "void ExtensionViewHost::SetDraggableRegionsCallback(\n"
            "    DraggableRegionsCallback callback) {\n"
            "  draggable_regions_callback_ = std::move(callback);\n"
            "  host_contents()->SetSupportsDraggableRegions(true);\n"
            "}\n"
            "\n"
            "void ExtensionViewHost::DraggableRegionsChanged(\n"
            "    const std::vector<blink::mojom::DraggableRegionPtr>& regions,\n"
            "    content::WebContents* contents) {\n"
            "  if (draggable_regions_callback_) {\n"
            "    draggable_regions_callback_.Run(regions);\n"
            "  }\n"
            "}\n",
        ), (
            '#include "extensions/buildflags/buildflags.h"\n',
            '#include "extensions/buildflags/buildflags.h"\n'
            '#include "third_party/blink/public/mojom/page/draggable_region.mojom.h"\n',
        )],
    }


def _setup_replacements():
    """Breezer's own setup replaces chrome://setup and gets the whole window."""
    contents = "chrome/browser/ui/views/frame/multi_contents_view"
    return {
        f"{contents}.h": [(
            '  void MaybeUpdateContentsBorderAndOverlay();\n',
            '  void MaybeUpdateContentsBorderAndOverlay();\n'
            '  // Breezer: first-run setup reaches the window edges.\n'
            '  void OnBreezerSetupChanged();\n',
        )],
        f"{contents}.cc": [(
            '  return browser_view_->GetIsNormalType() && is_rounded_frame_pref_enabled_ &&\n',
            '  return browser_view_->GetIsNormalType() && is_rounded_frame_pref_enabled_ &&\n'
            '         !browser_view_->IsBreezerSetup() &&\n',
        ), (
            'void MultiContentsView::MaybeUpdateBorderForZenReveal() {\n',
            'void MultiContentsView::OnBreezerSetupChanged() {\n'
            '  UpdateContentsBorderAndOverlay();\n'
            '  InvalidateLayout();\n'
            '}\n'
            '\n'
            'void MultiContentsView::MaybeUpdateBorderForZenReveal() {\n',
        )],
        "chrome/browser/ui/startup/startup_browser_creator_impl.cc": [(
            '    if (!profile_->GetPrefs()->GetBoolean(prefs::kHeliumDidOnboarding)) {\n'
            '      UrlsToTabs({GURL(chrome::kHeliumSetupURL)}, &tabs);\n'
            '      return {tabs, LaunchResult::kWithGivenUrls};\n'
            '    }\n',
            '    // Breezer: the extension opens first-run.html in a new profile. It asks\n'
            '    // about the connected services that chrome://setup asked about.\n',
        )],
        # Skipping setup leaves services off. Settings turns them on in place.
        "chrome/browser/resources/settings/privacy_page/services_page.ts": [(
            "    window.open('chrome://setup', '_blank');\n",
            "    this.setPrefValue('helium.services.user_consented', true);\n",
        )],
        "chrome/app/settings_strings.grdp": [(
            ' services are not available until setup is complete to ensure your privacy and consent.\n',
            ' services are off until you allow them. They provide extension downloads, !bangs and blocklist updates.\n',
        ), (
            '      Complete setup\n',
            '      Allow services\n',
        )],
    }


def replacements():
    """Per-file (before, after) pairs, applied after the workspace replacements."""
    return {
        REGION: _region_replacements(),
        REGION_HEADER: _region_header_replacements(),
        REGION_TEST: _region_test_replacements(),
        BROWSER_VIEW: _browser_view_replacements(),
        BROWSER_VIEW_HEADER: _browser_view_header_replacements(),
        EXTENSIONS_TOOLBAR: _extensions_toolbar_replacements(),
        LAYOUT: _layout_replacements(),
        TOOLBAR: _toolbar_replacements(),
        UI_FEATURES: [(
            "BASE_FEATURE(kHeliumNativeFrameMaterials, base::FEATURE_DISABLED_BY_DEFAULT);\n",
            "BASE_FEATURE(kHeliumNativeFrameMaterials, base::FEATURE_ENABLED_BY_DEFAULT);\n",
        )],
        FRAME_MATERIALS: [(
            "  return profile &&\n"
            "         profile->GetPrefs()->GetBoolean(prefs::kHeliumNativeFrameMaterials);\n",
            "  const auto* widget = browser_view->GetWidget();\n"
            "  return profile && !profile->IsOffTheRecord() &&\n"
            "         !(widget && widget->IsFullscreen()) &&\n"
            "         profile->GetPrefs()->GetBoolean(prefs::kHeliumNativeFrameMaterials);\n",
        )],
        MAC_WIDGET: [(
            "    browser_view_->FullscreenStateChanged();\n",
            "    browser_view_->FullscreenStateChanged();\n"
            "    UpdateBackground();\n",
        )],
        # A transparent button still takes clicks meant for the page below it.
        MAC_FRAME: [(
            "    [button_view setAlphaValue:opacity];\n",
            "    [button_view setAlphaValue:opacity];\n"
            "    [button_view setHidden:opacity <= 0];\n",
        )],
        # Without a top bar, the window controls in their strip keep working.
        WINDOWS_FRAME: [(
            "      !GetBrowserView()->IsZenModeEnabledForLayout() ||\n"
            "      GetBrowserView()->GetTopChromeRevealRatio() > 0.0f);\n",
            "      !GetBrowserView()->IsZenModeEnabledForLayout() ||\n"
            "      GetBrowserView()->UsesBreezerSidebarAddress() ||\n"
            "      GetBrowserView()->IsBreezerSetup() ||\n"
            "      GetBrowserView()->GetTopChromeRevealRatio() > 0.0f);\n",
        )],
        **_extension_host_replacements(),
        **_setup_replacements(),
    }


def merge(base):
    """Returns `base` with these replacements appended after its own."""
    result = {name: list(pairs) for name, pairs in base.items()}
    for name, pairs in replacements().items():
        result.setdefault(name, []).extend(pairs)
    return result
