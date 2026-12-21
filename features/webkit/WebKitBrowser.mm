// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import "chrome/browser/ui/cocoa/WebKitBrowser.h"

#include <utility>

#include "base/strings/sys_string_conversions.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/policy/profile_policy_connector.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_attributes_entry.h"
#include "chrome/browser/profiles/profile_attributes_storage.h"
#include "chrome/browser/profiles/profile_manager.h"
#import "chrome/browser/ui/breezer_webkit/WebKitMenu.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "content/public/browser/weak_document_ptr.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/referrer.h"
#include "ui/base/base_window.h"
#include "ui/base/page_transition_types.h"
#include "ui/gfx/native_ui_types.h"
#include "url/gurl.h"

namespace {

bool Eligible(BrowserWindowInterface* browser) {
  if (!browser || browser->IsDeleteScheduled() || !browser->GetWindow() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      !g_browser_process || !g_browser_process->profile_manager()) {
    return false;
  }
  Profile* profile = browser->GetProfile();
  if (!profile || !profile->IsRegularProfile() || profile->IsChild() ||
      !profile->GetProfilePolicyConnector() ||
      profile->GetProfilePolicyConnector()->IsManaged() ||
      profile->GetCreationTime().is_null()) {
    return false;
  }
  auto* entry = g_browser_process->profile_manager()
                    ->GetProfileAttributesStorage()
                    .GetProfileAttributesWithPath(profile->GetPath());
  return entry && !entry->IsSigninRequired() && !entry->IsEphemeral();
}

content::WebContents* SourceTab(BrowserWindowInterface* browser) {
  auto* tab = browser->GetTabStripModel()->GetActiveWebContents();
  if (!tab || tab->GetBrowserContext() != browser->GetProfile() ||
      tab->IsLoading() || tab->GetController().GetPendingEntry() ||
      !tab->GetSiteInstance()->GetSecurityPrincipal()
           .GetStoragePartitionConfig().is_default() ||
      tab->GetPrimaryMainFrame()->IsErrorDocument()) {
    return nullptr;
  }
  auto* entry = tab->GetController().GetLastCommittedEntry();
  const GURL& url = tab->GetLastCommittedURL();
  return entry && !entry->GetHasPostData() && tab->GetVisibleURL() == url &&
                 url.SchemeIsHTTPOrHTTPS() && !url.has_username() &&
                 !url.has_password() && url.spec().size() <= 16384
             ? tab
             : nullptr;
}

bool ReturnToBrowser(base::WeakPtr<BrowserWindowInterface> browser,
                     NSURL* destination) {
  if (!Eligible(browser.get())) {
    return false;
  }
  const GURL url(base::SysNSStringToUTF8(destination.absoluteString));
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS() || url.has_username() ||
      url.has_password()) {
    return false;
  }
  // No opener, inherited browsing instance, form body, referrer or cookies.
  auto contents = content::WebContents::Create(
      content::WebContents::CreateParams(browser->GetProfile()));
  if (!Eligible(browser.get())) {
    return false;
  }
  auto target = contents->GetWeakPtr();
  auto* strip = browser->GetTabStripModel();
  strip->InsertWebContentsAt(strip->count(), std::move(contents),
                             AddTabTypes::ADD_ACTIVE);
  if (!target || !Eligible(browser.get()) ||
      strip->GetActiveWebContents() != target.get() ||
      !target->GetController().LoadURL(url, content::Referrer(),
                                       ui::PAGE_TRANSITION_TYPED, "")) {
    return false;
  }
  if (browser && !browser->IsDeleteScheduled()) {
    browser->GetWindow()->Activate();
  }
  return true;
}

API_AVAILABLE(macos(14.0))
BZWebKitSource* CurrentSource(NSWindow* owner) {
  auto* collection = GlobalBrowserCollection::GetInstance();
  auto* browser = collection ? collection->FindBrowserWithWindow(
                                   gfx::NativeWindow(owner))
                             : nullptr;
  if (!Eligible(browser) || !browser->IsActive()) {
    return nil;
  }
  auto* tab = SourceTab(browser);
  if (!tab) {
    return nil;
  }
  const auto window = browser->GetWeakPtr();
  const auto document = tab->GetPrimaryMainFrame()->GetWeakDocumentPtr();
  const GURL url = tab->GetLastCommittedURL();
  auto* profile = browser->GetProfile();
  BZWebKitSource* source = [BZWebKitSource new];
  source.profilePath = base::SysUTF8ToNSString(profile->GetPath().value());
  source.creationTime =
      profile->GetCreationTime().ToDeltaSinceWindowsEpoch().InMicroseconds();
  source.url = [NSURL URLWithString:base::SysUTF8ToNSString(url.spec())];
  source.stillCurrent = ^BOOL {
    if (!Eligible(window.get()) ||
        window->GetWindow()->GetNativeWindow().GetNativeNSWindow() != owner) {
      return NO;
    }
    auto* current = SourceTab(window.get());
    return current && current->GetLastCommittedURL() == url &&
           current->GetPrimaryMainFrame() == document.AsRenderFrameHostIfValid();
  };
  source.openChromium = ^BOOL(NSURL* destination) {
    return ReturnToBrowser(window, destination);
  };
  return source;
}

}  // namespace

void BZAddBrowserWebKitCommands(NSMenu* menu) {
  if (@available(macOS 14.0, *)) {
    BZInstallWebKitMenu(menu, ^BZWebKitSource*(NSWindow* window) {
      return CurrentSource(window);
    });
  }
}
