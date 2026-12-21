"""Fixed per-tab storage partitions for Breezer's pinned desktop Chromium."""

from pathlib import Path

FEATURE = Path(__file__).resolve().parents[1] / 'features/containers'
NATIVE = FEATURE / 'native'
EXTENSION = FEATURE / 'extension'
INCLUDE = '#include "content/public/browser/breezer_container.h"\n'
SESSION = 'chrome/browser/sessions/session_service_base.cc'
RESTORE = 'chrome/browser/ui/browser_tabrestore.cc'
LIVE = 'chrome/browser/ui/browser_live_tab_context.cc'
DISCARD = 'chrome/browser/resource_coordinator/tab_lifecycle_unit.cc'
NAVIGATOR = 'chrome/browser/ui/navigator/browser_navigator.cc'
BROWSING = 'content/browser/browsing_instance.cc'
WINDOWS = 'content/browser/web_contents/web_contents_impl.cc'


def added_files():
    return {p.relative_to(NATIVE).as_posix(): p for p in NATIVE.rglob('*') if p.is_file()}


def include_before(header):
    line = f'#include "content/public/browser/{header}.h"\n'
    return line, INCLUDE + line


def replacements():
    # Extra data is needed both for incremental session commands and for a
    # full rewrite. Recently closed tabs have their own serializer.
    return {
        'content/public/browser/BUILD.gn': [
            ('    "browser_accessibility_state.h",\n',
             '    "breezer_container.h",\n    "browser_accessibility_state.h",\n'),
        ],
        BROWSING: [
            include_before('browser_context'),
            ('''  if (SiteInstanceImpl::ShouldAssignSiteForUrlInfo(url_info) ||
      isolation_context_.is_guest()) {''', '''  // An unassigned about:blank would report the default partition
  // before the first real navigation, including after a process swap.
  if (SiteInstanceImpl::ShouldAssignSiteForUrlInfo(url_info) ||
      isolation_context_.is_guest() ||
      (is_fixed_storage_partition_ &&
       site_info.GetStoragePartitionConfig().partition_domain() ==
           breezer_container::kDomain)) {'''),
        ],
        WINDOWS: [
            include_before('storage_partition'),
            ('''    } else {
      site_instance = SiteInstance::Create(GetBrowserContext());
''', '''    } else if (partition_config.partition_domain() ==
               breezer_container::kDomain) {
      site_instance = breezer_container::Create(
          GetBrowserContext(), partition_config.partition_name());
    } else {
      site_instance = SiteInstance::Create(GetBrowserContext());
'''),
            ('''  if (!is_guest) {
    new_contents =
        GetPrerenderHostRegistry()->TakePreCreatedWebContentsForNewTabIfExists(''',
             '''  if (!is_guest &&
      partition_config.partition_domain() != breezer_container::kDomain) {
    new_contents =
        GetPrerenderHostRegistry()->TakePreCreatedWebContentsForNewTabIfExists('''),
        ],
        NAVIGATOR: [
            include_before('browser_url_handler'),
            ('''  WebContents::CreateParams create_params(
      params.browser->GetProfile(), initial_site_instance_for_new_contents);''',
             '''  // Follow explicit page initiators only. source_contents may have
  // been filled from the active tab even for an unrelated browser command.
  if (!params.opener && params.source_site_instance &&
      params.source_site_instance->GetBrowserContext() ==
          params.browser->GetProfile()) {
    const auto id = breezer_container::Id(params.source_site_instance.get());
    if (!id.empty()) {
      initial_site_instance_for_new_contents =
          breezer_container::Create(params.browser->GetProfile(), id);
    }
  }
  WebContents::CreateParams create_params(
      params.browser->GetProfile(), initial_site_instance_for_new_contents);'''),
        ],
        'content/browser/storage_partition_impl_map.cc': [
            include_before('browser_context'),
            ('''  NormalizeActivePaths(storage_root, &active_paths);''',
             '''  // Extension garbage collection cannot infer which local containers
  // still exist. Their domain belongs to the browser, even with no open tabs.
  active_paths.insert(storage_root.AppendASCII(breezer_container::kDomain));
  NormalizeActivePaths(storage_root, &active_paths);'''),
        ],
        DISCARD: [
            include_before('navigation_controller'),
            ('''  content::WebContents::CreateParams create_params(tab_strip_model_->profile());''',
             '''  content::WebContents::CreateParams create_params(tab_strip_model_->profile());
  const auto container_id = breezer_container::Id(old_contents->GetSiteInstance());
  if (!container_id.empty()) {
    create_params.site_instance =
        breezer_container::Create(tab_strip_model_->profile(), container_id);
  }'''),
        ],
        'content/public/browser/navigation_controller.h': [
            ('''  GetDefaultSessionStorageNamespace() = 0;''', '''  GetDefaultSessionStorageNamespace() = 0;

  // Session persistence needs the namespace of the tab being saved.
  virtual SessionStorageNamespaceHandle* GetTabSessionStorageNamespace() {
    return GetDefaultSessionStorageNamespace();
  }'''),
        ],
        'content/browser/renderer_host/navigation_controller_impl.h': [
            ('''  SessionStorageNamespaceHandle* GetDefaultSessionStorageNamespace() override;''',
             '''  SessionStorageNamespaceHandle* GetDefaultSessionStorageNamespace() override;
  SessionStorageNamespaceHandle* GetTabSessionStorageNamespace() override;'''),
        ],
        'content/browser/renderer_host/navigation_controller_impl.cc': [
            include_before('browser_context'),
            ('''SessionStorageNamespaceHandle*
NavigationControllerImpl::GetDefaultSessionStorageNamespace() {''',
             '''SessionStorageNamespaceHandle*
NavigationControllerImpl::GetTabSessionStorageNamespace() {
  auto* site = frame_tree_->root()->current_frame_host()->GetSiteInstance();
  const auto& config = breezer_container::Config(site);
  if (config.partition_domain() == breezer_container::kDomain) {
    return GetSessionStorageNamespace(config);
  }
  return GetDefaultSessionStorageNamespace();
}

SessionStorageNamespaceHandle*
NavigationControllerImpl::GetDefaultSessionStorageNamespace() {'''),
        ],
        SESSION: [
            include_before('navigation_controller'),
            ('''  std::string app_id = apps::GetAppIdForWebContents(contents);''',
             '''  const auto id = breezer_container::Id(contents->GetSiteInstance());
  if (!id.empty()) {
    ScheduleCommand(sessions::CreateAddTabExtraDataCommand(
        session_tab_helper->session_id(), breezer_container::kSessionKey, id));
  }
  std::string app_id = apps::GetAppIdForWebContents(contents);'''),
            ('''      contents->GetController().GetDefaultSessionStorageNamespace();
  ScheduleCommand''', '''      contents->GetController().GetTabSessionStorageNamespace();
  ScheduleCommand'''),
            ('''      contents->GetController().GetDefaultSessionStorageNamespace();
  session_storage_namespace->SetShouldPersist(false);''',
             '''      contents->GetController().GetTabSessionStorageNamespace();
  session_storage_namespace->SetShouldPersist(false);'''),
            ('''      sessions::CreateSetTabWindowCommand(window_id, session_id));''',
             '''      sessions::CreateSetTabWindowCommand(window_id, session_id));
  const auto container_id = breezer_container::Id(tab->GetSiteInstance());
  if (!container_id.empty()) {
    command_storage_manager()->AppendRebuildCommand(
        sessions::CreateAddTabExtraDataCommand(
            session_id, breezer_container::kSessionKey, container_id));
  }'''),
            ('      tab->GetController().GetDefaultSessionStorageNamespace();',
             '      tab->GetController().GetTabSessionStorageNamespace();'),
        ],
        'components/sessions/content/content_platform_specific_tab_data.cc': [
            ('web_contents->GetController().GetDefaultSessionStorageNamespace()',
             'web_contents->GetController().GetTabSessionStorageNamespace()'),
        ],
        LIVE: [
            include_before('navigation_controller'),
            ('''  std::map<std::string, std::string> extra_data;''',
             '''  std::map<std::string, std::string> extra_data;
  const auto container_id = breezer_container::Id(
      tab_strip_model_->GetWebContentsAt(index)->GetSiteInstance());
  if (!container_id.empty()) {
    extra_data.emplace(breezer_container::kSessionKey, container_id);
  }'''),
        ],
        'chrome/browser/sessions/session_restore.cc': [
            include_before('navigation_controller'),
            ('''      session_storage_namespace =
          profile_->GetDefaultStoragePartition()
              ->GetDOMStorageContext()
              ->RecreateSessionStorage(tab.session_storage_persistent_id);''',
             '''      const auto it = tab.extra_data.find(breezer_container::kSessionKey);
      if (it == tab.extra_data.end() || breezer_container::ValidId(it->second)) {
        auto* partition = it == tab.extra_data.end()
            ? profile_->GetDefaultStoragePartition()
            : profile_->GetStoragePartition(content::StoragePartitionConfig::Create(
                  profile_, breezer_container::kDomain, it->second, false));
        session_storage_namespace = partition->GetDOMStorageContext()
            ->RecreateSessionStorage(tab.session_storage_persistent_id);
      }'''),
        ],
        RESTORE: [
            include_before('navigation_controller'),
            ('''  WebContents::CreateParams create_params(browser->GetProfile());''',
             '''  WebContents::CreateParams create_params(browser->GetProfile());
  const auto container = extra_data.find(breezer_container::kSessionKey);
  if (container != extra_data.end()) {
    create_params.site_instance =
        breezer_container::Create(browser->GetProfile(), container->second);
    session_storage_namespace_map.clear();
    if (session_storage_namespace && breezer_container::ValidId(container->second)) {
      session_storage_namespace_map.emplace(
          breezer_container::Config(create_params.site_instance.get()),
          session_storage_namespace);
    }
  }'''),
        ],
    }


def merge(changes):
    """Compose with other overlays, particularly tab group session restore."""
    for path, edits in replacements().items():
        changes.setdefault(path, []).extend(edits)
    return changes
