// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include <algorithm>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "base/values.h"
#include "base/functional/bind.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "chrome/browser/extensions/api/breezer_private/research_text.h"
#include "chrome/common/chrome_isolated_world_ids.h"
#include "content/public/browser/render_frame_host.h"
#include "extensions/browser/extension_api_frame_id_map.h"
#include "base/strings/string_number_conversions.h"
#include "base/containers/flat_set.h"
#include "chrome/browser/extensions/extension_tab_util.h"
#include "chrome/browser/extensions/window_controller.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/search_engines/template_url_service_factory.h"
#include "chrome/browser/themes/theme_helper.h"
#include "chrome/browser/themes/theme_service.h"
#include "chrome/browser/themes/theme_service_factory.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "chrome/browser/ui/helium/breezer_workspace_prefs.h"
#include "chrome/browser/ui/helium/helium_layout_state_controller.h"
#include "chrome/browser/ui/tabs/split_tab_metrics.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/tabs/tab_strip_model_delegate.h"
#include "chrome/browser/ui/tabs/vertical_tab_strip_state_controller.h"
#include "chrome/browser/ui/ui_features.h"
#include "chrome/browser/ui/views/breezer_peek/breezer_peek.h"
#include "chrome/common/pref_names.h"
#include "components/bookmarks/common/bookmark_pref_names.h"
#include "components/prefs/pref_service.h"
#include "components/search_engines/template_url.h"
#include "components/search_engines/template_url_service.h"
#include "components/split_tabs/split_tab_visual_data.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/web_contents.h"
#include "extensions/browser/extension_function_dispatcher.h"
#include "extensions/browser/extension_host.h"
#include "extensions/browser/extension_host_registry.h"
#include "extensions/browser/permissions/active_tab_permission_granter.h"
#include "extensions/common/extension.h"
#include "extensions/common/mojom/api_permission_id.mojom-shared.h"
#include "extensions/common/permissions/permissions_data.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/mojom/themes.mojom.h"
#include "url/gurl.h"

namespace extensions {
namespace {

// Only the side panel document may ask for page access.
constexpr char kPanelPath[] = "/panel.html";
constexpr char kWorkspacePath[] = "/workspace.html";

base::DictValue SearchEngineSettings(TemplateURLService& service) {
  const TemplateURL* selected = service.GetDefaultSearchProvider();
  base::ListValue engines;
  for (const TemplateURL* engine : service.GetTemplateURLs()) {
    if (engine != selected && !service.CanMakeDefault(engine)) {
      continue;
    }
    engines.Append(base::DictValue()
                       .Set("id", engine->sync_guid())
                       .Set("name", base::UTF16ToUTF8(engine->short_name()))
                       .Set("keyword", base::UTF16ToUTF8(engine->keyword())));
  }
  base::DictValue result;
  result.Set("engines", std::move(engines));
  result.Set("managed", !service.CanDefaultSearchProviderBeModifiedByUser());
  if (selected) {
    result.Set("selected", selected->sync_guid());
  }
  return result;
}
// Favourites are capped at 12; this only bounds a malformed call.
constexpr size_t kMaxPeekSources = 64;
constexpr char kBaselineTheme[] = "baseline";
constexpr char kGrayscaleTheme[] = "grayscale";

// Mirrors breezerPrivate.Appearance in breezer_private.idl.
struct Appearance {
  std::string layout;      // "sidebar" | "top"
  std::string sidebar_mode = "expanded";
  std::string theme;       // one of breezer_workspace::kThemes
  std::string color_mode;  // "system" | "light" | "dark"
  std::optional<std::string> native_default_theme;
  std::optional<bool> native_glass;
  bool theme_can_restore = false;
  bool show_bookmarks = true;
  std::string bookmark_bar_mode = "newTab";
  int sidebar_width = breezer_workspace::kDefaultSidebarWidth;
  int sidebar_font_size = breezer_workspace::kDefaultSidebarFontSize;
  bool centered_address_bar = true;
  bool minimal_url = true;
  bool show_load_progress = true;
  bool frameless = true;
  bool always_show_sidebar = false;
  bool always_show_top_bar = true;
  bool sidebar_address_search = false;
  bool floating_bar = false;
  bool new_tab_composer = false;
};

// Fixed mapping only. Callers cannot supply preference names.
struct BooleanAppearancePref {
  std::string_view key;
  std::string_view pref;
  bool Appearance::*member;
};
constexpr BooleanAppearancePref kBooleanAppearancePrefs[] = {
    {"centeredAddressBar", prefs::kHeliumCenteredLocationBar,
     &Appearance::centered_address_bar},
    {"minimalUrl", prefs::kHeliumMinimalLocationBar, &Appearance::minimal_url},
    {"showLoadProgress", prefs::kHeliumShowProgressBar,
     &Appearance::show_load_progress},
    {"frameless", prefs::kHeliumZenMode, &Appearance::frameless},
    {"alwaysShowSidebar", prefs::kHeliumZenModeSidebarPinned,
     &Appearance::always_show_sidebar},
    {"alwaysShowTopBar", prefs::kHeliumZenModeTopChromePinned,
     &Appearance::always_show_top_bar},
    {"sidebarAddressSearch", breezer_workspace::prefs::kSidebarAddressSearch,
     &Appearance::sidebar_address_search},
    {"floatingBar", breezer_workspace::prefs::kFloatingBar,
     &Appearance::floating_bar},
    {"newTabComposer", breezer_workspace::prefs::kNewTabComposer,
     &Appearance::new_tab_composer},
};

const breezer_workspace::Theme* FindTheme(std::string_view name) {
  for (const auto& theme : breezer_workspace::kThemes) {
    if (theme.name == name) {
      return &theme;
    }
  }
  return nullptr;
}

std::optional<SkColor> ThemeColor(std::string_view name) {
  if (const auto* theme = FindTheme(name)) {
    return theme->seed;
  }
  uint32_t rgb = 0;
  if (name.size() == 7 && name[0] == '#' &&
      std::ranges::all_of(name.substr(1), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
               (c >= 'A' && c <= 'F');
      }) && base::HexStringToUInt(name.substr(1), &rgb)) {
    return 0xFF000000u | rgb;
  }
  return std::nullopt;
}

bool IsKnownAppearanceKey(std::string_view key) {
  for (const auto& setting : kBooleanAppearancePrefs) {
    if (key == setting.key) {
      return true;
    }
  }
  return key == "layout" || key == "sidebarMode" || key == "theme" ||
         key == "colorMode" || key == "showBookmarks" ||
         key == "bookmarkBarMode" || key == "sidebarWidth" ||
         key == "sidebarFontSize" || key == "nativeDefaultTheme" ||
         key == "expectedThemeState" || key == "nativeGlass";
}

bool MatchesThemeState(const base::Value& expected,
                       const Appearance& current) {
  const auto* state = expected.GetIfDict();
  if (!state || !current.theme_can_restore ||
      state->size() != (current.native_default_theme ? 3u : 2u)) {
    return false;
  }
  const auto* theme = state->FindString("theme");
  const auto* color_mode = state->FindString("colorMode");
  const auto* native_default = state->FindString("nativeDefaultTheme");
  return theme && *theme == current.theme && color_mode &&
         *color_mode == current.color_mode &&
         (!current.native_default_theme ||
          (native_default && *native_default == *current.native_default_theme));
}

bool IsUserModifiable(PrefService* prefs, std::string_view path) {
  const PrefService::Preference* const pref = prefs->FindPreference(path);
  return pref && pref->IsUserModifiable();
}

Appearance ReadAppearance(Profile* profile) {
  PrefService* const prefs = profile->GetPrefs();
  ThemeService* const theme_service =
      ThemeServiceFactory::GetForProfile(profile);
  Appearance result;
  result.layout = prefs->GetInteger(prefs::kHeliumLayout) ==
                          std::to_underlying(HeliumLayoutType::kVertical)
                      ? "sidebar"
                      : "top";

  result.sidebar_mode = prefs->GetString(breezer_workspace::prefs::kSidebarMode);

  // Report the theme the frame actually uses when it is one of Breezer's
  // seeds; otherwise keep the last Breezer choice so the contract stays fixed.
  result.theme = prefs->GetString(breezer_workspace::prefs::kTheme);
  if (!ThemeColor(result.theme)) {
    result.theme = std::string(breezer_workspace::kDefaultTheme);
  }
  if (theme_service) {
    const std::optional<SkColor> color = theme_service->GetUserColor();
    const bool grayscale = theme_service->GetIsGrayscale();
    if (color && !grayscale) {
      for (const auto& theme : breezer_workspace::kThemes) {
        if (theme.name != "graphite" && theme.seed == *color) {
          result.theme = std::string(theme.name);
          break;
        }
      }
    }
    if (!theme_service->UsingExtensionTheme() &&
        !theme_service->UsingAutogeneratedTheme() &&
        !theme_service->UsingPolicyTheme() &&
        !theme_service->UsingDeviceTheme()) {
      const auto variant = theme_service->GetBrowserColorVariant();
      if (grayscale && result.theme == "graphite") {
        result.theme_can_restore = true;
      } else if (!color && variant == ui::mojom::BrowserColorVariant::kSystem &&
                 theme_service->UsingDefaultTheme() &&
                 theme_service->GetThemeID() == ThemeHelper::kDefaultThemeID) {
        result.native_default_theme =
            grayscale ? kGrayscaleTheme : kBaselineTheme;
        result.theme_can_restore = true;
      } else if (!grayscale) {
        result.theme_can_restore =
            color.has_value() && result.theme != "graphite" &&
            ThemeColor(result.theme) == color &&
            variant == ui::mojom::BrowserColorVariant::kTonalSpot;
      }
    }
  }

  const int bookmark_state =
      prefs->GetInteger(bookmarks::prefs::kBookmarkBarVisibilityState);
  result.bookmark_bar_mode =
      bookmark_state == 0 ? "always" : bookmark_state == 2 ? "hidden" : "newTab";
  result.show_bookmarks = result.bookmark_bar_mode != "hidden";
  result.sidebar_width =
      std::clamp(prefs->GetInteger(prefs::kVerticalTabsUncollapsedWidth),
                 breezer_workspace::kMinSidebarWidth,
                 breezer_workspace::kMaxSidebarWidth);

  result.sidebar_font_size =
      std::clamp(prefs->GetInteger(breezer_workspace::prefs::kSidebarFontSize),
                 breezer_workspace::kMinSidebarFontSize,
                 breezer_workspace::kMaxSidebarFontSize);
  for (const auto& setting : kBooleanAppearancePrefs) {
    result.*(setting.member) = prefs->GetBoolean(setting.pref);
  }

  if (features::HeliumNativeFrameAvailable()) {
    result.native_glass = prefs->GetBoolean(prefs::kHeliumNativeFrameMaterials);
  }

  result.color_mode = "system";
  if (theme_service) {
    switch (theme_service->GetBrowserColorScheme()) {
      case ThemeService::BrowserColorScheme::kSystem:
        break;
      case ThemeService::BrowserColorScheme::kLight:
        result.color_mode = "light";
        break;
      case ThemeService::BrowserColorScheme::kDark:
        result.color_mode = "dark";
        break;
    }
  }
  return result;
}

base::DictValue AppearanceToValue(const Appearance& appearance) {
  base::DictValue result;
  result.Set("layout", appearance.layout);
  result.Set("sidebarMode", appearance.sidebar_mode);
  result.Set("theme", appearance.theme);
  result.Set("colorMode", appearance.color_mode);
  result.Set("themeCanRestore", appearance.theme_can_restore);
  if (appearance.native_default_theme) {
    result.Set("nativeDefaultTheme", *appearance.native_default_theme);
  }
  if (appearance.native_glass.has_value()) {
    result.Set("nativeGlass", *appearance.native_glass);
  }
  result.Set("showBookmarks", appearance.show_bookmarks);
  result.Set("bookmarkBarMode", appearance.bookmark_bar_mode);
  result.Set("sidebarWidth", appearance.sidebar_width);
  result.Set("sidebarFontSize", appearance.sidebar_font_size);
  for (const auto& setting : kBooleanAppearancePrefs) {
    result.Set(setting.key, appearance.*(setting.member));
  }
  return result;
}

// Parses the whole patch into `appearance` without side effects. Any unknown
// key or invalid value rejects the patch.
bool ParseAppearancePatch(const base::DictValue& patch,
                          Appearance* appearance,
                          std::string* error) {
  if (patch.empty()) {
    *error = "Appearance change is empty.";
    return false;
  }
  for (const auto entry : patch) {
    if (!IsKnownAppearanceKey(entry.first)) {
      *error = "Unknown appearance setting: " + entry.first;
      return false;
    }
  }
  for (const auto& setting : kBooleanAppearancePrefs) {
    if (const base::Value* value = patch.Find(setting.key)) {
      if (!value->is_bool()) {
        *error = "Invalid value for " + std::string(setting.key) + ".";
        return false;
      }
      appearance->*(setting.member) = value->GetBool();
    }
  }
  if (const base::Value* value = patch.Find("nativeGlass")) {
    if (!appearance->native_glass.has_value() || !value->is_bool()) {
      *error = "Native glass is unavailable for this appearance change.";
      return false;
    }
    appearance->native_glass = value->GetBool();
  }
  if (const base::Value* value = patch.Find("sidebarFontSize")) {
    if (!value->is_int() ||
        value->GetInt() < breezer_workspace::kMinSidebarFontSize ||
        value->GetInt() > breezer_workspace::kMaxSidebarFontSize) {
      *error = "Invalid value for sidebarFontSize.";
      return false;
    }
    appearance->sidebar_font_size = value->GetInt();
  }
  if (const base::Value* value = patch.Find("layout")) {
    const std::string* layout = value->GetIfString();
    if (!layout || (*layout != "sidebar" && *layout != "top")) {
      *error = "Invalid value for layout.";
      return false;
    }
    appearance->layout = *layout;
  }
  if (const base::Value* value = patch.Find("sidebarMode")) {
    const std::string* mode = value->GetIfString();
    if (!mode || (*mode != "expanded" && *mode != "compact" && *mode != "autoHide")) {
      *error = "Invalid value for sidebarMode.";
      return false;
    }
    appearance->sidebar_mode = *mode;
  }
  if (const base::Value* value = patch.Find("theme")) {
    const std::string* theme = value->GetIfString();
    if (!theme || !ThemeColor(*theme)) {
      *error = "Invalid value for theme.";
      return false;
    }
    appearance->theme = *theme;
  }
  if (const base::Value* value = patch.Find("colorMode")) {
    const std::string* color_mode = value->GetIfString();
    if (!color_mode || (*color_mode != "system" && *color_mode != "light" &&
                        *color_mode != "dark")) {
      *error = "Invalid value for colorMode.";
      return false;
    }
    appearance->color_mode = *color_mode;
  }
  if (const base::Value* value = patch.Find("nativeDefaultTheme")) {
    const std::string* native_default = value->GetIfString();
    if (!native_default || (*native_default != kBaselineTheme &&
                            *native_default != kGrayscaleTheme) ||
        !patch.contains("theme") || !patch.contains("colorMode") ||
        !patch.contains("expectedThemeState")) {
      *error = "Invalid value for nativeDefaultTheme.";
      return false;
    }
    appearance->native_default_theme = *native_default;
  }
  if (const base::Value* value = patch.Find("showBookmarks")) {
    if (!value->is_bool()) {
      *error = "Invalid value for showBookmarks.";
      return false;
    }
    appearance->show_bookmarks = value->GetBool();
    appearance->bookmark_bar_mode = appearance->show_bookmarks ? "always" : "hidden";
  }
  if (const base::Value* value = patch.Find("bookmarkBarMode")) {
    const std::string* mode = value->GetIfString();
    if (!mode || (*mode != "newTab" && *mode != "always" && *mode != "hidden")) {
      *error = "Invalid value for bookmarkBarMode.";
      return false;
    }
    appearance->bookmark_bar_mode = *mode;
    appearance->show_bookmarks = *mode != "hidden";
  }
  if (const base::Value* value = patch.Find("sidebarWidth")) {
    if (!value->is_int() ||
        value->GetInt() < breezer_workspace::kMinSidebarWidth ||
        value->GetInt() > breezer_workspace::kMaxSidebarWidth) {
      *error = "Invalid value for sidebarWidth.";
      return false;
    }
    appearance->sidebar_width = value->GetInt();
  }
  return true;
}

// Rejects the patch before any write if a requested field is controlled by
// policy, an extension or another source the user cannot override.
bool CheckAppearanceWritable(Profile* profile,
                             const base::DictValue& patch,
                             std::string* error) {
  PrefService* const prefs = profile->GetPrefs();
  const bool changes_theme = patch.contains("theme");
  const bool changes_color_mode = patch.contains("colorMode");
  ThemeService* const theme_service =
      ThemeServiceFactory::GetForProfile(profile);
  if ((changes_theme || changes_color_mode) && !theme_service) {
    *error = "Browser appearance is unavailable.";
    return false;
  }
  for (const auto& setting : kBooleanAppearancePrefs) {
    if (patch.contains(setting.key) && !IsUserModifiable(prefs, setting.pref)) {
      *error = "The " + std::string(setting.key) +
               " setting is managed by your organization.";
      return false;
    }
  }
  if (patch.contains("nativeGlass") &&
      !IsUserModifiable(prefs, prefs::kHeliumNativeFrameMaterials)) {
    *error = "Native glass is managed by your organization.";
    return false;
  }
  if (patch.contains("sidebarFontSize") &&
      !IsUserModifiable(prefs, breezer_workspace::prefs::kSidebarFontSize)) {
    *error = "The sidebar font size is managed by your organization.";
    return false;
  }
  if (patch.contains("sidebarMode") &&
      (!IsUserModifiable(prefs, breezer_workspace::prefs::kSidebarMode) ||
       !IsUserModifiable(prefs, prefs::kVerticalTabsExpandOnHoverEnabled))) {
    *error = "The sidebar behavior is managed by your organization.";
    return false;
  }
  if (patch.contains("layout") &&
      !IsUserModifiable(prefs, prefs::kHeliumLayout)) {
    *error = "The tab layout is managed by your organization.";
    return false;
  }
  if ((patch.contains("showBookmarks") || patch.contains("bookmarkBarMode")) &&
      (!IsUserModifiable(prefs, bookmarks::prefs::kShowBookmarkBar) ||
       !IsUserModifiable(prefs, bookmarks::prefs::kBookmarkBarVisibilityState))) {
    *error = "The bookmarks bar is managed by your organization.";
    return false;
  }
  if (patch.contains("sidebarWidth") &&
      !IsUserModifiable(prefs, prefs::kVerticalTabsUncollapsedWidth)) {
    *error = "The sidebar width is managed by your organization.";
    return false;
  }
  if (changes_theme &&
      (theme_service->UsingPolicyTheme() ||
       !IsUserModifiable(prefs, prefs::kUserColor) ||
       !IsUserModifiable(prefs, prefs::kBrowserColorVariant) ||
       !IsUserModifiable(prefs, prefs::kGrayscaleThemeEnabled) ||
       !IsUserModifiable(prefs, breezer_workspace::prefs::kTheme))) {
    *error = "The browser theme is managed by your organization.";
    return false;
  }
  if (changes_color_mode &&
      !IsUserModifiable(prefs, prefs::kBrowserColorScheme)) {
    *error = "The browser appearance is managed by your organization.";
    return false;
  }
  return true;
}

ThemeService::BrowserColorScheme ColorSchemeFor(std::string_view color_mode) {
  if (color_mode == "light") {
    return ThemeService::BrowserColorScheme::kLight;
  }
  if (color_mode == "dark") {
    return ThemeService::BrowserColorScheme::kDark;
  }
  return ThemeService::BrowserColorScheme::kSystem;
}

// Writes only the fields present in `patch`. Width, layout and bookmark
// changes never touch the theme.
void ApplyAppearance(Profile* profile,
                     const Appearance& appearance,
                     const base::DictValue& patch) {
  PrefService* const prefs = profile->GetPrefs();
  for (const auto& setting : kBooleanAppearancePrefs) {
    if (patch.contains(setting.key)) {
      prefs->SetBoolean(setting.pref, appearance.*(setting.member));
    }
  }
  if (patch.contains("nativeGlass")) {
    prefs->SetBoolean(prefs::kHeliumNativeFrameMaterials, *appearance.native_glass);
  }
  if (patch.contains("sidebarFontSize")) {
    prefs->SetInteger(breezer_workspace::prefs::kSidebarFontSize,
                      appearance.sidebar_font_size);
  }
  if (patch.contains("layout")) {
    prefs->SetInteger(prefs::kHeliumLayout,
                      std::to_underlying(appearance.layout == "sidebar"
                                             ? HeliumLayoutType::kVertical
                                             : HeliumLayoutType::kClassic));
  }
  if (patch.contains("sidebarMode")) {
    prefs->SetString(breezer_workspace::prefs::kSidebarMode, appearance.sidebar_mode);
    prefs->SetBoolean(prefs::kVerticalTabsExpandOnHoverEnabled,
                      appearance.sidebar_mode == "autoHide");
    GlobalBrowserCollection::GetInstance()->ForEach(
        [&](BrowserWindowInterface* browser) {
          if (browser->GetProfile() == profile) {
            if (auto* state = tabs::VerticalTabStripStateController::From(browser)) {
              state->RequestCollapse(appearance.sidebar_mode != "expanded");
            }
          }
          return true;
        });
  }
  if (patch.contains("showBookmarks") || patch.contains("bookmarkBarMode")) {
    const int state = appearance.bookmark_bar_mode == "always" ? 0 :
                      appearance.bookmark_bar_mode == "hidden" ? 2 : 1;
    prefs->SetInteger(bookmarks::prefs::kBookmarkBarVisibilityState, state);
    prefs->SetBoolean(bookmarks::prefs::kShowBookmarkBar, state == 0);
  }
  if (patch.contains("theme")) {
    prefs->SetString(breezer_workspace::prefs::kTheme, appearance.theme);
    // An explicit Breezer theme choice replaces the current browser theme.
    ThemeService* const theme_service = ThemeServiceFactory::GetForProfile(profile);
    if (patch.contains("nativeDefaultTheme")) {
      // UseDefaultTheme also resets the native New Tab customization.
      theme_service->SetIsGrayscale(appearance.native_default_theme ==
                                    kGrayscaleTheme);
    } else if (appearance.theme == "graphite") {
      theme_service->SetIsGrayscale(true);
    } else {
      theme_service->SetUserColorAndBrowserColorVariant(
          *ThemeColor(appearance.theme),
          ui::mojom::BrowserColorVariant::kTonalSpot);
    }
  }
  if (patch.contains("colorMode")) {
    ThemeServiceFactory::GetForProfile(profile)->SetBrowserColorScheme(
        ColorSchemeFor(appearance.color_mode));
  }
  if (patch.contains("sidebarWidth")) {
    GlobalBrowserCollection::GetInstance()->ForEach(
        [&](BrowserWindowInterface* browser) {
          if (browser->GetProfile() == profile) {
            if (auto* const state_controller =
                    tabs::VerticalTabStripStateController::From(browser)) {
              state_controller->SetUncollapsedWidth(appearance.sidebar_width);
            }
          }
          return true;
        });
    // Also covers profiles with no open window.
    prefs->SetInteger(prefs::kVerticalTabsUncollapsedWidth,
                      appearance.sidebar_width);
  }
}

int FindTabIndex(TabStripModel* strip, int tab_id) {
  if (tab_id < 0) {
    return TabStripModel::kNoTab;
  }
  for (int index = 0; index < strip->count(); ++index) {
    if (ExtensionTabUtil::GetTabId(strip->GetWebContentsAt(index)) == tab_id) {
      return index;
    }
  }
  return TabStripModel::kNoTab;
}

void PairTabs(base::WeakPtr<BrowserWindowInterface> browser,
              base::WeakPtr<tabs::TabInterface> active,
              base::WeakPtr<tabs::TabInterface> partner) {
  // A saved-group confirmation can leave time for either tab to close, move,
  // or become part of another split.
  if (!browser || browser->IsDeleteScheduled() || !active || !partner ||
      active->GetBrowserWindowInterface() != browser.get() ||
      partner->GetBrowserWindowInterface() != browser.get() ||
      !active->IsActivated() || partner->IsSplit() ||
      !ExtensionTabUtil::IsTabStripEditable(*browser->GetProfile())) {
    return;
  }

  TabStripModel* const tab_strip = browser->GetTabStripModel();
  if (const auto split = active->GetSplit()) {
    tab_strip->RemoveSplit(*split);
  }
  tab_strip->AddToNewSplit(
      {tab_strip->GetIndexOfTab(partner.get())},
      split_tabs::SplitTabVisualData(split_tabs::SplitTabLayout::kSideBySide),
      split_tabs::SplitTabCreatedSource::kExtensionsApi);
}

}  // namespace

BreezerPrivateFunction::BreezerPrivateFunction() = default;
BreezerPrivateFunction::~BreezerPrivateFunction() = default;

ExtensionFunction::ResponseAction BreezerPrivateFunction::Run() {
  if (!extension() || extension()->id() != breezer_workspace::kExtensionId) {
    return RespondNow(Error("This API is restricted to Breezer."));
  }
  if (!GetProfile() || GetProfile()->IsOffTheRecord()) {
    return RespondNow(Error("This API is unavailable in private windows."));
  }
  return RunFunction();
}

Profile* BreezerPrivateFunction::GetProfile() const {
  return Profile::FromBrowserContext(browser_context());
}

ExtensionFunction::ResponseAction
BreezerPrivateGetSearchEnginesFunction::RunFunction() {
  if (source_url().GetPath() != kWorkspacePath) {
    return RespondNow(Error("Open Breezer Settings to view search engines."));
  }
  auto* service = TemplateURLServiceFactory::GetForProfile(GetProfile());
  if (!service) {
    return RespondNow(Error("Search engines are unavailable."));
  }
  if (service->loaded()) {
    return RespondNow(WithArguments(SearchEngineSettings(*service)));
  }
  subscription_ = service->RegisterOnLoadedCallback(
      base::BindOnce(&BreezerPrivateGetSearchEnginesFunction::OnLoaded, this));
  service->Load();
  return did_respond() ? AlreadyResponded() : RespondLater();
}

void BreezerPrivateGetSearchEnginesFunction::OnLoaded() {
  auto* profile = GetProfile();
  auto* service =
      profile ? TemplateURLServiceFactory::GetForProfile(profile) : nullptr;
  if (!service) {
    Respond(Error("Search engines are unavailable."));
    return;
  }
  Respond(WithArguments(SearchEngineSettings(*service)));
}

ExtensionFunction::ResponseAction
BreezerPrivateSetSearchEngineFunction::RunFunction() {
  if (source_url().GetPath() != kWorkspacePath) {
    return RespondNow(Error("Open Breezer Settings to change search engines."));
  }
  EXTENSION_FUNCTION_VALIDATE(args().size() == 1 && args()[0].is_string());
  auto* service = TemplateURLServiceFactory::GetForProfile(GetProfile());
  if (!service || !service->loaded()) {
    return RespondNow(Error("Search engines are unavailable."));
  }
  auto* engine = service->GetTemplateURLForGUID(args()[0].GetString());
  if (!engine || !service->CanMakeDefault(engine)) {
    return RespondNow(Error("This search engine cannot be set as the default."));
  }
  service->SetUserSelectedDefaultSearchProvider(
      engine, search_engines::ChoiceMadeLocation::kSearchSettings);
  return RespondNow(WithArguments(SearchEngineSettings(*service)));
}

BrowserWindowInterface* BreezerPrivateFunction::GetCallerBrowser() const {
  if (!dispatcher()) {
    return nullptr;
  }
  // The window comes from the calling document's own host, never from
  // arguments.
  WindowController* const controller =
      dispatcher()->GetExtensionWindowController();
  BrowserWindowInterface* const browser =
      controller ? controller->GetBrowserWindowInterface() : nullptr;
  if (!browser || browser->GetProfile() != GetProfile()) {
    return nullptr;
  }
  return browser;
}

bool BreezerPrivateFunction::IsFloatingBar(BrowserWindowInterface* browser,
                                           content::RenderFrameHost* frame) {
  if (!browser || browser->IsDeleteScheduled() || !frame ||
      !frame->IsInPrimaryMainFrame() ||
      frame->GetLastCommittedURL().GetPath() != "/floating-bar.html" ||
      !browser->GetProfile()->GetPrefs()->GetBoolean(
          breezer_workspace::prefs::kFloatingBar)) {
    return false;
  }
  // Opening the component URL in a regular tab must grant no popup powers.
  auto* registry = ExtensionHostRegistry::Get(browser->GetProfile());
  auto* host = registry ? registry->GetExtensionHostForPrimaryMainFrame(frame)
                        : nullptr;
  return host && host->extension_host_type() == mojom::ViewType::kExtensionPopup &&
         host->initial_url() == frame->GetLastCommittedURL();
}

BrowserWindowInterface* BreezerPrivateFunction::GetCommandBrowser() {
  if (!user_gesture()) {
    return nullptr;
  }
  BrowserWindowInterface* const browser = GetCallerBrowser();
  content::RenderFrameHost* const frame = render_frame_host();
  if (!browser || browser->IsDeleteScheduled() ||
      browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      !frame || !frame->IsInPrimaryMainFrame()) {
    return nullptr;
  }
  const GURL& url = frame->GetLastCommittedURL();
  TabStripModel* const strip = browser->GetTabStripModel();
  if (source_url().GetPath() != url.GetPath()) {
    return nullptr;
  }
  if (IsFloatingBar(browser, frame)) {
    return browser;
  }
  if (url.GetPath() == kWorkspacePath && url.ref().starts_with("/sidebar?w=") &&
      strip->GetIndexOfWebContents(GetSenderWebContents()) == TabStripModel::kNoTab) {
    return browser;
  }
  content::WebContents* const active = strip->GetActiveWebContents();
  return url.GetPath() == "/newtab.html" && active &&
                 active->GetPrimaryMainFrame() == frame
             ? browser
             : nullptr;
}

ExtensionFunction::ResponseAction
BreezerPrivateShowFloatingBarFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 1 && args()[0].is_int());
  if (!GetProfile()->GetPrefs()->GetBoolean(breezer_workspace::prefs::kFloatingBar)) {
    return RespondNow(WithArguments(false));
  }
  BrowserWindowInterface* browser = nullptr;
  const int id = args()[0].GetInt();
  if (id == -1 && source_url().GetPath() == kWorkspacePath) {
    browser = GetCommandBrowser();
  } else if (id >= 0 && !render_frame_host()) {
    // Mouse gestures are delivered to the component's service worker.
    WindowController* window = nullptr;
    content::WebContents* contents = nullptr;
    if (ExtensionTabUtil::GetTabById(id, GetProfile(), false, &window,
                                     &contents, nullptr) && window && contents) {
      browser = window->GetBrowserWindowInterface();
      if (browser && (browser->GetProfile() != GetProfile() ||
                      browser->GetTabStripModel()->GetActiveWebContents() != contents)) {
        browser = nullptr;
      }
    }
  }
  if (!browser) {
    return RespondNow(Error("The calling window is unavailable."));
  }
  return RespondNow(WithArguments(chrome::MaybeShowFloatingBar(browser)));
}

ExtensionFunction::ResponseAction
BreezerPrivateGetAppearanceFunction::RunFunction() {
  if (!args().empty()) {
    return RespondNow(Error("getAppearance does not accept arguments."));
  }
  return RespondNow(
      WithArguments(AppearanceToValue(ReadAppearance(GetProfile()))));
}

ExtensionFunction::ResponseAction
BreezerPrivateSetAppearanceFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_dict()) {
    return RespondNow(Error("Appearance changes must be an object."));
  }
  const base::DictValue& patch = args()[0].GetDict();
  Appearance appearance = ReadAppearance(GetProfile());
  if (const auto* expected = patch.Find("expectedThemeState");
      expected && (!patch.contains("theme") || !patch.contains("colorMode") ||
                   !MatchesThemeState(*expected, appearance))) {
    return RespondNow(Error("Browser appearance changed. Try again."));
  }
  std::string error;
  if (!ParseAppearancePatch(patch, &appearance, &error) ||
      !CheckAppearanceWritable(GetProfile(), patch, &error)) {
    return RespondNow(Error(std::move(error)));
  }
  ApplyAppearance(GetProfile(), appearance, patch);
  // Report what the browser actually kept.
  return RespondNow(
      WithArguments(AppearanceToValue(ReadAppearance(GetProfile()))));
}

ExtensionFunction::ResponseAction
BreezerPrivateSetSidebarCollapsedFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_bool()) {
    return RespondNow(Error("collapsed must be a boolean."));
  }
  BrowserWindowInterface* const browser = GetCallerBrowser();
  if (!browser) {
    return RespondNow(Error("Unable to resolve the calling browser window."));
  }
  auto* const state_controller =
      tabs::VerticalTabStripStateController::From(browser);
  if (!state_controller || !state_controller->ShouldDisplayVerticalTabs()) {
    return RespondNow(Error("The sidebar is unavailable in this window."));
  }
  state_controller->RequestCollapse(args()[0].GetBool());
  return RespondNow(NoArguments());
}

ExtensionFunction::ResponseAction
BreezerPrivateAuthorizeCurrentPageFunction::RunFunction() {
  if (!args().empty()) {
    return RespondNow(Error("authorizeCurrentPage does not accept arguments."));
  }
  if (!user_gesture()) {
    return RespondNow(Error("A user gesture is required."));
  }
  if (source_url().GetPath() != kPanelPath) {
    return RespondNow(Error("Page access can only be granted from Breezer AI."));
  }
  BrowserWindowInterface* const browser = GetCallerBrowser();
  if (!browser) {
    return RespondNow(Error("Unable to resolve the calling browser window."));
  }
  content::WebContents* const contents =
      browser->GetTabStripModel()->GetActiveWebContents();
  // activeTab only: one HTTP(S) page, until it navigates. No host permissions.
  if (!contents || !contents->GetLastCommittedURL().SchemeIsHTTPOrHTTPS() ||
      !extension()->permissions_data()->HasAPIPermission(
          mojom::APIPermissionID::kActiveTab)) {
    return RespondNow(WithArguments(false));
  }
  ActiveTabPermissionGranter* const granter =
      ActiveTabPermissionGranter::FromWebContents(contents);
  if (!granter) {
    return RespondNow(WithArguments(false));
  }
  granter->GrantIfRequested(extension());
  return RespondNow(WithArguments(true));
}

// Research reads never call ActiveTabPermissionGranter, ScriptExecutor or the
// debugger. Only this fixed extractor executes, with no caller-supplied code.
ExtensionFunction::ResponseAction
BreezerPrivateGetResearchTabsFunction::RunFunction() {
  if (!args().empty() || source_url().GetPath() != kPanelPath) {
    return RespondNow(Error("Research sources are only available in Breezer AI."));
  }
  auto* browser = GetCallerBrowser();
  if (!browser) {
    return RespondNow(Error("The calling window is unavailable."));
  }
  base::ListValue result;
  auto* tabs = browser->GetTabStripModel();
  for (int i = 0; i < tabs->count(); ++i) {
    auto* contents = tabs->GetWebContentsAt(i);
    const GURL& url = contents->GetLastCommittedURL();
    if (!url.SchemeIsHTTPOrHTTPS() || url.has_username() || url.has_password()) {
      continue;
    }
    auto* frame = contents->GetPrimaryMainFrame();
    if (!frame || frame->IsErrorDocument()) {
      continue;
    }
    base::DictValue item;
    item.Set("tabId", ExtensionTabUtil::GetTabId(contents));
    item.Set("documentId",
             ExtensionApiFrameIdMap::GetDocumentId(frame).ToString());
    item.Set("url", url.spec());
    item.Set("title", base::UTF16ToUTF8(contents->GetTitle()));
    item.Set("loading", contents->IsLoading());
    result.Append(std::move(item));
  }
  return RespondNow(WithArguments(std::move(result)));
}

ExtensionFunction::ResponseAction
BreezerPrivateReadResearchTabFunction::RunFunction() {
  if (!user_gesture() || source_url().GetPath() != kPanelPath) {
    return RespondNow(
        Error("Select sources and send from Breezer AI to share text."));
  }
  if (args().size() != 3 || !args()[0].is_int() || !args()[1].is_string() ||
      !args()[2].is_string()) {
    return RespondNow(Error("Invalid research source."));
  }
  auto* browser = GetCallerBrowser();
  if (!browser) {
    return RespondNow(Error("The calling window is unavailable."));
  }
  auto* tabs = browser->GetTabStripModel();
  tab_id_ = args()[0].GetInt();
  for (int i = 0; i < tabs->count(); ++i) {
    auto* contents = tabs->GetWebContentsAt(i);
    if (ExtensionTabUtil::GetTabId(contents) != tab_id_) {
      continue;
    }
    const GURL& url = contents->GetLastCommittedURL();
    auto* frame = contents->GetPrimaryMainFrame();
    if (!url.SchemeIsHTTPOrHTTPS() || url.has_username() || url.has_password() ||
        !frame || !frame->IsRenderFrameLive() || frame->IsErrorDocument() ||
        contents->IsLoading()) {
      return RespondNow(Error(
          "Source is loading or unavailable. Select it again when ready."));
    }
    if (ExtensionApiFrameIdMap::GetDocumentId(frame).ToString() !=
            args()[1].GetString() ||
        url.spec() != args()[2].GetString()) {
      return RespondNow(Error("Source navigated. Select it again."));
    }
    expected_url_ = url.spec();
    document_ = frame->GetWeakDocumentPtr();
    // The script callback is dropped without running if the renderer or frame
    // goes away, so the timer holds its own reference. This keeps the request
    // alive until exactly one of OnText or OnTimeout responds. Stopping or
    // firing the timer releases that reference, so no cycle remains.
    timeout_.Start(
        FROM_HERE, base::Seconds(8),
        base::BindOnce(&BreezerPrivateReadResearchTabFunction::OnTimeout,
                       base::RetainedRef(this)));
    frame->ExecuteJavaScriptInIsolatedWorld(
        kBreezerResearchText,
        base::BindOnce(&BreezerPrivateReadResearchTabFunction::OnText, this),
        ISOLATED_WORLD_ID_CHROME_INTERNAL);
    return RespondLater();
  }
  return RespondNow(Error("Source closed or moved to another window."));
}

void BreezerPrivateReadResearchTabFunction::OnTimeout() {
  if (!did_respond()) {
    Respond(Error("Source text timed out."));
  }
}

void BreezerPrivateReadResearchTabFunction::OnText(base::Value value) {
  if (did_respond()) {
    return;
  }
  timeout_.Stop();
  auto* browser = GetCallerBrowser();
  auto* frame = document_.AsRenderFrameHostIfValid();
  bool valid = false;
  if (browser && frame) {
    auto* tabs = browser->GetTabStripModel();
    for (int i = 0; i < tabs->count(); ++i) {
      auto* contents = tabs->GetWebContentsAt(i);
      if (ExtensionTabUtil::GetTabId(contents) == tab_id_ &&
          contents->GetPrimaryMainFrame() == frame && !contents->IsLoading() &&
          contents->GetLastCommittedURL().spec() == expected_url_) {
        valid = true;
      }
    }
  }
  if (!valid) {
    Respond(Error("Source closed, moved or navigated during capture."));
    return;
  }
  if (!value.is_dict() || !value.GetDict().FindString("text")) {
    Respond(Error("Source text is unavailable."));
    return;
  }
  Respond(WithArguments(std::move(value)));
}

ExtensionFunction::ResponseAction
BreezerPrivateSetPeekSourcesFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_list() ||
      args()[0].GetList().size() > kMaxPeekSources) {
    return RespondNow(Error("tabIds must be a short list of tab IDs."));
  }
  if (source_url().GetPath() != kWorkspacePath) {
    return RespondNow(Error("Peek tabs can only be set by the Breezer sidebar."));
  }
  base::flat_set<int> tab_ids;
  for (const base::Value& value : args()[0].GetList()) {
    if (!value.is_int()) {
      return RespondNow(Error("tabIds must be a short list of tab IDs."));
    }
    tab_ids.insert(value.GetInt());
  }
  // Only the calling sidebar's own window; its profile is checked by
  // GetCallerBrowser() and private profiles are rejected by Run().
  BrowserWindowInterface* const browser = GetCallerBrowser();
  if (!browser) {
    return RespondNow(Error("Unable to resolve the calling browser window."));
  }
  TabStripModel* const tab_strip = browser->GetTabStripModel();
  for (int index = 0; index < tab_strip->count(); ++index) {
    content::WebContents* const contents = tab_strip->GetWebContentsAt(index);
    breezer_peek::SetSource(
        contents, tab_ids.contains(ExtensionTabUtil::GetTabId(contents)));
  }
  return RespondNow(NoArguments());
}

ExtensionFunction::ResponseAction
BreezerPrivateCreateSplitViewFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 2 && args()[0].is_int() &&
                              args()[1].is_int());
  BrowserWindowInterface* const browser = GetCommandBrowser();
  if (!browser || !ExtensionTabUtil::IsTabStripEditable(*GetProfile())) {
    return RespondNow(Error("Split view is unavailable in this window."));
  }

  // Saved splits create two fresh ordinary tabs. Never change an existing
  // group, pin or split, even if focus moved while those tabs were opening.
  auto* const strip = browser->GetTabStripModel();
  const int active = strip->active_index();
  const int partner = FindTabIndex(strip, args()[1].GetInt());
  if (!strip->ContainsIndex(active) || !strip->ContainsIndex(partner) ||
      active == partner || args()[0].GetInt() < 0 ||
      !strip->GetTabAtIndex(active)->IsActivated() ||
      ExtensionTabUtil::GetTabId(strip->GetWebContentsAt(active)) !=
          args()[0].GetInt() ||
      strip->GetSplitForTab(active) || strip->GetSplitForTab(partner) ||
      strip->GetTabGroupForTab(active) || strip->GetTabGroupForTab(partner) ||
      strip->IsTabPinned(active) || strip->IsTabPinned(partner)) {
    return RespondNow(Error("The tabs changed before the split could open."));
  }
  PairTabs(browser->GetWeakPtr(), strip->GetTabAtIndex(active)->GetWeakPtr(),
           strip->GetTabAtIndex(partner)->GetWeakPtr());
  return RespondNow(NoArguments());
}

ExtensionFunction::ResponseAction
BreezerPrivateEditSplitViewFunction::RunFunction() {
  EXTENSION_FUNCTION_VALIDATE(args().size() == 3 && args()[0].is_int() &&
                              args()[1].is_int() && args()[2].is_string());
  BrowserWindowInterface* const browser = GetCommandBrowser();
  if (!browser || !ExtensionTabUtil::IsTabStripEditable(*GetProfile())) {
    return RespondNow(Error("Split view is unavailable in this window."));
  }
  auto* const strip = browser->GetTabStripModel();
  const int first = FindTabIndex(strip, args()[0].GetInt());
  const int second = FindTabIndex(strip, args()[1].GetInt());
  if (first == second || !strip->ContainsIndex(first) ||
      !strip->ContainsIndex(second)) {
    return RespondNow(Error("The tab closed or moved to another window."));
  }
  const auto split = strip->GetSplitForTab(first);
  if (!split || strip->GetSplitForTab(second) != split) {
    return RespondNow(Error("The split changed. Reopen the tab menu."));
  }

  const std::string& action = args()[2].GetString();
  if (action == "swap") {
    strip->ReverseTabsInSplit(*split);
  } else if (action == "equalize") {
    strip->UpdateSplitRatio(*split, 0.5);
  } else if (action == "stack") {
    strip->UpdateSplitLayout(*split, split_tabs::SplitTabLayout::kStacked);
  } else if (action == "sideBySide") {
    strip->UpdateSplitLayout(*split, split_tabs::SplitTabLayout::kSideBySide);
  } else if (action == "exit") {
    strip->RemoveSplit(*split);
  } else {
    return RespondNow(Error("Unknown split action."));
  }
  return RespondNow(NoArguments());
}

ExtensionFunction::ResponseAction
BreezerPrivateToggleSplitViewFunction::RunFunction() {
  if (args().size() != 1 || !args()[0].is_int() || args()[0].GetInt() < 0) {
    return RespondNow(Error("A live tab ID is required."));
  }

  BrowserWindowInterface* const browser = GetCommandBrowser();
  if (!browser || !ExtensionTabUtil::IsTabStripEditable(*GetProfile())) {
    return RespondNow(Error("Split view is unavailable in this window."));
  }
  TabStripModel* const tab_strip = browser->GetTabStripModel();
  tabs::TabInterface* const active = tab_strip->GetActiveTab();
  if (!active) {
    return RespondNow(Error("The browser window has no active tab."));
  }

  const int tab_id = args()[0].GetInt();
  const int active_index = tab_strip->active_index();
  int index = active_index;
  if (ExtensionTabUtil::GetTabId(active->GetContents()) != tab_id) {
    index = FindTabIndex(tab_strip, tab_id);
    if (!tab_strip->ContainsIndex(index)) {
      return RespondNow(Error("The tab closed or moved to another window."));
    }
  }

  if (const auto split = tab_strip->GetSplitForTab(index)) {
    tab_strip->RemoveSplit(*split);
  } else if (index == active_index) {
    chrome::NewSplitTab(browser, split_tabs::SplitTabLayout::kSideBySide,
                        split_tabs::SplitTabCreatedSource::kExtensionsApi);
  } else {
    auto pair = base::BindOnce(&PairTabs, browser->GetWeakPtr(),
                               active->GetWeakPtr(),
                               tab_strip->GetTabAtIndex(index)->GetWeakPtr());
    // A split adopts the active tab's group. Let Chromium present its usual
    // confirmation if the move would remove the last tab from a saved group.
    std::vector<tab_groups::TabGroupId> groups;
    if (const auto group = tab_strip->GetTabGroupForTab(index);
        group && group != tab_strip->GetTabGroupForTab(active_index)) {
      groups = tab_strip->GetGroupsDestroyedFromRemovingIndices({index});
    }
    if (groups.empty()) {
      std::move(pair).Run();
    } else {
      tab_strip->MarkTabGroupsForClosing(groups);
      tab_strip->delegate()->OnRemovingAllTabsFromGroups(groups,
                                                        std::move(pair));
    }
  }
  return RespondNow(NoArguments());
}

}  // namespace extensions
