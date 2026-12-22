// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#ifndef CHROME_BROWSER_EXTENSIONS_API_BREEZER_PRIVATE_BREEZER_PRIVATE_API_H_
#define CHROME_BROWSER_EXTENSIONS_API_BREEZER_PRIVATE_BREEZER_PRIVATE_API_H_

#include <cstddef>
#include <memory>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/memory/weak_ptr.h"
#include "base/process/process_handle.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "content/public/browser/weak_document_ptr.h"
#include "content/public/common/child_process_id.h"
#include "extensions/browser/extension_function.h"
#include "extensions/browser/extension_function_histogram_value.h"

class BrowserWindowInterface;
class Profile;
class SkBitmap;

namespace memory_instrumentation {
class GlobalMemoryDump;
}

namespace media_session {
struct MediaImage;
}

namespace extensions {

class BreezerPrivateFunction : public ExtensionFunction {
 public:
  static bool IsFloatingBar(BrowserWindowInterface* browser,
                            content::RenderFrameHost* frame);

 protected:
  BreezerPrivateFunction();
  ~BreezerPrivateFunction() override;

  ResponseAction Run() override;
  virtual ResponseAction RunFunction() = 0;

  Profile* GetProfile() const;
  BrowserWindowInterface* GetCallerBrowser() const;

  // Only for UI commands shared by the sidebar, floating bar and active New Tab.
  BrowserWindowInterface* GetCommandBrowser();
};

class BreezerPrivateBeginLaunchFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.beginLaunch", UNKNOWN)

 private:
  ~BreezerPrivateBeginLaunchFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateFinishLaunchFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.finishLaunch", UNKNOWN)

 private:
  ~BreezerPrivateFinishLaunchFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetRecentlyClosedIdsFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getRecentlyClosedIds", UNKNOWN)

 private:
  ~BreezerPrivateGetRecentlyClosedIdsFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateClearRecentlyClosedFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.clearRecentlyClosed", UNKNOWN)

 private:
  ~BreezerPrivateClearRecentlyClosedFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateShowFloatingBarFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.showFloatingBar", UNKNOWN)

 private:
  ~BreezerPrivateShowFloatingBarFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetAppearanceFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getAppearance", UNKNOWN)

 private:
  ~BreezerPrivateGetAppearanceFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateSetAppearanceFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.setAppearance", UNKNOWN)

 private:
  ~BreezerPrivateSetAppearanceFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetSearchEnginesFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getSearchEngines", UNKNOWN)

 private:
  ~BreezerPrivateGetSearchEnginesFunction() override = default;
  ResponseAction RunFunction() override;
  void OnLoaded();
  base::CallbackListSubscription subscription_;
};

class BreezerPrivateSetSearchEngineFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.setSearchEngine", UNKNOWN)

 private:
  ~BreezerPrivateSetSearchEngineFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateSetSidebarCollapsedFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.setSidebarCollapsed", UNKNOWN)

 private:
  ~BreezerPrivateSetSidebarCollapsedFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateAuthorizeCurrentPageFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.authorizeCurrentPage", UNKNOWN)

 private:
  ~BreezerPrivateAuthorizeCurrentPageFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetResearchTabsFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getResearchTabs", UNKNOWN)
 private:
  ~BreezerPrivateGetResearchTabsFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetTabCpuFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getTabCpu", UNKNOWN)

 private:
  ~BreezerPrivateGetTabCpuFunction() override = default;
  ResponseAction RunFunction() override;
  void OnSample(base::ListValue samples);
};

class BreezerPrivateGetBrowserStatsFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getBrowserStats", UNKNOWN)

 private:
  struct Renderer {
    base::ProcessId pid;
    content::ChildProcessId host_id;
    bool shared = false;
  };

  ~BreezerPrivateGetBrowserStatsFunction() override = default;
  ResponseAction RunFunction() override;
  void OnSystemMemory(base::DictValue system_memory);
  void Finish(std::unique_ptr<memory_instrumentation::GlobalMemoryDump> dump,
              bool sample_complete);

  base::DictValue result_;
  std::vector<Renderer> renderers_;
  base::OneShotTimer timeout_;
  base::WeakPtrFactory<BreezerPrivateGetBrowserStatsFunction> weak_factory_{
      this};
};

class BreezerPrivateReadResearchTabFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.readResearchTab", UNKNOWN)
 private:
  ~BreezerPrivateReadResearchTabFunction() override = default;
  ResponseAction RunFunction() override;
  void OnText(base::Value value);
  void OnTimeout();
  content::WeakDocumentPtr document_;
  int tab_id_ = -1;
  std::string expected_url_;
  base::OneShotTimer timeout_;
};

class BreezerPrivateGetTabMediaFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getTabMedia", UNKNOWN)

 private:
  ResponseAction RunFunction() override;
};

class BreezerPrivateControlTabMediaFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.controlTabMedia", UNKNOWN)

 private:
  ResponseAction RunFunction() override;
};

class BreezerPrivateSeekTabMediaFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.seekTabMedia", UNKNOWN)

 private:
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetTabMediaArtworkFunction final
    : public BreezerPrivateFunction {
 public:
  BreezerPrivateGetTabMediaArtworkFunction();
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getTabMediaArtwork", UNKNOWN)

 private:
  class ArtworkObserver;
  ~BreezerPrivateGetTabMediaArtworkFunction() override;
  ResponseAction RunFunction() override;
  void OnBrowserContextShutdown() override;
  void ReadBitmap(const media_session::MediaImage* image);
  void OnBitmap(const SkBitmap& bitmap);
  void Finish(std::string artwork);

  int tab_id_ = -1;
  std::string expected_url_;
  content::WeakDocumentPtr document_;
  std::unique_ptr<ArtworkObserver> observer_;
  base::OneShotTimer timeout_;
  base::WeakPtrFactory<BreezerPrivateGetTabMediaArtworkFunction> weak_factory_{
      this};
};

class BreezerPrivateReadWorkspaceSyncFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.readWorkspaceSync", UNKNOWN)
 private:
  ~BreezerPrivateReadWorkspaceSyncFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateExchangeWorkspaceSyncFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.exchangeWorkspaceSync", UNKNOWN)
 private:
  ~BreezerPrivateExchangeWorkspaceSyncFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateSetPeekSourcesFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.setPeekSources", UNKNOWN)

 private:
  ~BreezerPrivateSetPeekSourcesFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateGetTabContainerFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.getTabContainer", UNKNOWN)

 private:
  ~BreezerPrivateGetTabContainerFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateOpenTabContainerFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.openTabContainer", UNKNOWN)

 private:
  ~BreezerPrivateOpenTabContainerFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateOpenNetworkPanelFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.openNetworkPanel", UNKNOWN)

 private:
  ~BreezerPrivateOpenNetworkPanelFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateCreateSplitViewFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.createSplitView", UNKNOWN)

 private:
  ~BreezerPrivateCreateSplitViewFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateEditSplitViewFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.editSplitView", UNKNOWN)

 private:
  ~BreezerPrivateEditSplitViewFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateSwitchProfileFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.switchProfile", UNKNOWN)

 private:
  ~BreezerPrivateSwitchProfileFunction() override = default;
  ResponseAction RunFunction() override;
  void OnProfileLoaded(Profile* profile);
  void OnWindowOpened(BrowserWindowInterface* browser);
  size_t request_ = 0;
};

class BreezerPrivateToggleSplitViewFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.toggleSplitView", UNKNOWN)

 private:
  ~BreezerPrivateToggleSplitViewFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateShowExtensionsMenuFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.showExtensionsMenu", UNKNOWN)

 private:
  ~BreezerPrivateShowExtensionsMenuFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateShowProfileChooserFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.showProfileChooser", UNKNOWN)

 private:
  ~BreezerPrivateShowProfileChooserFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateQueryOmniboxFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.queryOmnibox", UNKNOWN)

 private:
  ~BreezerPrivateQueryOmniboxFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateNextOmniboxResultFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.nextOmniboxResult", UNKNOWN)

 private:
  ~BreezerPrivateNextOmniboxResultFunction() override = default;
  ResponseAction RunFunction() override;
  void OnResult(base::DictValue result);
};

class BreezerPrivateOpenOmniboxFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.openOmnibox", UNKNOWN)

 private:
  ~BreezerPrivateOpenOmniboxFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateIsCurrentPdfFunction final : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.isCurrentPdf", UNKNOWN)

 private:
  ~BreezerPrivateIsCurrentPdfFunction() override = default;
  ResponseAction RunFunction() override;
};

class BreezerPrivateCaptureCurrentPdfContextFunction final
    : public BreezerPrivateFunction {
 public:
  DECLARE_EXTENSION_FUNCTION("breezerPrivate.captureCurrentPdfContext", UNKNOWN)

 private:
  ~BreezerPrivateCaptureCurrentPdfContextFunction() override = default;
  ResponseAction RunFunction() override;
  void OnCopied(int tab_id,
                content::WeakDocumentPtr tab_document,
                content::WeakDocumentPtr pdf_document,
                const SkBitmap& bitmap);
  void OnTimeout();

  base::OneShotTimer timeout_;
  base::WeakPtrFactory<BreezerPrivateCaptureCurrentPdfContextFunction>
      weak_factory_{this};
};

}  // namespace extensions

#endif  // CHROME_BROWSER_EXTENSIONS_API_BREEZER_PRIVATE_BREEZER_PRIVATE_API_H_
