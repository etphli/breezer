// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include <string>
#include <utility>

#include "chrome/browser/extensions/extension_tab_util.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/performance_manager/public/graph/frame_node.h"
#include "components/performance_manager/public/graph/page_node.h"
#include "components/performance_manager/public/performance_manager.h"
#include "content/public/browser/breezer_container.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/referrer.h"
#include "extensions/browser/extension_api_frame_id_map.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace extensions {
namespace {

using content::WebContents;

constexpr char kUnavailable[] = "Select a regular tab in this sidebar.";
constexpr char kChanged[] = "The page changed. Choose the container again.";

bool CanReopen(WebContents* source) {
  const auto& url = source->GetLastCommittedURL();
  auto& controller = source->GetController();
  auto* entry = controller.GetLastCommittedEntry();
  return (url.SchemeIsHTTPOrHTTPS() || url == GURL("about:blank")) &&
         !url.has_username() && !url.has_password() && url.spec().size() <= 8192 &&
         entry && !entry->GetHasPostData() && !controller.GetPendingEntry() &&
         !source->IsLoading() && source->GetVisibleURL() == url &&
         !source->GetPrimaryMainFrame()->IsErrorDocument();
}

bool CanCloseSource(TabStripModel* strip, WebContents* source) {
  const int index = strip->GetIndexOfWebContents(source);
  if (index == TabStripModel::kNoTab || strip->IsTabPinned(index) ||
      strip->GetTabGroupForTab(index) || strip->GetSplitForTab(index) ||
      source->IsCurrentlyAudible() || source->IsBeingCaptured() ||
      !performance_manager::PerformanceManager::IsAvailable()) {
    return false;
  }
  const auto node = performance_manager::PerformanceManager::
      GetFrameNodeForRenderFrameHost(source->GetPrimaryMainFrame());
  const auto* page = node ? node->GetPageNode() : nullptr;
  return page && !page->HadUserEdits() && !page->UsesWebRTC() &&
         !page->HasPictureInPicture() && !page->IsHoldingWebLock() &&
         !page->IsHoldingBlockingIndexedDBLock();
}

std::string DocumentId(WebContents* source) {
  return ExtensionApiFrameIdMap::GetDocumentId(source->GetPrimaryMainFrame())
      .ToString();
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateGetTabContainerFunction::RunFunction() {
  auto* browser = GetCallerBrowser();
  if (!args().empty() || !browser || browser->IsDeleteScheduled() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      !GetProfile()->IsRegularProfile() || !render_frame_host() ||
      !render_frame_host()->IsInPrimaryMainFrame() ||
      source_url().GetPath() != "/workspace.html" ||
      !render_frame_host()->GetLastCommittedURL().ref().starts_with(
          "/sidebar?w=")) {
    return RespondNow(Error(kUnavailable));
  }
  auto* strip = browser->GetTabStripModel();
  auto* source = strip->GetActiveWebContents();
  if (!source || source->GetBrowserContext() != GetProfile() ||
      strip->GetIndexOfWebContents(GetSenderWebContents()) !=
          TabStripModel::kNoTab) {
    return RespondNow(Error(kUnavailable));
  }
  auto* site = source->GetSiteInstance();
  if (!breezer_container::Config(site).is_default() &&
      breezer_container::Id(site).empty()) {
    return RespondNow(Error(kUnavailable));
  }
  base::DictValue result;
  result.Set("tabId", ExtensionTabUtil::GetTabId(source));
  result.Set("containerId", breezer_container::Id(site));
  result.Set("documentId", DocumentId(source));
  // Background indicator refreshes need only identity. Return the address
  // when the user opens the picker, and recheck it on copy or move.
  result.Set("url", user_gesture() && CanReopen(source)
                        ? source->GetLastCommittedURL().spec()
                        : "");
  return RespondNow(WithArguments(std::move(result)));
}

ExtensionFunction::ResponseAction
BreezerPrivateOpenTabContainerFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 5 && args()[0].is_string() &&
                              args()[1].is_string() && args()[2].is_int() &&
                              args()[3].is_string() && args()[4].is_string());
  const std::string id = args()[0].GetString();
  const std::string action = args()[1].GetString();
  const bool move = action == "move" || action == "moveWithDetails";
  const bool copy = action == "copy" || action == "copyWithDetails";
  const bool include_details =
      action == "copyWithDetails" || action == "moveWithDetails";
  auto* browser = GetCommandBrowser();
  if (!browser || !browser->IsActive() || !GetProfile()->IsRegularProfile() ||
      source_url().GetPath() != "/workspace.html" ||
      (!id.empty() && !breezer_container::ValidId(id)) ||
      (!move && !copy && action != "blank")) {
    return RespondNow(Error(kUnavailable));
  }
  auto* strip = browser->GetTabStripModel();
  auto* source = strip->GetActiveWebContents();
  if (!source || source->GetBrowserContext() != GetProfile() ||
      ExtensionTabUtil::GetTabId(source) != args()[2].GetInt() ||
      DocumentId(source) != args()[3].GetString()) {
    return RespondNow(Error(kChanged));
  }
  GURL url("about:blank");
  if (action != "blank") {
    const auto& config = breezer_container::Config(source->GetSiteInstance());
    if ((!config.is_default() &&
         config.partition_domain() != breezer_container::kDomain) ||
        !CanReopen(source) ||
        source->GetLastCommittedURL().spec() != args()[4].GetString()) {
      return RespondNow(Error(kChanged));
    }
    const auto& address = source->GetLastCommittedURL();
    if ((address.has_query() || address.has_ref()) != include_details) {
      return RespondNow(Error("Review the address before reopening this tab."));
    }
    if (move && (id == breezer_container::Id(source->GetSiteInstance()) ||
                 !CanCloseSource(strip, source))) {
      return RespondNow(Error("Keep this tab open and use Open a copy."));
    }
    url = source->GetLastCommittedURL();
  }

  // Keep the source intact until the destination has its own browsing
  // instance and Chromium has actually accepted the load. No opener, history
  // clone, referrer, form body, cookies or session storage cross the boundary.
  auto original = source->GetWeakPtr();
  auto window = browser->GetWeakPtr();
  WebContents::CreateParams params(GetProfile());
  if (!id.empty()) {
    params.site_instance = breezer_container::Create(GetProfile(), id);
  }
  auto contents = WebContents::Create(params);
  if (!original || !window || strip->GetActiveWebContents() != original.get() ||
      breezer_container::Id(contents->GetSiteInstance()) != id) {
    return RespondNow(Error("Container storage is unavailable."));
  }
  auto target = contents->GetWeakPtr();
  strip->InsertWebContentsAt(move ? strip->active_index() + 1 : strip->count(),
                             std::move(contents), AddTabTypes::ADD_ACTIVE);
  if (!target || !window || strip->GetActiveWebContents() != target.get() ||
      !target->GetController().LoadURL(url, content::Referrer(),
                                       ui::PAGE_TRANSITION_TYPED, "")) {
    return RespondNow(Error("Could not start the new tab. Check the original."));
  }
  if (move && original && window) {
    if (!target || strip->GetActiveWebContents() != target.get() ||
        !CanReopen(original.get()) || original->GetLastCommittedURL() != url ||
        DocumentId(original.get()) != args()[3].GetString() ||
        !CanCloseSource(strip, original.get())) {
      return RespondNow(Error("Opened a copy. The original tab changed."));
    }
    strip->CloseWebContents(original.get(),
                            TabCloseTypes::CLOSE_USER_GESTURE |
                                TabCloseTypes::CLOSE_CREATE_HISTORICAL_TAB);
  }
  return RespondNow(NoArguments());
}

}  // namespace extensions
