// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include <algorithm>
#include <memory>
#include <utility>
#include <vector>

#include "base/functional/bind.h"
#include "base/supports_user_data.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/prefs/incognito_mode_prefs.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_attributes_entry.h"
#include "chrome/browser/profiles/profile_attributes_storage.h"
#include "chrome/browser/profiles/profile_manager.h"
#include "chrome/browser/profiles/profile_window.h"
#include "chrome/browser/ui/profiles/profile_picker.h"

namespace extensions {

namespace {

// All calls run on the UI thread. Keep only the last sequence number on the
// source profile, so a slow load cannot steal focus from a later choice.
struct ProfileSwitchState : base::SupportsUserData::Data {
  size_t sequence = 0;
};

size_t& SwitchSequence(Profile* profile) {
  static const int key = 0;
  auto* state = static_cast<ProfileSwitchState*>(profile->GetUserData(&key));
  if (!state) {
    auto initial = std::make_unique<ProfileSwitchState>();
    state = initial.get();
    profile->SetUserData(&key, std::move(initial));
  }
  return state->sequence;
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateShowProfileChooserFunction::RunFunction() {
  if (!args().empty() || !GetProfile()->IsRegularProfile() ||
      !GetCommandBrowser()) {
    return RespondNow(Error("The profile chooser is unavailable."));
  }

  ++SwitchSequence(GetProfile());
  ProfilePicker::Show(ProfilePicker::Params::FromEntryPoint(
      ProfilePicker::EntryPoint::kProfileMenuManageProfiles));
  return RespondNow(NoArguments());
}

namespace {

constexpr char kUnavailable[] = "That profile is unavailable.";

bool CanSwitchTo(ProfileAttributesEntry* entry) {
  return entry && !entry->IsOmitted() && !entry->IsSigninRequired() &&
         entry->GetPath() != ProfileManager::GetGuestProfilePath() &&
         entry->GetPath() != ProfileManager::GetSystemProfilePath();
}

bool CanOpenRegularProfile(Profile* profile,
                           ProfileAttributesStorage& storage) {
  return profile && profile->IsRegularProfile() &&
         IncognitoModePrefs::CanOpenBrowser(profile) &&
         CanSwitchTo(storage.GetProfileAttributesWithPath(profile->GetPath()));
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateSwitchProfileFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_int() ||
      !GetProfile()->IsRegularProfile() || !GetCommandBrowser()) {
    return RespondNow(Error(kUnavailable));
  }
  const int target = args()[0].GetInt();
  ProfileManager* manager = g_browser_process->profile_manager();
  if (!manager || target < -1 || target > 9) {
    return RespondNow(Error(kUnavailable));
  }

  // Match Chromium's picker order. Paths and profile names stay in Chromium.
  auto& storage = manager->GetProfileAttributesStorage();
  auto entries =
      storage.GetAllProfilesAttributesSortedByLocalProfileNameWithCheck();
  std::erase_if(entries, [](auto* entry) { return !CanSwitchTo(entry); });
  auto current = std::ranges::find(entries, GetProfile()->GetPath(),
                                   &ProfileAttributesEntry::GetPath);
  if (current == entries.end() ||
      !IncognitoModePrefs::CanOpenBrowser(GetProfile())) {
    return RespondNow(Error(kUnavailable));
  }
  const size_t count = entries.size();
  const size_t index = static_cast<size_t>(current - entries.begin());
  size_t selected;
  if (target > 0) {
    selected = static_cast<size_t>(target - 1);
  } else {
    if (count < 2) {
      return RespondNow(Error(kUnavailable));
    }
    selected = (index + (target == 0 ? 1 : count - 1)) % count;
  }
  if (selected >= count) {
    return RespondNow(Error(kUnavailable));
  }
  request_ = ++SwitchSequence(GetProfile());
  if (selected == index) {
    return RespondNow(NoArguments());
  }

  // Loading can finish synchronously. Recheck access after an asynchronous
  // load, including policies that would force a private window.
  manager->LoadProfileByPath(
      entries[selected]->GetPath(), /*incognito=*/false,
      base::BindOnce(&BreezerPrivateSwitchProfileFunction::OnProfileLoaded,
                     base::RetainedRef(this)));
  return did_respond() ? AlreadyResponded() : RespondLater();
}

void BreezerPrivateSwitchProfileFunction::OnProfileLoaded(Profile* profile) {
  auto* manager = g_browser_process->profile_manager();
  if (!manager || !browser_context() || !GetCommandBrowser()) {
    Respond(Error(kUnavailable));
    return;
  }
  if (request_ != SwitchSequence(GetProfile())) {
    Respond(NoArguments());
    return;
  }
  auto& storage = manager->GetProfileAttributesStorage();
  if (!CanOpenRegularProfile(GetProfile(), storage) ||
      !CanOpenRegularProfile(profile, storage)) {
    Respond(Error(kUnavailable));
    return;
  }
  profiles::OpenBrowserWindowForProfile(
      base::BindOnce(&BreezerPrivateSwitchProfileFunction::OnWindowOpened,
                     base::RetainedRef(this)),
      /*always_create=*/false, /*is_new_profile=*/false,
      /*open_command_line_urls=*/false, profile);
}

void BreezerPrivateSwitchProfileFunction::OnWindowOpened(
    BrowserWindowInterface* browser) {
  Respond(browser ? NoArguments() : Error(kUnavailable));
}

}  // namespace extensions
