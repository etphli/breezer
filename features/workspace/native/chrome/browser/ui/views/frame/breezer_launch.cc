// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/ui/views/frame/breezer_launch.h"

#include <memory>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/raw_ptr.h"
#include "base/no_destructor.h"
#include "base/scoped_observation.h"
#include "base/strings/stringprintf.h"
#include "base/task/sequenced_task_runner.h"
#include "base/timer/timer.h"
#include "build/build_config.h"
#include "chrome/browser/extensions/extension_view_host.h"
#include "chrome/browser/extensions/extension_view_host_factory.h"
#include "chrome/browser/first_run/first_run.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/helium/breezer_workspace_prefs.h"
#include "chrome/browser/ui/views/extensions/extension_view_views.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "content/public/browser/web_contents.h"
#include "extensions/browser/extension_registry.h"
#include "extensions/common/extension.h"
#include "ui/base/ui_base_types.h"
#include "ui/display/display.h"
#include "ui/display/screen.h"
#include "ui/gfx/animation/animation.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/widget/widget.h"
#include "ui/views/widget/widget_observer.h"

#if BUILDFLAG(IS_MAC)
#include "base/mac/mac_util.h"
#endif

namespace breezer_launch {
namespace {

#if BUILDFLAG(IS_MAC)

// Not zero: macOS stops drawing a window it considers invisible.
constexpr float kHeldOpacity = 0.01f;
constexpr base::TimeDelta kPageLimit = base::Seconds(6);
// Time for the clear window to load before the shared clock reaches zero.
constexpr base::TimeDelta kLead = base::Milliseconds(450);
// The orb has filled the browser window 4.3 s after the start.
constexpr base::TimeDelta kOpeningLimit = base::Seconds(8);

class Launch final : public views::WidgetObserver {
 public:
  explicit Launch(BrowserWindowInterface* browser, views::Widget* window)
      : browser_(browser), window_(window) {
    observation_.Observe(window);
    window_->SetOpacity(kHeldOpacity);
    timer_.Start(FROM_HERE, kPageLimit, base::BindOnce(&Launch::Finish));
  }
  Launch(const Launch&) = delete;
  Launch& operator=(const Launch&) = delete;
  ~Launch() override {
    CloseOverlay();
    ShowWindow();
  }

  static std::unique_ptr<Launch>& Current() {
    static base::NoDestructor<std::unique_ptr<Launch>> launch;
    return *launch;
  }
  static void Finish() { Current().reset(); }

  base::Time Begin(BrowserWindowInterface* browser) {
    if (browser != browser_ || !window_ || overlay_) {
      return base::Time();
    }
    const auto* extension =
        extensions::ExtensionRegistry::Get(browser_->GetProfile())
            ->enabled_extensions()
            .GetByID(breezer_workspace::kExtensionId);
    const gfx::Rect window = window_->GetWindowBoundsInScreen();
    const gfx::Rect screen = display::Screen::Get()
                                 ->GetDisplayNearestWindow(
                                     window_->GetNativeWindow())
                                 .bounds();
    if (!extension || !screen.Contains(window.CenterPoint())) {
      return base::Time();
    }

    const base::Time start = base::Time::Now() + kLead;
    host_ = extensions::ExtensionViewHostFactory::CreateSidePanelHost(
        *extension,
        extension->ResolveExtensionURL(base::StringPrintf(
            "first-run.html#overlay?rect=%d,%d,%d,%d,%d&epoch=%.0f",
            window.x() - screen.x(), window.y() - screen.y(), window.width(),
            window.height(), base::mac::MacOSMajorVersion() >= 26 ? 16 : 10,
            start.InMillisecondsFSinceUnixEpoch())),
        browser_, /*tab_interface=*/nullptr);
    if (!host_) {
      return base::Time();
    }
    host_->host_contents()->SetPageBaseBackgroundColor(SK_ColorTRANSPARENT);
    auto view = std::make_unique<ExtensionViewViews>(browser_->GetProfile(),
                                                     host_.get());
    view->Init();

    views::Widget::InitParams params(
        views::Widget::InitParams::CLIENT_OWNS_WIDGET,
        views::Widget::InitParams::TYPE_WINDOW_FRAMELESS);
    params.name = "BreezerLaunch";
    params.bounds = screen;
    params.opacity = views::Widget::InitParams::WindowOpacity::kTranslucent;
    params.shadow_type = views::Widget::InitParams::ShadowType::kNone;
    params.activatable = views::Widget::InitParams::Activatable::kNo;
    params.accept_events = false;
    params.z_order = ui::ZOrderLevel::kFloatingWindow;
    overlay_ = std::make_unique<views::Widget>();
    overlay_->Init(std::move(params));
    overlay_->SetContentsView(std::move(view));
    overlay_->ShowInactive();
    timer_.Start(FROM_HERE, kOpeningLimit, base::BindOnce(&Launch::Finish));
    return start;
  }

  bool Owns(const content::WebContents* contents) const {
    return host_ && contents && host_->host_contents() == contents;
  }

  void ShowWindow() {
    if (window_ && !shown_) {
      shown_ = true;
      window_->SetOpacity(1.0f);
      window_->Activate();
    }
  }

 private:
  // views::WidgetObserver:
  void OnWidgetDestroying(views::Widget* widget) override {
    observation_.Reset();
    window_ = nullptr;
    browser_ = nullptr;
    // The page's profile may be next, so it can't wait for the timer.
    CloseOverlay();
  }

  void CloseOverlay() {
    // The web view must go before the host it displays.
    overlay_.reset();
    host_.reset();
  }

  raw_ptr<BrowserWindowInterface> browser_;
  raw_ptr<views::Widget> window_;
  bool shown_ = false;
  std::unique_ptr<extensions::ExtensionViewHost> host_;
  std::unique_ptr<views::Widget> overlay_;
  base::OneShotTimer timer_;
  base::ScopedObservation<views::Widget, views::WidgetObserver> observation_{
      this};
};

#endif  // BUILDFLAG(IS_MAC)

}  // namespace

void HoldFirstWindow(BrowserWindowInterface* browser) {
#if BUILDFLAG(IS_MAC)
  static bool asked = false;
  if (std::exchange(asked, true) || !first_run::IsChromeFirstRun() ||
      gfx::Animation::PrefersReducedMotion() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      browser->GetProfile()->IsOffTheRecord()) {
    return;
  }
  const auto* registry =
      extensions::ExtensionRegistry::Get(browser->GetProfile());
  auto* view = BrowserView::GetBrowserViewForBrowser(browser);
  if (view && view->GetWidget() && registry &&
      registry->enabled_extensions().GetByID(breezer_workspace::kExtensionId)) {
    Launch::Current() = std::make_unique<Launch>(browser, view->GetWidget());
  }
#endif
}

base::Time Begin(BrowserWindowInterface* browser) {
#if BUILDFLAG(IS_MAC)
  if (auto& launch = Launch::Current()) {
    const base::Time start = launch->Begin(browser);
    if (start.is_null()) {
      Launch::Finish();
    }
    return start;
  }
#endif
  return base::Time();
}

bool ShowBrowser(const content::WebContents* sender) {
#if BUILDFLAG(IS_MAC)
  auto& launch = Launch::Current();
  if (launch && launch->Owns(sender)) {
    launch->ShowWindow();
    return true;
  }
#endif
  return false;
}

bool End(const content::WebContents* sender) {
#if BUILDFLAG(IS_MAC)
  auto& launch = Launch::Current();
  if (launch && launch->Owns(sender)) {
    // The sender is the page being closed; let its call return first.
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&Launch::Finish));
    return true;
  }
#endif
  return false;
}

}  // namespace breezer_launch
