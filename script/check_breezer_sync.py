#!/usr/bin/env python3
"""Verify sync overlay composition against a disposable pinned source fixture.

This checks source integration, not native compilation or credential syncing.
By default the source download and all overlay writes use temporary storage.
"""
import argparse
import hashlib
from pathlib import Path
import tempfile

import apply_breezer_sync as sync
import apply_breezer_workspace as workspace
import check_ai_overlay as fixture


ROOT = Path(__file__).resolve().parent.parent
NATIVE = 'features/sync/native/chrome/browser'


def check_setup_fixes(root=ROOT):
    """Source checks for native setup fixes that cannot compile here."""
    ui = (root / NATIVE / 'ui/webui/breezer_sync/breezer_sync_ui.cc').read_text()
    transport = (root / NATIVE / 'sync/breezer_sync/provider_transport.cc').read_text()
    cancel = ui[ui.index('if (action == "cancel") {'):ui.index('if (action == "status")')]
    # S1: once Install() starts, cancel is refused with its own reply.
    assert 'if (installing_)' in cancel and "can't be cancelled" in cancel, 'cancel must refuse an installing setup'
    install = ui[ui.index('  void Install(const std::string& id) {'):ui.index('  void Installed(std::string id) {')]
    assert install.index('installing_ = true;') < install.index('repository->InstallConfiguration('), 'install flag must precede installation'
    installed = ui[ui.index('  void Installed(std::string id) {'):ui.index('  const base::WeakPtr<Profile> profile_;')]
    assert 'installing_ = false;' in installed
    # S2: losing the provider during sign-in settles the waiting request.
    for override in ('void OnSyncVaultProviderSelectionChanged(', 'void OnSyncVaultProviderAvailabilityChanged('):
        body = ui[ui.index(override):]
        assert 'ProviderLost();' in body[:body.index('\n  }')], override
    lost = ui[ui.index('  void ProviderLost() {'):]
    lost = lost[:lost.index('\n  }')]
    assert 'waiting_for_provider_ = false;' in lost and 'Error(active_request_,' in lost
    # S4: Abort clears the flag that queued provider requests check on UI.
    abort = ui[ui.index('  void Abort() {'):ui.index('  bool StillSelected(')]
    assert 'transport_active_->store(false);' in abort
    assert 'CreateProviderTransport(service()->GetWeakPtr(), provider, vault, transport_active_)' in ui
    dispatch = transport[transport.index('ui_->PostTask(FROM_HERE, base::BindOnce('):transport.index('const auto abandon')]
    assert '(active && !active->load())' in dispatch and 'service_, provider_, active_, reply' in dispatch, 'dispatch must check the shared flag'
    assert dispatch.index('(active && !active->load())') < dispatch.index('std::move(request).Run(')
    # S8: vault names are limited to the broker's 128 bytes with a name message.
    assert 'constexpr size_t kMaximumVaultNameBytes = 128;' in ui
    assert 'name->size() > kMaximumVaultNameBytes' in ui and 'Vault names can be up to 128 bytes' in ui
    assert 'name->size() > 256' not in ui
    broker = (root / 'upstream/helium-macos/helium-chromium/patches/helium/core/sync/provider/service.patch')
    if broker.exists():
        assert 'kMaximumDisplayNameBytes = 128;' in broker.read_text(), 'broker limit changed'
    # S9: Retry keeps last_success and clears only the error.
    retry = ui[ui.index('if (action == "retry") {'):ui.index('if (IsConfigured(profile_.get())) { Error(id, "This profile is already connected.')]
    assert 'kept->last_error.reset();' in retry and 'WriteDiagnostics(' in retry
    assert retry.index('WriteDiagnostics(') < retry.index('ClearDiagnostics()'), 'ClearDiagnostics is only the fallback'


def hashes(tree):
    return {p.relative_to(tree).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in tree.rglob('*') if p.is_file()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reuse-cache', action='store_true',
                        help='Reuse the pinned pristine download cache shared with the other overlay checks')
    args = parser.parse_args()
    check_setup_fixes()
    with tempfile.TemporaryDirectory(prefix='breezer-sync-source-') as directory:
        base = Path(directory)
        if not args.reuse_cache:
            fixture.CACHE = base / 'pristine'
        tree = base / 'source'
        tree.mkdir()
        fixture.prepare(tree, wanted_paths=set(sync.replacements()) | set(workspace.replacements()))
        workspace.apply(tree)
        pristine = hashes(tree)
        try:
            sync.apply(tree, check=True)
        except ValueError:
            pass
        else:
            raise AssertionError('Missing overlay accepted by --check')
        assert hashes(tree) == pristine
        assert sync.apply(tree) > 0
        installed = hashes(tree)
        assert sync.apply(tree, check=True) == 0
        assert sync.apply(tree) == 0
        assert hashes(tree) == installed
        # Downstream sync wiring must not invalidate workspace verification.
        assert workspace.apply(tree, check=True) == 0
        sentinel = tree / 'out/preserved-object'
        sentinel.parent.mkdir()
        sentinel.write_text('preserve compiled outputs')
        added = tree / 'chrome/browser/sync/breezer_sync/prefs.h'
        added.unlink()
        assert sync.apply(tree) == 1
        assert sentinel.read_text() == 'preserve compiled outputs'
        added.unlink()
        added.symlink_to(base / 'not-a-source-file')
        before = hashes(tree)
        try:
            sync.apply(tree)
        except ValueError as error:
            assert 'symlink' in str(error)
        else:
            raise AssertionError('Symlink accepted')
        assert hashes(tree) == before
        added.unlink()
        sync.apply(tree)
        target = tree / 'chrome/browser/sync/chrome_sync_client.h'
        target.write_text(target.read_text().replace('GetLocalSyncBackendFolder() override;', 'UnexpectedSourceDrift() override;'))
        before = hashes(tree)
        try:
            sync.apply(tree)
        except ValueError as error:
            assert 'drift' in str(error)
        else:
            raise AssertionError('Anchor drift accepted')
        assert hashes(tree) == before
    print('Sync setup native fixes: cancel-after-install refusal, provider-loss settlement, abort-before-dispatch, vault-name byte limit and retry diagnostics source checks passed.')
    print('Sync source overlay: application, idempotence, workspace composition, interrupted retry, symlink/drift refusal and output preservation passed. Native compilation/runtime unverified.')


if __name__ == '__main__':
    main()
