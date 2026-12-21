"""Fixed per-tab storage partitions for Breezer's pinned desktop Chromium."""

INCLUDE = '#include "content/public/browser/breezer_container.h"\n'
SESSION = 'chrome/browser/sessions/session_service_base.cc'
RESTORE = 'chrome/browser/ui/browser_tabrestore.cc'
LIVE = 'chrome/browser/ui/browser_live_tab_context.cc'
DISCARD = 'chrome/browser/resource_coordinator/tab_lifecycle_unit.cc'
NAVIGATOR = 'chrome/browser/ui/navigator/browser_navigator.cc'
BROWSING = 'content/browser/browsing_instance.cc'
WINDOWS = 'content/browser/web_contents/web_contents_impl.cc'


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
        'chrome/browser/extensions/api/tabs/tabs_api.cc': [
            include_before('navigation_controller'),
            ('''  load_params.source_site_instance = content::SiteInstance::CreateForURL(
      web_contents->GetBrowserContext(),
      load_params.initiator_origin->GetURL());''',
             '''  // about:blank may inherit this SiteInstance. Preserve both the
  // extension origin's process requirements and the destination's partition.
  const auto& partition = breezer_container::Config(web_contents->GetSiteInstance());
  if (partition.partition_domain() == breezer_container::kDomain) {
    load_params.source_site_instance =
        content::SiteInstance::CreateForFixedStoragePartition(
            web_contents->GetBrowserContext(),
            load_params.initiator_origin->GetURL(), partition);
  } else {
    load_params.source_site_instance = content::SiteInstance::CreateForURL(
        web_contents->GetBrowserContext(),
        load_params.initiator_origin->GetURL());
  }'''),
        ],
        'content/browser/renderer_host/render_frame_host_manager.cc': [
            include_before('browser_thread'),
            ('''  CHECK(!source_instance || !dest_instance);

  SiteInstanceImpl* current_instance = render_frame_host_->GetSiteInstance();''',
             '''  CHECK(!source_instance || !dest_instance);

  SiteInstanceImpl* current_instance = render_frame_host_->GetSiteInstance();
  // Reuse can bypass creation of a new fixed-partition SiteInstance.
  if (frame_tree_node_->IsMainFrame() &&
      current_instance->IsFixedStoragePartition() &&
      breezer_container::Config(current_instance).partition_domain() ==
          breezer_container::kDomain) {
    auto compatible = [current_instance](SiteInstanceImpl* site) {
      return site && site->IsFixedStoragePartition() &&
                     breezer_container::Config(site) ==
                         breezer_container::Config(current_instance)
                 ? site
                 : nullptr;
    };
    source_instance = compatible(source_instance);
    dest_instance = compatible(dest_instance);
    candidate_instance = compatible(candidate_instance);
  }'''),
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
        'components/sessions/core/tab_restore_types.h': [
            ('''  // The group metadata for the tab, if any.''',
             '''  // Computed for this restore only. Saved group URLs lack container IDs.
  bool restore_individually = false;

  // The group metadata for the tab, if any.'''),
        ],
        'components/sessions/core/tab_restore_service_helper.cc': [
            ('''void MaybeAddSplitToGroup(tab_restore::Group& group,''',
             '''// A regular tab can be first in a mixed group. Decide for all members
// before any of them can trigger a URL-only load of the entire saved group.
base::flat_set<tab_groups::TabGroupId> MarkContainerGroups(
    const std::vector<std::unique_ptr<tab_restore::Tab>>& tabs) {
  base::flat_set<tab_groups::TabGroupId> groups;
  for (const auto& tab : tabs) {
    if (tab->group && tab->extra_data.contains("breezer.container.v1")) {
      groups.insert(*tab->group);
    }
  }
  for (const auto& tab : tabs) {
    if (tab->group && groups.contains(*tab->group)) {
      tab->restore_individually = true;
    }
  }
  return groups;
}

void MaybeAddSplitToGroup(tab_restore::Group& group,'''),
            ('''      UpdateSavedGroupIDsForTabEntries(
          window.tabs, CreateLocalSavedGroupIDMapping(window.tab_groups));''',
             '''      for (const auto& id : MarkContainerGroups(window.tabs)) {
        auto it = window.tab_groups.find(id);
        if (it != window.tab_groups.end()) {
          it->second->saved_group_id.reset();
        }
      }
      UpdateSavedGroupIDsForTabEntries(
          window.tabs, CreateLocalSavedGroupIDMapping(window.tab_groups));'''),
            ('''      if (group.saved_group_id.has_value()) {
        UpdateSavedGroupIDsForTabEntries(''',
             '''      if (!MarkContainerGroups(group.tabs).empty()) {
        group.saved_group_id.reset();
      }
      if (group.saved_group_id.has_value()) {
        UpdateSavedGroupIDsForTabEntries('''),
            ('''      CHECK_EQ(split.tabs.size(), 2u);

      if (entry_id_matches_restore_id) {''',
             '''      CHECK_EQ(split.tabs.size(), 2u);
      MarkContainerGroups(split.tabs);

      if (entry_id_matches_restore_id) {'''),
        ],
        LIVE: [
            include_before('navigation_controller'),
            ('''    } else {
      // Open the group in this browser if it is closed.''',
             '''    } else if (is_restoring_group_or_window) {
      // A single tab's record cannot identify its siblings' partitions.
      // Leave a closed group closed and insert just the requested tab.'''),
            ('''  std::optional<base::Uuid> saved_group_id = tab.saved_group_id;''',
             '''  std::optional<base::Uuid> saved_group_id = tab.saved_group_id;
  if (tab.restore_individually ||
      tab.extra_data.contains(breezer_container::kSessionKey)) {
    group_id.reset();
    saved_group_id.reset();
  }'''),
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
