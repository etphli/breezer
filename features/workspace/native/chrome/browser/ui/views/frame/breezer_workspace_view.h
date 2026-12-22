// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#ifndef CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_WORKSPACE_VIEW_H_
#define CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_WORKSPACE_VIEW_H_

#include <memory>
#include <vector>

#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/raw_ref.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/values.h"
#include "chrome/browser/ui/tabs/tab_strip_user_gesture_details.h"
#include "chrome/browser/ui/views/extensions/extension_view_views.h"
#include "content/public/browser/web_contents_observer.h"
#include "extensions/browser/extension_host_registry.h"
#include "extensions/browser/extension_registry.h"
#include "extensions/browser/extension_registry_observer.h"
#include "third_party/blink/public/mojom/page/draggable_region.mojom-forward.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/views/view.h"

class BrowserWindowInterface;

namespace content {
class RenderFrameHost;
}  // namespace content

namespace extensions {
class ExtensionHost;
class ExtensionViewHost;
}  // namespace extensions

// Hosts Breezer's per-window sidebar document (workspace.html) inside the
// vertical tab strip region. The native tab collection stays attached to its
// controllers; the region only hides it while this view is available, and
// shows it again whenever the document cannot run (extension unloaded,
// renderer gone, or the page closed itself). The document is recreated when
// the extension loads again.
//
// When the region runs the full window height, the window controls are drawn
// over the top of the document. That band is reported to the document as the
// CSS titlebar-area-* environment variables (the same values an installed web
// app gets with Window Controls Overlay) and drags the window like the rest of
// the title bar, except where the document says `app-region: no-drag`.
class BreezerWorkspaceView final
    : public views::View,
      public ExtensionViewViews::Observer,
      public extensions::ExtensionHostRegistry::Observer,
      public extensions::ExtensionRegistryObserver,
      private content::WebContentsObserver {
  METADATA_HEADER(BreezerWorkspaceView, views::View)

 public:
  static constexpr int kViewId = 0x42525753;  // "BRWS"

  // Available custom sidebar in this browser only. Top tabs and private windows
  // keep Chromium's native commands.
  static BreezerWorkspaceView* FromBrowser(BrowserWindowInterface* browser);
  bool SelectNumberedTab(int index, TabStripUserGestureDetails gesture);

  // Runs whenever is_available() changes after construction.
  using AvailabilityChangedCallback = base::RepeatingCallback<void(bool)>;

  BreezerWorkspaceView(BrowserWindowInterface& browser,
                       AvailabilityChangedCallback availability_changed);
  BreezerWorkspaceView(const BreezerWorkspaceView&) = delete;
  BreezerWorkspaceView& operator=(const BreezerWorkspaceView&) = delete;
  ~BreezerWorkspaceView() override;

  bool is_available() const;
  views::View* GetFocusableView() const;
  // Focuses the sidebar's address field. False when there is none to focus.
  bool FocusAddress();
  // Whether a text field in the sidebar has focus.
  bool IsEditingText() const;

  // Sets the title bar band drawn over the top of the document: `height` from
  // the top edge, with the window controls covering `controls_width` at the
  // leading edge. A zero height means no band.
  void SetTitlebar(int height, int controls_width);
  // True for points, in this view's coordinates, that drag the window: the
  // title bar band without the document's own buttons in it.
  bool IsPointInTitlebar(const gfx::Point& point) const;
  // Clips the document to the region's floating shape.
  void SetCornerRadii(const gfx::RoundedCornersF& radii);

  // views::View:
  void OnBoundsChanged(const gfx::Rect& previous_bounds) override;
  void OnThemeChanged() override;

  // Call before removing this view while code inside the document may still be
  // running (for example a layout change requested by the document). The host
  // is destroyed in a later task; destroying this view afterwards is safe.
  void ReleaseExtensionContentSoon();

 private:
  void CreateExtensionContent();
  // Synchronous teardown: removes the WebView before the host is destroyed.
  void ResetExtensionContent();
  // Detaches the content now and destroys it in a later task. Used when the
  // host itself (or its WebContents) may still be on the call stack.
  void DetachExtensionContentSoon();
  void UpdateAvailability();
  // Push the current band and corners to the document.
  void UpdateTitlebarArea();
  void UpdateCornerRadii();
  content::RenderFrameHost* GetSidebarFrame() const;
  void UpdateToolbarBackground();
  void HandleCloseExtensionHost(extensions::ExtensionHost* host);
  void OnDraggableRegionsChanged(
      const std::vector<blink::mojom::DraggableRegionPtr>& regions);
  void OnNumberedTabResult(int index,
                          TabStripUserGestureDetails gesture,
                          base::Value handled);

  // ExtensionViewViews::Observer:
  void OnViewDestroying() override;

  // content::WebContentsObserver:
  void PrimaryMainDocumentElementAvailable() override;
  void OnFocusChangedInPage(const content::FocusedNodeDetails& details) override;

  // extensions::ExtensionHostRegistry::Observer:
  void OnExtensionHostRenderProcessGone(
      content::BrowserContext* browser_context,
      extensions::ExtensionHost* host) override;
  void OnExtensionHostRegistryShutdown(
      extensions::ExtensionHostRegistry* registry) override;

  // extensions::ExtensionRegistryObserver:
  void OnExtensionLoaded(content::BrowserContext* browser_context,
                         const extensions::Extension* extension) override;
  void OnExtensionUnloaded(content::BrowserContext* browser_context,
                           const extensions::Extension* extension,
                           extensions::UnloadedExtensionReason reason) override;
  void OnShutdown(extensions::ExtensionRegistry* registry) override;

  const raw_ref<BrowserWindowInterface> browser_;
  AvailabilityChangedCallback availability_changed_;
  bool was_available_ = false;
  int titlebar_height_ = 0;
  int titlebar_controls_width_ = 0;
  // The document's `app-region: no-drag` areas.
  std::vector<gfx::Rect> no_drag_areas_;
  gfx::RoundedCornersF corner_radii_;

  base::ScopedObservation<extensions::ExtensionRegistry,
                          extensions::ExtensionRegistryObserver>
      registry_observation_{this};
  base::ScopedObservation<extensions::ExtensionHostRegistry,
                          extensions::ExtensionHostRegistry::Observer>
      host_registry_observation_{this};
  base::ScopedObservation<ExtensionViewViews, ExtensionViewViews::Observer>
      view_observation_{this};
  std::unique_ptr<extensions::ExtensionViewHost> extension_host_;
  raw_ptr<ExtensionViewViews> extension_view_ = nullptr;

  base::WeakPtrFactory<BreezerWorkspaceView> weak_factory_{this};
};

#endif  // CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_WORKSPACE_VIEW_H_
