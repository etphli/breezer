"""Select CI for a PR merge tree. Unrecognised paths require the full suite."""
import json
import os
import subprocess

BROWSERS = (
    'setup-launch', 'setup-choices', 'setup-import', 'site', 'new-tab',
    'desktop-routing', 'desktop-media', 'translation', 'sidebar-tabs', 'sidebar-folders',
    'settings-appearance', 'settings-privacy', 'workspace-core', 'workspace-interactions',
    'assistant-panel', 'assistant-chat', 'layout-and-whats-new',
)
FULL = {'unit', 'upstream', 'tooling', 'overlays', 'native', 'windows', *BROWSERS}


def affected(paths):
    jobs = set()
    for path in paths:
        if path.startswith(('docs/upstream-originals/', 'docs/update-queue.md')):
            return FULL
        if path in ('README.md', 'AGENTS.md') or path.startswith('docs/'):
            continue
        if path.startswith(('site/', 'advertising/')):
            jobs.add('site')
        elif path.startswith(('script/windows/', 'tests/windows/', 'tests/windows_import_test.py')):
            jobs.update(('windows', 'tooling'))
        elif path.startswith(('features/ai/host/', 'features/ai/windows/')):
            jobs.update(('unit', 'tooling', 'windows', 'overlays'))
            if path.startswith('features/ai/host/'):
                # The retry fixture checks the host's provider payload.
                jobs.add('assistant-panel')
        elif path.startswith('features/ai/extension/'):
            # Packaging and native overlays copy the whole extension. Browser
            # fixtures also share pages, settings, background and theme code.
            jobs.update(('unit', 'tooling', 'overlays', 'windows', *BROWSERS))
        elif path.startswith('features/rust-performance/'):
            jobs.update(('unit', 'tooling'))
        elif path.startswith('tests/benchmark-') and path.endswith('.test.mjs'):
            jobs.add('unit')
        elif path.startswith(('tests/ai/', 'tests/sync/')) and path.endswith('.test.mjs'):
            jobs.update(('unit', *BROWSERS))
        else:
            return FULL
    return jobs if paths else FULL


def selection():
    if os.getenv('CI_FORCE_FULL') == 'true':
        return FULL
    base = 'HEAD^1'
    if os.getenv('CI_INCREMENTAL'):
        base = os.getenv('CI_BASE')
        if not base or subprocess.run(['git', 'merge-base', '--is-ancestor', base, 'HEAD']).returncode:
            return FULL
        if subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() == base:
            print('This commit already passed full CI. Select full for a fresh run.')
            return set()

    # PR checkouts are merge commits. Compare the tested tree to its actual
    # first parent. --no-renames includes both sides of cross-area moves.
    diff = subprocess.run(['git', 'diff', '--no-renames', '--name-only', '-z', base, 'HEAD'],
                          stdout=subprocess.PIPE)
    paths = [os.fsdecode(p) for p in diff.stdout.split(b'\0') if p]
    jobs = FULL if diff.returncode else affected(paths)
    if not jobs:
        subprocess.run(['git', 'diff', '--check', base, 'HEAD'], check=True)
    return jobs


def main():
    jobs = selection()
    browsers = [suite for suite in BROWSERS if suite in jobs]
    print('Selected:', sorted(jobs) or ['no additional suites'])
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        for job in sorted(FULL.difference(BROWSERS)):
            print(f'{job}={str(job in jobs).lower()}', file=output)
        print('browsers=' + json.dumps(browsers, separators=(',', ':')), file=output)


if __name__ == '__main__':
    main()
