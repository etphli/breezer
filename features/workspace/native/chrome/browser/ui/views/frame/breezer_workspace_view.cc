// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/ui/views/frame/breezer_workspace_view.h"

#include <algorithm>
#include <string>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/location.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/bind_post_task.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/extensions/extension_tab_util.h"
#include "chrome/browser/extensions/extension_view_host.h"
#include "chrome/browser/extensions/extension_view_host_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/themes/theme_service.h"
#include "chrome/browser/themes/theme_service_factory.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/browser/ui/helium/breezer_workspace_prefs.h"
#include "chrome/browser/ui/views/extensions/extension_popup.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "chrome/common/chrome_isolated_world_ids.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/editable_level.h"
#include "content/public/browser/focused_node_details.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "extensions/browser/extension_host.h"
#include "extensions/browser/unloaded_extension_reason.h"
#include "extensions/common/extension.h"
#include "mojo/public/cpp/bindings/callback_helpers.h"
#include "third_party/blink/public/mojom/page/draggable_region.mojom.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/color/color_provider.h"
#include "ui/gfx/color_utils.h"
#include "ui/gfx/geometry/point.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/controls/native/native_view_host.h"
#include "ui/views/layout/fill_layout.h"
#include "ui/views/view_utils.h"
#include "url/gurl.h"

// Shared by native New Tab controls and the bundled sidebar. The popup host
// belongs to the window, never to its active tab or the sidebar document.
bool chrome::MaybeShowFloatingBar(BrowserWindowInterface* browser) {
  if (!browser || browser->IsDeleteScheduled() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL) {
    return false;
  }
  Profile* profile = browser->GetProfile();
  if (profile->IsOffTheRecord() ||
      !profile->GetPrefs()->GetBoolean(breezer_workspace::prefs::kFloatingBar)) {
    return false;
  }
  auto* view = BrowserView::GetBrowserViewForBrowser(browser);
  auto* anchor = view ? view->contents_container() : nullptr;
  auto* registry = extensions::ExtensionRegistry::Get(profile);
  const auto* extension = registry ? registry->enabled_extensions().GetByID(
                                         breezer_workspace::kExtensionId)
                                   : nullptr;
  if (!anchor || !anchor->GetWidget() || !extension) {
    return false;
  }

  const GURL url = extension->ResolveExtensionURL(base::StrCat(
      {"floating-bar.html?w=",
       base::NumberToString(extensions::ExtensionTabUtil::GetWindowId(browser))}));
  // The host is registered before first paint, including during key repeat.
  auto* hosts = extensions::ExtensionHostRegistry::Get(profile);
  if (!hosts) {
    return false;
  }
  for (auto* host : hosts->GetHostsForExtension(extension->id())) {
    if (host->initial_url() == url) {
      host->host_contents()->Focus();
      return true;
    }
  }
  auto host = extensions::ExtensionViewHostFactory::CreatePopupHost(
      *extension, url, browser);
  if (!host) {
    return false;
  }
  ExtensionPopup::ShowPopup(browser, std::move(host), views::BubbleAnchor(anchor),
                            views::BubbleBorder::NONE, PopupShowAction::kShow,
                            base::DoNothing());
  return true;
}

BreezerWorkspaceView::BreezerWorkspaceView(
    BrowserWindowInterface& browser,
    AvailabilityChangedCallback availability_changed)
    : browser_(browser),
      availability_changed_(std::move(availability_changed)) {
  SetID(kViewId);
  SetLayoutManager(std::make_unique<views::FillLayout>());

  // Private windows keep the native layout; the extension is not allowed in
  // incognito and the sidebar must not touch the regular profile from there.
  Profile* const profile = browser_->GetProfile();
  if (profile && !profile->IsOffTheRecord()) {
    if (auto* const registry = extensions::ExtensionRegistry::Get(profile)) {
      registry_observation_.Observe(registry);
    }
    if (auto* const host_registry =
            extensions::ExtensionHostRegistry::Get(profile)) {
      host_registry_observation_.Observe(host_registry);
    }
    // The tab region is built before BrowserWindowFeatures creates the
    // extension window controller. Start the document after window setup has
    // returned to the UI event loop, when its window-scoped APIs are ready.
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE,
        base::BindOnce(&BreezerWorkspaceView::CreateExtensionContent,
                       weak_factory_.GetWeakPtr()));
  }
  was_available_ = is_available();
  SetVisible(was_available_);
}

BreezerWorkspaceView::~BreezerWorkspaceView() {
  ResetExtensionContent();
}

bool BreezerWorkspaceView::is_available() const {
  return extension_host_ && extension_view_;
}

BreezerWorkspaceView* BreezerWorkspaceView::FromBrowser(
    BrowserWindowInterface* browser) {
  if (!browser || browser->GetProfile()->IsOffTheRecord()) {
    return nullptr;
  }
  auto* view = BrowserView::GetBrowserViewForBrowser(browser);
  if (!view) {
    return nullptr;
  }
  auto* workspace =
      views::AsViewClass<BreezerWorkspaceView>(view->GetViewByID(kViewId));
  return workspace && workspace->is_available() ? workspace : nullptr;
}

bool BreezerWorkspaceView::SelectNumberedTab(
    int index,
    TabStripUserGestureDetails gesture) {
  if (index < 0 || index > 7) {
    return false;
  }
  auto* frame = GetSidebarFrame();
  if (!frame) {
    return false;
  }
  // Only this browser's sidebar receives the command. No page focus, synthetic
  // key event or extension worker's guess at the current window is involved.
  frame->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(base::StrCat({
          "!document.dispatchEvent(new CustomEvent('breezer-select-numbered-tab',"
          "{cancelable:true,detail:",
          base::NumberToString(index), "}))"})),
      // A renderer that exits before replying drops the callback; keep the
      // native selection then. Posting keeps that fallback out of the frame's
      // teardown, and the weak pointer skips it once this view is gone.
      mojo::WrapCallbackWithDefaultInvokeIfNotRun(
          base::BindPostTaskToCurrentDefault(
              base::BindOnce(&BreezerWorkspaceView::OnNumberedTabResult,
                             weak_factory_.GetWeakPtr(), index, gesture)),
          base::Value()),
      ISOLATED_WORLD_ID_CHROME_INTERNAL);
  return true;
}

void BreezerWorkspaceView::OnNumberedTabResult(
    int index,
    TabStripUserGestureDetails gesture,
    base::Value handled) {
  if (!browser_->IsDeleteScheduled() &&
      (!handled.is_bool() || !handled.GetBool())) {
    // Missing saved slots and a document still starting up keep the original
    // native tab/group selection. This bypasses the command hook, avoiding a loop.
    chrome::SelectNumberedTab(&*browser_, index, gesture);
  }
}

views::View* BreezerWorkspaceView::GetFocusableView() const {
  return extension_view_;
}

bool BreezerWorkspaceView::IsEditingText() const {
  auto* frame = GetSidebarFrame();
  return frame && content::WebContents::FromRenderFrameHost(frame)
                      ->IsFocusedElementEditable();
}

bool BreezerWorkspaceView::FocusAddress() {
  auto* frame = GetSidebarFrame();
  if (!frame || !IsDrawn()) {
    return false;
  }
  extension_view_->RequestFocus();
  frame->ExecuteJavaScriptInIsolatedWorld(
      u"document.dispatchEvent(new Event('breezer-focus-sidebar-address'))",
      base::NullCallback(), ISOLATED_WORLD_ID_CHROME_INTERNAL);
  return true;
}

void BreezerWorkspaceView::SetTitlebar(int height, int controls_width) {
  height = std::max(0, height);
  controls_width = std::max(0, controls_width);
  if (titlebar_height_ == height && titlebar_controls_width_ == controls_width) {
    return;
  }
  titlebar_height_ = height;
  titlebar_controls_width_ = controls_width;
  UpdateTitlebarArea();
}

bool BreezerWorkspaceView::IsPointInTitlebar(const gfx::Point& point) const {
  return is_available() && titlebar_height_ > 0 && point.y() >= 0 &&
         point.y() < titlebar_height_ && point.x() >= 0 &&
         point.x() < width() &&
         std::ranges::none_of(no_drag_areas_, [&](const gfx::Rect& area) {
           return area.Contains(point);
         });
}

void BreezerWorkspaceView::OnDraggableRegionsChanged(
    const std::vector<blink::mojom::DraggableRegionPtr>& regions) {
  no_drag_areas_.clear();
  for (const auto& region : regions) {
    if (!region->draggable) {
      no_drag_areas_.push_back(region->bounds);
    }
  }
}

void BreezerWorkspaceView::SetCornerRadii(const gfx::RoundedCornersF& radii) {
  if (corner_radii_ == radii) {
    return;
  }
  corner_radii_ = radii;
  UpdateCornerRadii();
}

void BreezerWorkspaceView::OnBoundsChanged(const gfx::Rect& previous_bounds) {
  views::View::OnBoundsChanged(previous_bounds);
  if (previous_bounds.width() != width()) {
    UpdateTitlebarArea();
  }
}

void BreezerWorkspaceView::OnThemeChanged() {
  views::View::OnThemeChanged();
  UpdateToolbarBackground();
}

content::RenderFrameHost* BreezerWorkspaceView::GetSidebarFrame() const {
  if (!is_available()) {
    return nullptr;
  }
  auto* frame = extension_host_->host_contents()->GetPrimaryMainFrame();
  const GURL& url = frame->GetLastCommittedURL();
  if (!frame->IsRenderFrameLive() || !url.SchemeIs("chrome-extension") ||
      url.GetHost() != breezer_workspace::kExtensionId ||
      url.GetPath() != "/workspace.html") {
    return nullptr;
  }
  return frame;
}

void BreezerWorkspaceView::UpdateToolbarBackground() {
  auto* frame = GetSidebarFrame();
  const auto* colors = GetColorProvider();
  if (!frame || !colors) {
    return;
  }
  const auto* theme_service =
      ThemeServiceFactory::GetForProfile(browser_->GetProfile());
  // Extension themes can set toolbar colors independently of the color
  // scheme. Clear the override so the workspace keeps its readable palette.
  std::string color;
  if (!theme_service || !theme_service->UsingExtensionTheme()) {
    color = color_utils::SkColorToRgbaString(colors->GetColor(kColorToolbar));
  }
  frame->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(base::StrCat({
          "document.documentElement?.style.setProperty('",
          "--native-toolbar-background', '", color, "')"})),
      base::NullCallback(), ISOLATED_WORLD_ID_CHROME_INTERNAL);
}

void BreezerWorkspaceView::UpdateTitlebarArea() {
  if (!extension_host_ || !extension_host_->host_contents()) {
    return;
  }
  // titlebar-area-* describes the free part of the title bar beside the
  // window controls. It stays non-empty while there is a band, so the
  // document always learns the band height even under the controls.
  gfx::Rect area;
  if (titlebar_height_ > 0 && width() > 0) {
    const int x = std::min(titlebar_controls_width_, width() - 1);
    area = gfx::Rect(x, 0, width() - x, titlebar_height_);
  }
  extension_host_->host_contents()->UpdateWindowControlsOverlay(area);
}

void BreezerWorkspaceView::UpdateCornerRadii() {
  // A no-op until the WebView has attached its native view; content creation
  // applies the stored radii again.
  if (extension_view_) {
    extension_view_->holder()->SetNativeViewCornerRadii(corner_radii_);
  }
}

void BreezerWorkspaceView::ReleaseExtensionContentSoon() {
  DetachExtensionContentSoon();
  UpdateAvailability();
}

void BreezerWorkspaceView::CreateExtensionContent() {
  if (extension_host_ || !registry_observation_.IsObserving() ||
      browser_->IsDeleteScheduled()) {
    return;
  }
  Profile* const profile = browser_->GetProfile();
  const extensions::Extension* const extension =
      extensions::ExtensionRegistry::Get(profile)->enabled_extensions().GetByID(
          breezer_workspace::kExtensionId);
  if (!extension) {
    return;
  }

  // The document reads its window from the URL so it never has to guess which
  // browser hosts it.
  const GURL url = extension->ResolveExtensionURL(base::StrCat(
      {"workspace.html#/sidebar?w=",
       base::NumberToString(
           extensions::ExtensionTabUtil::GetWindowId(&*browser_))}));
  extension_host_ = extensions::ExtensionViewHostFactory::CreateSidePanelHost(
      *extension, url, &*browser_, /*tab_interface=*/nullptr);
  if (!extension_host_) {
    return;
  }

  // window.close() (and other close requests) run this synchronously from
  // inside the host, so the handler must not destroy the host directly.
  extension_host_->SetCloseHandler(
      base::BindOnce(&BreezerWorkspaceView::HandleCloseExtensionHost,
                     weak_factory_.GetWeakPtr()));
  no_drag_areas_.clear();
  extension_host_->SetDraggableRegionsCallback(
      base::BindRepeating(&BreezerWorkspaceView::OnDraggableRegionsChanged,
                          weak_factory_.GetWeakPtr()));
  Observe(extension_host_->host_contents());

  auto extension_view =
      std::make_unique<ExtensionViewViews>(profile, extension_host_.get());
  extension_view->Init();
  extension_view_ = AddChildView(std::move(extension_view));
  view_observation_.Observe(extension_view_);
  UpdateTitlebarArea();
  UpdateCornerRadii();
  UpdateAvailability();
}

void BreezerWorkspaceView::ResetExtensionContent() {
  Observe(nullptr);
  view_observation_.Reset();
  if (extension_view_) {
    RemoveChildViewT(std::exchange(extension_view_, nullptr));
  }
  extension_host_.reset();
}

void BreezerWorkspaceView::DetachExtensionContentSoon() {
  Observe(nullptr);
  view_observation_.Reset();
  std::unique_ptr<ExtensionViewViews> view;
  if (extension_view_) {
    view = RemoveChildViewT(std::exchange(extension_view_, nullptr));
  }
  std::unique_ptr<extensions::ExtensionViewHost> host =
      std::move(extension_host_);
  if (view || host) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE,
        base::BindOnce(
            [](std::unique_ptr<ExtensionViewViews> view,
               std::unique_ptr<extensions::ExtensionViewHost> host) {
              // The WebView must go before the host it displays.
              view.reset();
              host.reset();
            },
            std::move(view), std::move(host)));
  }
}

void BreezerWorkspaceView::UpdateAvailability() {
  const bool available = is_available();
  SetVisible(available);
  if (available == was_available_) {
    return;
  }
  was_available_ = available;
  if (availability_changed_) {
    availability_changed_.Run(available);
  }
}

void BreezerWorkspaceView::HandleCloseExtensionHost(
    extensions::ExtensionHost* host) {
  if (host != extension_host_.get()) {
    return;
  }
  // Show the native tabs again. The document comes back when the extension
  // is loaded again, so a page that closes itself cannot loop.
  DetachExtensionContentSoon();
  UpdateAvailability();
}

void BreezerWorkspaceView::OnViewDestroying() {
  // The WebView is already being destroyed; only release the host.
  view_observation_.Reset();
  extension_view_ = nullptr;
  DetachExtensionContentSoon();
  UpdateAvailability();
}

void BreezerWorkspaceView::OnFocusChangedInPage(
    const content::FocusedNodeDetails& details) {
  // A click on a button or tab ends typing without moving focus between views.
  if (details.editable_level == content::EditableLevel::kNotEditable) {
    if (auto* view = BrowserView::GetBrowserViewForBrowser(&*browser_)) {
      view->ReleaseBreezerAddressFocus();
    }
  }
}

void BreezerWorkspaceView::PrimaryMainDocumentElementAvailable() {
  UpdateToolbarBackground();
}

void BreezerWorkspaceView::OnExtensionHostRenderProcessGone(
    content::BrowserContext* browser_context,
    extensions::ExtensionHost* host) {
  if (!extension_host_ || host != extension_host_.get()) {
    return;
  }
  // The extension service terminates the extension after this; the document is
  // recreated from OnExtensionLoaded once it is reloaded.
  DetachExtensionContentSoon();
  UpdateAvailability();
}

void BreezerWorkspaceView::OnExtensionHostRegistryShutdown(
    extensions::ExtensionHostRegistry* registry) {
  host_registry_observation_.Reset();
}

void BreezerWorkspaceView::OnExtensionLoaded(
    content::BrowserContext* browser_context,
    const extensions::Extension* extension) {
  if (extension->id() != breezer_workspace::kExtensionId) {
    return;
  }
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE,
      base::BindOnce(&BreezerWorkspaceView::CreateExtensionContent,
                     weak_factory_.GetWeakPtr()));
}

void BreezerWorkspaceView::OnExtensionUnloaded(
    content::BrowserContext* browser_context,
    const extensions::Extension* extension,
    extensions::UnloadedExtensionReason reason) {
  if (extension->id() != breezer_workspace::kExtensionId) {
    return;
  }
  if (reason == extensions::UnloadedExtensionReason::PROFILE_SHUTDOWN) {
    // The profile is going away; a later task would outlive it.
    ResetExtensionContent();
  } else {
    // Unloading can start from inside the document (for example
    // chrome.runtime.reload()), so destroy the host in a later task. Clearing
    // the members now lets a synchronous reload create fresh content.
    DetachExtensionContentSoon();
  }
  UpdateAvailability();
}

void BreezerWorkspaceView::OnShutdown(extensions::ExtensionRegistry* registry) {
  registry_observation_.Reset();
  ResetExtensionContent();
  UpdateAvailability();
}

BEGIN_METADATA(BreezerWorkspaceView)
END_METADATA
