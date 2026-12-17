// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include "chrome/app/chrome_command_ids.h"
#include "chrome/browser/devtools/devtools_window.h"
#include "chrome/browser/extensions/extension_tab_util.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "content/public/browser/devtools_manager_delegate.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"

namespace extensions {
namespace {

// Match localOrigin() in tab-indicators.js using Chromium's canonical host.
bool IsLocalDevelopmentPage(const GURL& url) {
  return url.SchemeIsHTTPOrHTTPS() &&
         (url.DomainIs("localhost") || url.host() == "[::1]" ||
          url.host() == "0.0.0.0" ||
          (url.HostIsIPAddress() && url.host().starts_with("127.")));
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateOpenNetworkPanelFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 2 && args()[0].is_int() &&
                              args()[1].is_string());
  // GetCommandBrowser checks the gesture and the caller's own window.
  BrowserWindowInterface* const browser = GetCommandBrowser();
  Profile* const profile = GetProfile();
  if (!browser || !browser->IsActive() || !profile->IsRegularProfile() ||
      source_url().GetPath() != "/workspace.html") {
    return RespondNow(Error("Open Network from the active Breezer sidebar."));
  }

  auto* contents = browser->GetTabStripModel()->GetActiveWebContents();
  if (!contents || contents->GetBrowserContext() != profile ||
      ExtensionTabUtil::GetTabId(contents) != args()[0].GetInt() ||
      contents->GetController().GetPendingEntry() ||
      contents->GetLastCommittedURL().spec() != args()[1].GetString() ||
      contents->GetVisibleURL() != contents->GetLastCommittedURL() ||
      !IsLocalDevelopmentPage(contents->GetLastCommittedURL())) {
    return RespondNow(Error("Select the local development tab and try again."));
  }
  if (!chrome::IsCommandEnabled(browser, IDC_DEV_TOOLS) ||
      !DevToolsWindow::AllowDevToolsFor(profile, contents)) {
    return RespondNow(Error("Developer Tools are unavailable for this page."));
  }

  // Chromium applies panel_id only when creating a frontend. Preserve an
  // existing session and let the sidebar prompt the user to select Network.
  const bool already_open =
      DevToolsWindow::GetInstanceForInspectedWebContents(contents) != nullptr;
  DevToolsWindow::OpenDevToolsWindow(
      contents, profile, DevToolsOpenedByAction::kUnknown,
      content::DevToolsManagerDelegate::DevToolsOptions("network"));
  if (!DevToolsWindow::GetInstanceForInspectedWebContents(contents)) {
    return RespondNow(Error("Unable to open Developer Tools."));
  }
  return RespondNow(WithArguments(!already_open));
}

}  // namespace extensions
