// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/views/frame/breezer_launch.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"

namespace extensions {

ExtensionFunction::ResponseAction
BreezerPrivateBeginLaunchFunction::RunFunction() {
  BrowserWindowInterface* const browser = GetCallerBrowser();
  content::RenderFrameHost* const frame = render_frame_host();
  content::WebContents* const active =
      browser ? browser->GetTabStripModel()->GetActiveWebContents() : nullptr;
  if (!frame || !active || active->GetPrimaryMainFrame() != frame ||
      frame->GetLastCommittedURL().GetPath() != "/first-run.html") {
    return RespondNow(Error("The opening belongs to the first-run page."));
  }
  const base::Time start = breezer_launch::Begin(browser);
  return RespondNow(WithArguments(base::DictValue().Set(
      "epoch", start.is_null() ? 0.0 : start.InMillisecondsFSinceUnixEpoch())));
}

ExtensionFunction::ResponseAction
BreezerPrivateFinishLaunchFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_string()) {
    return RespondNow(Error("That stage is unknown."));
  }
  const std::string& stage = args()[0].GetString();
  const auto* sender = GetSenderWebContents();
  const bool handled = stage == "handoff" ? breezer_launch::ShowBrowser(sender)
                       : stage == "done"  ? breezer_launch::End(sender)
                                          : false;
  return RespondNow(handled ? NoArguments() : Error("No opening is playing."));
}

}  // namespace extensions
