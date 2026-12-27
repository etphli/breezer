import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const under = (directory, files) => files.map(file => `${directory}/${file}`);
const suites = {
  'assistant-panel': under('tests/ai', [
    'panel-browser.mjs', 'research-browser.mjs', 'reply-widgets-browser.test.mjs',
  ]),
  'assistant-chat': under('tests/ai', [
    'agent-reader-browser.test.mjs',
    'browser-page.mjs', 'docs-editor-browser.mjs', 'chat-archive-browser.test.mjs', 'clipboard-image-browser.test.mjs',
  ]),
  workspace: under('tests/ai', [
    'workspace-browser.test.mjs', 'workspace-chrome.test.mjs', 'workspace-folder-colors-browser.test.mjs',
    'workspace-frame.test.mjs', 'workspace-peek.test.mjs',
  ]),
  'sidebar-folders': under('tests/ai', [
    'favorite-folders-browser.test.mjs', 'folder-preview-browser.test.mjs', 'peek-options-browser.test.mjs',
    'pinned-actions-browser.test.mjs', 'pr-folders.test.mjs', 'pr-folders-live.test.mjs',
  ]),
  'sidebar-tabs': ['tests/containers.test.mjs', ...under('tests/ai', [
    'active-tab-marker-browser.test.mjs', 'container-sidebar-browser.test.mjs',
    'sidebar-cache-browser.test.mjs', 'sidebar-top.test.mjs', 'split-pairs-browser.test.mjs', 'tab-cost-browser.test.mjs',
    'tab-indicators-browser.test.mjs', 'tab-switcher-browser.test.mjs', 'workspace-cleanup-browser.test.mjs',
    'workspace-organization-browser.test.mjs', 'workspace-plugin-menu.test.mjs', 'workspace-recovery-browser.test.mjs',
  ])],
  // Both desktop groups load unpacked extensions and need full Chromium.
  'desktop-routing': under('tests/ai', [
    'agent-control-browser.test.mjs', 'command-bar-permissions-browser.test.mjs',
    'filter-lists-native.test.mjs', 'link-actions-browser.test.mjs', 'link-routing-browser.test.mjs',
    'live-pins-browser.test.mjs', 'meeting-calendar-browser.test.mjs', 'workspace-tools-integration.test.mjs',
  ]),
  'desktop-media': under('tests/ai', [
    'media-tools-browser.test.mjs', 'mouse-gestures-browser.test.mjs', 'page-capture-browser.test.mjs',
    'reading-tools-browser.test.mjs', 'shortcut-guide-browser.test.mjs', 'site-controls-browser.test.mjs',
    'tab-workflow-browser.test.mjs',
  ]),
  'first-run': under('tests/ai', ['onboarding-browser.test.mjs']),
  'setup-import': under('tests/ai', [
    'optional-ai-browser.test.mjs', 'settings-onboarding-browser.test.mjs', 'browser-import-browser.test.mjs',
    'browser-setup-browser.test.mjs', 'file-preferences-browser.test.mjs', 'shared-folder-browser.test.mjs',
  ]),
  'settings-appearance': under('tests/ai', [
    'browser-theme-browser.test.mjs', 'browser-settings-sidebar-browser.test.mjs',
    'sidebar-appearance-browser.test.mjs', 'sidebar-plugins-browser.test.mjs', 'tab-placement-browser.test.mjs',
    'settings-redesign-browser.test.mjs', 'ui-polish-browser.test.mjs', 'windows-component.test.mjs',
  ]),
  'settings-privacy': [
    ...under('tests/ai', [
      'agent-consent-browser.test.mjs', 'filter-lists-browser.test.mjs',
      'history-view-browser.test.mjs', 'report-problem-browser.test.mjs',
    ]),
    'tests/sync/setup-browser.test.mjs',
    'tests/passkeys/component.mjs',
    'tests/passkeys/virtual.mjs',
  ],
  'new-tab': under('tests/ai', ['floating-bar-browser.test.mjs', 'newtab-browser.test.mjs', 'command-bar-actions-browser.test.mjs', 'command-bar-sites-browser.test.mjs']),
  'page-layout': under('tests/ai', [
    'experiments-browser.test.mjs', 'newtab-address-browser.test.mjs',
    'visual-polish-browser.test.mjs',
  ]),
  'whats-new': under('tests/ai', ['whats-new-browser.test.mjs']),
  translation: under('tests/ai', ['translation-browser.test.mjs', 'translation-local-browser.test.mjs', 'translation-regressions.test.mjs']),
};
const browserFiles = Object.values(suites).flat();
const assigned = new Set(browserFiles);
if (assigned.size !== browserFiles.length) throw new Error('Browser suites must not overlap');

const tests = ['tests', 'tests/ai', 'tests/sync', 'tests/filter-source-overlays']
  .flatMap(directory => under(directory, readdirSync(join(root, directory)).filter(file => file.endsWith('.test.mjs'))));
suites.unit = tests.filter(file => !assigned.has(file));
for (const file of suites.unit) {
  const source = readFileSync(join(root, file), 'utf8');
  if (file.endsWith('-browser.test.mjs') || /['"]playwright['"]/.test(source)
      || /import\s*\{[^}]*\b(?:chromium|launch|skip)\b[^}]*\}\s*from ['"]\.\/browser-test-utils\.mjs['"]/.test(source)) {
    throw new Error(`Assign ${file} to a browser suite in tests/run-node-tests.mjs`);
  }
}

// Local commands include both halves. CI runs the native handoff test on
// the runner that builds its executable and splits the long browser suite.
suites['unit-js'] = suites.unit.filter(file => file !== 'tests/ai/rust-native-handoff.test.mjs');
suites.assistant = [...suites['assistant-panel'], ...suites['assistant-chat']];
suites['sidebar-tools'] = [...suites['sidebar-folders'], ...suites['sidebar-tabs']];
suites['desktop-extensions'] = [...suites['desktop-routing'], ...suites['desktop-media']];
suites.onboarding = [...suites['first-run'], ...suites['setup-import']];
suites['settings-core'] = [...suites['settings-appearance'], ...suites['settings-privacy']];
suites.settings = [...suites['settings-core'], ...suites.onboarding];
suites.pages = [...suites['page-layout'], ...suites['new-tab']];
suites['layout-and-whats-new'] = [...suites['page-layout'], ...suites['whats-new']];
suites['pages-and-whats-new'] = [...suites.pages, ...suites['whats-new']];

// Node shards by file. The three slow sidebar scenarios live in one file.
// Complementary filters keep every other test, including new ones, in core.
const interactions = '^(the media player shows|sidebar menus,|Arc-style sidebar and settings)';
suites['workspace-interactions'] = ['tests/ai/workspace-browser.test.mjs'];
suites['workspace-core'] = suites.workspace;
// Keep the animated walkthrough off the critical path of the other setup tests.
const launch = '^the launch plays into setup,';
suites['setup-launch'] = suites['first-run'];
suites['setup-choices'] = suites['first-run'];
const filters = {
  'setup-launch': ['--test-name-pattern=' + launch],
  'setup-choices': ['--test-skip-pattern=' + launch],
  'workspace-interactions': ['--test-name-pattern=' + interactions],
  'workspace-core': ['--test-skip-pattern=' + interactions],
};

const [suite, option] = process.argv.slice(2);
const shard = suite === 'unit-js' && /^--test-shard=\d+\/\d+$/.test(option);
if (!Object.hasOwn(suites, suite) || (option !== undefined && option !== '--list' && !shard)) {
  console.error(`Usage: node tests/run-node-tests.mjs <${Object.keys(suites).join('|')}> [--list|--test-shard=i/n]`);
  process.exit(2);
}
if (option === '--list') {
  console.log(suites[suite].join('\n'));
} else {
  // Let New Tab start as soon as the short floating bar fixture finishes,
  // without waiting for one of the two longer command bar files.
  const concurrency = { unit: 4, 'unit-js': 4, 'new-tab': 3 }[suite] ?? 2;
  const reporters = process.env.BREEZER_TEST_TIMINGS ? [
    '--test-reporter=tap', '--test-reporter-destination=stdout',
    '--test-reporter=./tests/file-timing-reporter.mjs',
    `--test-reporter-destination=${process.env.BREEZER_TEST_TIMINGS}`,
  ] : [];
  const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...reporters, ...(shard ? [option] : []), ...(filters[suite] ?? []), ...suites[suite]], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
