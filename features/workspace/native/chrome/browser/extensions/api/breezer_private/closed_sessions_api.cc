// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include "base/values.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/sessions/tab_restore_service_factory.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/sessions/core/tab_restore_service.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"

namespace extensions {
namespace {

sessions::TabRestoreService* ActiveHistoryService(
    BrowserWindowInterface* browser,
    content::RenderFrameHost* frame,
    Profile* profile,
    const GURL& source,
    bool user_gesture) {
  if (!user_gesture || !browser || !browser->IsActive() ||
      browser->IsDeleteScheduled() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      !profile->IsRegularProfile() || !frame || !frame->IsInPrimaryMainFrame() ||
      source.GetPath() != "/history-view.html" ||
      source != frame->GetLastCommittedURL()) {
    return nullptr;
  }
  auto* contents = browser->GetTabStripModel()->GetActiveWebContents();
  if (!contents || contents->GetPrimaryMainFrame() != frame ||
      contents->GetController().GetPendingEntry()) {
    return nullptr;
  }
  auto* service = TabRestoreServiceFactory::GetForProfileIfExisting(profile);
  return service && service->IsLoaded() ? service : nullptr;
}

// chrome.sessions can flatten groups or omit splits. Use the service's
// complete list, without returning titles or URLs to the caller.
base::ListValue ClosedIds(const sessions::TabRestoreService& service) {
  base::ListValue ids;
  for (const auto& entry : service.entries()) {
    ids.Append(entry->id.id());
  }
  return ids;
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateGetRecentlyClosedIdsFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().empty());
  auto* service = ActiveHistoryService(GetCallerBrowser(), render_frame_host(),
                                       GetProfile(), source_url(), user_gesture());
  if (!service) {
    return RespondNow(Error("Open Recently closed in the active History tab."));
  }
  return RespondNow(WithArguments(ClosedIds(*service)));
}

ExtensionFunction::ResponseAction
BreezerPrivateClearRecentlyClosedFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 1 && args()[0].is_list());
  auto* service = ActiveHistoryService(GetCallerBrowser(), render_frame_host(),
                                       GetProfile(), source_url(), user_gesture());
  const auto& reviewed = args()[0].GetList();
  if (!service || reviewed.empty() || reviewed != ClosedIds(*service)) {
    return RespondNow(Error("Review the current list before clearing it."));
  }
  service->ClearEntries();
  return RespondNow(NoArguments());
}

}  // namespace extensions
