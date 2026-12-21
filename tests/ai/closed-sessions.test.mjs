import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const api = new URL('../../features/workspace/native/chrome/browser/extensions/api/breezer_private/', import.meta.url);
const read = file => readFileSync(new URL(file, api), 'utf8');
const source = read('closed_sessions_api.cc');

test('only a gesture in the active regular History page can inspect or clear closed sessions', () => {
  for (const condition of [
    '!user_gesture', '!browser->IsActive()', 'browser->IsDeleteScheduled()', 'TYPE_NORMAL',
    '!profile->IsRegularProfile()', '!frame->IsInPrimaryMainFrame()', 'source.GetPath() != "/history-view.html"',
    'source != frame->GetLastCommittedURL()', 'contents->GetPrimaryMainFrame() != frame',
    'GetPendingEntry()', 'GetForProfileIfExisting(profile)', 'service->IsLoaded()',
  ]) assert.ok(source.includes(condition), condition);
  assert.equal(source.match(/ActiveHistoryService\(GetCallerBrowser\(\), render_frame_host\(\),\s+GetProfile\(\), source_url\(\), user_gesture\(\)\)/g)?.length, 2);
  assert.ok(read('BUILD.gn').includes('"closed_sessions_api.cc"'));
  for (const method of ['getRecentlyClosedIds', 'clearRecentlyClosed']) {
    assert.ok(read('breezer_private_api.h').includes('"breezerPrivate.' + method + '"'));
    assert.ok(read('../../../../common/extensions/api/breezer_private.idl').includes('static void ' + method + '('));
  }
});

test('the destructive operation checks the full ordered restore list before clearing it', () => {
  assert.match(source, /for \(const auto& entry : service.entries\(\)\) \{\s+ids.Append\(entry->id.id\(\)\);/);
  assert.match(source, /if \(!service \|\| reviewed.empty\(\) \|\| reviewed != ClosedIds\(\*service\)\) \{\s+return RespondNow\(Error\([^;]+;\s+\}\s+service->ClearEntries\(\);/);
  assert.equal(source.match(/ClearEntries\(/g)?.length, 1);
});
