"""Exercise the pinned native overlay in a disposable tree, without a browser build."""

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'script'))
import apply_breezer_workspace as workspace
import breezer_containers as containers
import check_ai_overlay as fixture


class ContainersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cache = Path(os.environ.get('BREEZER_WORKSPACE_PRISTINE', fixture.CACHE))
        paths = set(containers.replacements()) | {
            'content/browser/renderer_host/navigation_request.cc',
            'content/public/browser/site_instance.h',
            'components/sessions/core/tab_restore_service_impl.cc',
        }
        missing = [p for p in paths if not (cache / p).is_file()]
        if missing:
            raise unittest.SkipTest('Missing pinned Chromium fixture. See docs/containers.md.')
        cls.files = {}
        with tempfile.TemporaryDirectory() as tmp, patch.object(fixture, 'CACHE', cache):
            tree = Path(tmp)
            fixture.prepare(tree, offline=True, wanted_paths=paths)
            changes = workspace.replacements()
            assert containers.BROWSING in changes
            with patch.object(workspace, 'replacements', lambda: changes):
                for path in paths:
                    contents = (tree / path).read_bytes()
                    if path in containers.replacements():
                        result = workspace.transform(path, contents)
                        assert result != contents and workspace.transform(path, result) == result
                        contents = result
                    cls.files[path] = contents.decode()

    def test_first_request_and_process_swap(self):
        self.assertIn('CreateForFixedStoragePartition(', self.files['content/public/browser/site_instance.h'])
        self.assertIn('is_fixed_storage_partition_ &&', self.files[containers.BROWSING])
        self.assertIn('site_info.GetStoragePartitionConfig().partition_domain()', self.files[containers.BROWSING])
        request = self.files['content/browser/renderer_host/navigation_request.cc']
        self.assertRegex(request, r'if \(current_instance->IsFixedStoragePartition\(\)\) \{\s+'
                                  r'url_info_init.WithStoragePartitionConfig\(')
        self.assertIn('GetStoragePartition(site_info_.GetStoragePartitionConfig())', request)
        self.assertIn('current_instance->IsFixedStoragePartition());',
                      self.files['content/browser/renderer_host/render_frame_host_manager.cc'])

    def test_blank_initiator_and_reuse(self):
        api = self.files['chrome/browser/extensions/api/tabs/tabs_api.cc']
        update = api.split('bool TabsUpdateFunction::UpdateURL(')[1].split('LoadURLWithParams(')[0]
        self.assertIn('CreateForFixedStoragePartition(', update)
        self.assertIn('load_params.initiator_origin->GetURL(), partition', update)
        manager = self.files['content/browser/renderer_host/render_frame_host_manager.cc']
        select = manager.split('RenderFrameHostManager::GetSiteInstanceForNavigation(')[1]
        for option in ('source_instance', 'dest_instance', 'candidate_instance'):
            self.assertLess(select.index(f'{option} = compatible({option});'),
                            select.index('ShouldSwapBrowsingInstancesForNavigation('))

    def test_group_restore_uses_every_native_record(self):
        helper = self.files['components/sessions/core/tab_restore_service_helper.cc']
        for kind in ('window', 'group', 'split'):
            restore = helper.split('TabRestoreServiceHelper::RestoreEntryById(')[1].split(
                f'case tab_restore::Type::{kind.upper()}:')[1]
            self.assertLess(restore.index(f'MarkContainerGroups({kind}.tabs)'),
                            restore.index('context->AddRestoredTab('))
        self.assertIn('groups.contains(*tab->group)', helper)
        header = workspace.added_files()['content/public/browser/breezer_container.h'].read_text()
        key = header.split('kSessionKey[] = "')[1].split('"')[0]
        self.assertIn(f'tab->extra_data.contains("{key}")', helper)
        live = self.files[containers.LIVE].split('BrowserLiveTabContext::AddRestoredTab(')[1]
        self.assertLess(live.index('tab.restore_individually'), live.index('const bool is_normal_tab'))
        self.assertLess(live.index('group_id.reset();'), live.index('OpenSavedTabGroup('))

    def test_standalone_restore_cannot_load_closed_siblings(self):
        live = self.files[containers.LIVE]
        self.assertRegex(live, r'else if \(is_restoring_group_or_window\) \{\s+'
                               r'(?://[^\n]+\s+)*group_id = tab_groups::SavedTabGroupUtils::OpenSavedTabGroup\(')
        self.assertIn('if (!group.has_value() || !group_model ||', live)

    def test_persistence_and_reopen(self):
        self.assertEqual(2, self.files[containers.SESSION].count('CreateAddTabExtraDataCommand('))
        self.assertEqual(3, self.files[containers.SESSION].count('GetTabSessionStorageNamespace()'))
        self.assertIn('breezer_container::kSessionKey', self.files[containers.LIVE])
        self.assertIn('current_tab->extra_data[key]', self.files['components/sessions/core/tab_restore_service_impl.cc'])
        restore = self.files[containers.RESTORE]
        self.assertLess(restore.index('breezer_container::Create('), restore.index('CreateWithSessionStorage('))
        self.assertLess(restore.index('CreateWithSessionStorage('), restore.index('GetController().Restore('))
        self.assertIn('session_storage_namespace_map.clear()', restore)
        self.assertIn('breezer_container::kDomain, it->second', self.files['chrome/browser/sessions/session_restore.cc'])
        self.assertIn('AppendASCII(breezer_container::kDomain)', self.files['content/browser/storage_partition_impl_map.cc'])

    def test_discard_and_new_windows(self):
        discard = self.files[containers.DISCARD]
        self.assertLess(discard.index('breezer_container::Create('), discard.index('WebContents::Create(create_params)'))
        self.assertIn('breezer_container::Id(params.source_site_instance.get())', self.files[containers.NAVIGATOR])
        windows = self.files[containers.WINDOWS]
        self.assertIn('GetBrowserContext(), partition_config.partition_name()', windows)
        self.assertIn('partition_config.partition_domain() != breezer_container::kDomain', windows)

    def test_move_bound_to_active_document(self):
        api = workspace.added_files()['chrome/browser/extensions/api/breezer_private/container_api.cc'].read_text()
        for guard in ('GetCommandBrowser()', 'GetHasPostData()', 'HadUserEdits()', 'GetPendingEntry()',
                      'DocumentId(source) !=', 'GetTabId(source) !=', 'GetLastCommittedURL().spec() !='):
            self.assertIn(guard, api)
        self.assertLess(api.index('breezer_container::Create('), api.index('WebContents::Create(params)'))
        self.assertLess(api.index('InsertWebContentsAt('), api.index('GetController().LoadURL('))
        self.assertLess(api.index('GetController().LoadURL('), api.index('CloseWebContents('))
        self.assertNotIn('CopyStateFrom', api)
        self.assertIn('user_gesture() && CanReopen(source)', api)
        self.assertLess(api.index('(address.has_query() || address.has_ref()) != include_details'),
                        api.index('WebContents::Create(params)'))


if __name__ == '__main__':
    unittest.main()
